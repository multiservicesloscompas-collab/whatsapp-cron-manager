/**
 * WhatsApp Client — Baileys connection lifecycle management.
 *
 * Factory that creates a managed Baileys WASocket with session persistence,
 * automatic reconnection with exponential backoff, and clean shutdown.
 *
 * Uses interface-based design so tests inject mocks without needing the
 * real Baileys package at module-load time. Production code provides
 * bindings via lazy import.
 *
 * @see docs/spec-whatsapp-service.md section 7
 */

import {
  type ConnectionStatus,
  type WhatsAppSessionPhase,
  type WhatsAppSessionState,
} from './whatsapp-types.ts'
// ─── Types ─────────────────────────────────────────────────────────────────

/**
 * Minimal WASocket interface — the subset of Baileys WASocket we use.
 * Avoids importing the heavy Baileys types directly.
 */
export interface WASocket {
  ev: {
    on: (event: string, handler: (...args: any[]) => void) => void
    removeListener?: (event: string, handler: (...args: any[]) => void) => void
  }
  end: (input?: unknown) => void
  sendMessage?: (jid: string, content: { text: string }) => Promise<unknown>
  groupFetchAllParticipating?: () => Promise<
    Record<string, { subject: string; id: string }>
  >
  waUploadToServer?: (...args: unknown[]) => Promise<unknown>
  user?: {
    id?: string
  }
}

/**
 * Baileys function bindings for dependency injection.
 * Tests provide their own; production uses lazy-loaded defaults.
 */
export interface BaileysBindings {
  makeWASocket: (config: Record<string, unknown>) => WASocket
  useMultiFileAuthState: (
    folder: string,
  ) => Promise<{ state: unknown; saveCreds: () => Promise<void> }>
  DisconnectReason: { loggedOut: number }
}

export interface QRCodeBindings {
  toString: (
    value: string,
    options: { type: string; small: boolean },
  ) => Promise<string>
  toDataURL: (value: string) => Promise<string>
}

const encodeSvgDataUrl = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

/**
 * Public API returned by makeWhatsAppClient.
 */
export interface WhatsAppClient {
  start: () => Promise<void>
  stop: () => Promise<void>
  getSocket: () => WASocket | null
  getConnectionStatus: () => ConnectionStatus
  getSessionState: () => WhatsAppSessionState
  getOwnJid: () => string
}

const normalizeOwnJid = (jid: string): string => jid.replace(/:\d+@/, '@')

// ─── Lazy default bindings ────────────────────────────────────────────────

let _cachedBindings: BaileysBindings | null = null
let _cachedQRCode: QRCodeBindings | null = null

const loadQRCode = async (): Promise<QRCodeBindings> => {
  if (_cachedQRCode) return _cachedQRCode
  const qrCode = await import('npm:qrcode')
  _cachedQRCode = {
    toString: qrCode.toString,
    toDataURL: qrCode.toDataURL,
  }
  return _cachedQRCode
}

const nowIso = (): string => new Date().toISOString()

const createSessionState = (
  overrides: Partial<WhatsAppSessionState> = {},
): WhatsAppSessionState => ({
  connectionStatus: 'closed',
  phase: 'disconnected',
  requiresUserAction: false,
  canAutoReconnect: false,
  reconnectAttempt: 0,
  nextReconnectDelayMs: null,
  qr: null,
  qrDataUrl: null,
  qrGeneratedAt: null,
  lastDisconnectCode: null,
  updatedAt: nowIso(),
  ...overrides,
})

/**
 * Loads the real Baileys package on first call.
 * Only invoked when the user does NOT provide custom bindings.
 * Deno's npm compatibility layer is only touched when this runs.
 */
const loadDefaultBindings = async (): Promise<BaileysBindings> => {
  if (_cachedBindings) return _cachedBindings

  const mod = await import('npm:baileys@7.0.0-rc11')

  _cachedBindings = {
    makeWASocket: (config) => mod.makeWASocket(config as never) as unknown as WASocket,
    useMultiFileAuthState: async (folder: string) =>
      mod.useMultiFileAuthState(folder),
    DisconnectReason: mod.DisconnectReason,
  }

  return _cachedBindings
}

// ─── Factory ───────────────────────────────────────────────────────────────

/**
 * Creates a managed WhatsApp client.
 *
 * @param config.authFolder — Path to store Baileys auth session files
 * @param config.makeWASocket — Override for testing (optional)
 * @param config.useMultiFileAuthState — Override for testing (optional)
 * @param config.DisconnectReason — Override for testing (optional)
 *
 * @example
 * const client = makeWhatsAppClient({ authFolder: 'auth_info' })
 * await client.start()
 * console.log(client.getConnectionStatus())
 */
export const makeWhatsAppClient = (
  config: {
    authFolder: string
    clearAuthState?: (folder: string) => Promise<void>
    onSocket?: (socket: WASocket) => void
    onConnectionOpen?: (ownJid: string) => void
    qrCode?: QRCodeBindings
  } & Partial<BaileysBindings>,
): WhatsAppClient => {
  const { authFolder } = config

  // ─── State ─────────────────────────────────────────────────────────
  let socket: WASocket | null = null
  let status: ConnectionStatus = 'closed'
  let reconnectAttempts = 0
  let reconnectTimer: number | null = null
  let isStopping = false
  let bindings: BaileysBindings | null = null
  let ownJid = ''
  let session = createSessionState()
  let relinkAttemptScheduled = false

  const updateSession = (
    next: Partial<WhatsAppSessionState>,
  ): WhatsAppSessionState => {
    session = {
      ...session,
      ...next,
      connectionStatus: status,
      updatedAt: nowIso(),
    }

    return session
  }

  const clearQrSession = (): Partial<WhatsAppSessionState> => ({
    qr: null,
    qrDataUrl: null,
    qrGeneratedAt: null,
  })

  const clearAuthState = async (): Promise<void> => {
    if (config.clearAuthState) {
      await config.clearAuthState(authFolder)
      return
    }

    try {
      await Deno.remove(authFolder, { recursive: true })
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return
      throw error
    }
  }

  // ─── Resolve bindings (provided or lazy-loaded) ────────────────────

  const resolveBindings = async (): Promise<BaileysBindings> => {
    if (bindings) return bindings

    if (
      config.makeWASocket && config.useMultiFileAuthState &&
      config.DisconnectReason
    ) {
      bindings = {
        makeWASocket: config.makeWASocket,
        useMultiFileAuthState: config.useMultiFileAuthState,
        DisconnectReason: config.DisconnectReason,
      }
      return bindings
    }

    bindings = await loadDefaultBindings()
    return bindings
  }

  // ─── Socket creation ──────────────────────────────────────────────

  const createSocket = async (): Promise<void> => {
    const b = await resolveBindings()
    const { state, saveCreds } = await b.useMultiFileAuthState(authFolder)

    socket = b.makeWASocket({
      auth: state,
      qrTimeout: 120_000,
    })
    updateSession({ nextReconnectDelayMs: null })
    config.onSocket?.(socket)

    const syncOwnJid = (): void => {
      const jid = socket?.user?.id
      if (!jid) return
      ownJid = normalizeOwnJid(jid)
    }

    syncOwnJid()

    socket.ev.on('creds.update', saveCreds)

    socket.ev.on('connection.update', (update: Record<string, unknown>) => {
      const connection = update.connection as string | undefined
      const qr = update.qr as string | undefined
      const lastDisconnect = update.lastDisconnect as
        | { error?: { output?: { statusCode?: number } } }
        | undefined
      const disconnectCode = lastDisconnect?.error?.output?.statusCode ?? null

      if (qr) {
        status = status === 'loggedOut' ? 'loggedOut' : 'connecting'
        const qrGeneratedAt = nowIso()
        updateSession({
          phase: 'qr_pending',
          requiresUserAction: true,
          canAutoReconnect: false,
          reconnectAttempt: 0,
          nextReconnectDelayMs: null,
          qr,
          qrDataUrl: null,
          qrGeneratedAt,
          lastDisconnectCode: disconnectCode,
        })

        // Baileys v7 ya no imprime QR automáticamente.
        // El campo `qr` es un string que debemos convertir a QR.
        console.log('\n═══════════════════════════════════════════')
        console.log('  ESCANEA ESTE QR CON WHATSAPP EN TU CELULAR')
        console.log('  (WhatsApp → Dispositivos vinculados)')
        console.log('═══════════════════════════════════════════\n')

        const qrCodeLoader = config.qrCode
          ? Promise.resolve(config.qrCode)
          : loadQRCode()

        qrCodeLoader
          .then((qrCode) => qrCode.toString(qr, { type: 'terminal', small: true }))
          .then((qrAscii: string) => console.log(qrAscii))
          .catch(() => console.log(qr)) // fallback: link si falla la librería

        qrCodeLoader
          .then((qrCode) => qrCode.toDataURL(qr))
          .then((qrDataUrl) => {
            updateSession({
              phase: 'qr_pending',
              requiresUserAction: true,
              canAutoReconnect: false,
              qr,
              qrDataUrl,
              qrGeneratedAt,
              lastDisconnectCode: disconnectCode,
            })
          })
          .catch(async () => {
            const fallbackQrDataUrl = await qrCodeLoader
              .then((qrCode) => qrCode.toString(qr, { type: 'svg', small: true }))
              .then(encodeSvgDataUrl)
              .catch(() => null)

            updateSession({
              phase: 'qr_pending',
              requiresUserAction: true,
              canAutoReconnect: false,
              qr,
              qrDataUrl: fallbackQrDataUrl,
              qrGeneratedAt,
              lastDisconnectCode: disconnectCode,
            })
          })

        console.log('\n═══════════════════════════════════════════\n')
        relinkAttemptScheduled = false
      }

      if (connection === 'connecting') {
        status = 'connecting'
        const phase = session.requiresUserAction
          ? (session.qr ? 'qr_pending' : 'relink_required')
          : 'reconnecting'
        updateSession({
          phase,
          canAutoReconnect: !session.requiresUserAction,
          nextReconnectDelayMs: null,
        })
      } else if (connection === 'open') {
        syncOwnJid()
        status = 'open'
        reconnectAttempts = 0
        relinkAttemptScheduled = false
        updateSession({
          phase: 'connected',
          requiresUserAction: false,
          canAutoReconnect: false,
          reconnectAttempt: 0,
          nextReconnectDelayMs: null,
          lastDisconnectCode: null,
          ...clearQrSession(),
        })
        config.onConnectionOpen?.(ownJid)
      } else if (connection === 'close') {
        if (isStopping) return

        const isLoggedOut =
          lastDisconnect?.error?.output?.statusCode ===
          b.DisconnectReason.loggedOut

        if (isLoggedOut) {
          status = 'loggedOut'
          reconnectAttempts = 0
          updateSession({
            phase: 'relink_required',
            requiresUserAction: true,
            canAutoReconnect: false,
            reconnectAttempt: 0,
            nextReconnectDelayMs: null,
            lastDisconnectCode: disconnectCode,
            ...clearQrSession(),
          })

          if (!relinkAttemptScheduled) {
            relinkAttemptScheduled = true
            reconnectTimer = setTimeout(async () => {
              reconnectTimer = null

              try {
                relinkAttemptScheduled = false
                await clearAuthState()
                await createSocket()
              } catch (error) {
                console.error(
                  'No se pudo limpiar la sesión de WhatsApp para re-vincular.',
                  error,
                )
              }
            }, 1000)
          }
          return
        }

        status = 'closed'
        const delay = Math.min(
          1000 * Math.pow(2, reconnectAttempts),
          30_000,
        )
        reconnectAttempts++
        updateSession({
          phase: 'reconnecting',
          requiresUserAction: false,
          canAutoReconnect: true,
          reconnectAttempt: reconnectAttempts,
          nextReconnectDelayMs: delay,
          lastDisconnectCode: disconnectCode,
          ...clearQrSession(),
        })
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null
          return createSocket()
        }, delay)
      }
    })
  }

  // ─── Public API ───────────────────────────────────────────────────

  const start = async (): Promise<void> => {
    await createSocket()
  }

  const stop = async (): Promise<void> => {
    isStopping = true

    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }

    if (socket) {
      socket.end(undefined)
      socket = null
    }

    status = 'closed'
    ownJid = ''
    reconnectAttempts = 0
    relinkAttemptScheduled = false
    updateSession({
      phase: 'disconnected',
      requiresUserAction: false,
      canAutoReconnect: false,
      reconnectAttempt: 0,
      nextReconnectDelayMs: null,
      lastDisconnectCode: null,
      ...clearQrSession(),
    })
  }

  const getSocket = (): WASocket | null => socket

  const getConnectionStatus = (): ConnectionStatus => status

  const getSessionState = (): WhatsAppSessionState => ({ ...session })

  const getOwnJid = (): string => ownJid

  return { start, stop, getSocket, getConnectionStatus, getSessionState, getOwnJid }
}
