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

import { type ConnectionStatus } from './whatsapp-types.ts'
import QRCode from 'npm:qrcode'

// ─── Types ─────────────────────────────────────────────────────────────────

/**
 * Minimal WASocket interface — the subset of Baileys WASocket we use.
 * Avoids importing the heavy Baileys types directly.
 */
export interface WASocket {
  ev: {
    on: (event: string, handler: (...args: any[]) => void) => void
    removeListener: (event: string, handler: (...args: any[]) => void) => void
  }
  end: (input?: unknown) => void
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

/**
 * Public API returned by makeWhatsAppClient.
 */
export interface WhatsAppClient {
  start: () => Promise<void>
  stop: () => Promise<void>
  getSocket: () => WASocket | null
  getConnectionStatus: () => ConnectionStatus
}

// ─── Lazy default bindings ────────────────────────────────────────────────

let _cachedBindings: BaileysBindings | null = null

/**
 * Loads the real Baileys package on first call.
 * Only invoked when the user does NOT provide custom bindings.
 * Deno's npm compatibility layer is only touched when this runs.
 */
const loadDefaultBindings = async (): Promise<BaileysBindings> => {
  if (_cachedBindings) return _cachedBindings

  const mod = await import('npm:baileys@7.0.0-rc11')

  _cachedBindings = {
    makeWASocket: (config) => mod.makeWASocket(config),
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
  config: { authFolder: string } & Partial<BaileysBindings>,
): WhatsAppClient => {
  const { authFolder } = config

  // ─── State ─────────────────────────────────────────────────────────
  let socket: WASocket | null = null
  let status: ConnectionStatus = 'closed'
  let reconnectAttempts = 0
  let reconnectTimer: number | null = null
  let isStopping = false
  let bindings: BaileysBindings | null = null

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

    socket.ev.on('creds.update', saveCreds)

    socket.ev.on('connection.update', (update: Record<string, unknown>) => {
      const connection = update.connection as string | undefined
      const qr = update.qr as string | undefined
      const lastDisconnect = update.lastDisconnect as
        | { error?: { output?: { statusCode?: number } } }
        | undefined

      if (qr) {
        // Baileys v7 ya no imprime QR automáticamente.
        // El campo `qr` es un string que debemos convertir a QR.
        console.log('\n═══════════════════════════════════════════')
        console.log('  ESCANEA ESTE QR CON WHATSAPP EN TU CELULAR')
        console.log('  (WhatsApp → Dispositivos vinculados)')
        console.log('═══════════════════════════════════════════\n')

        QRCode.toString(qr, { type: 'terminal', small: true })
          .then((qrAscii: string) => console.log(qrAscii))
          .catch(() => console.log(qr)) // fallback: link si falla la librería

        console.log('\n═══════════════════════════════════════════\n')
      }

      if (connection === 'connecting' && status !== 'open') {
        status = 'connecting'
      } else if (connection === 'open') {
        status = 'open'
        reconnectAttempts = 0
      } else if (connection === 'close') {
        if (isStopping) return

        const isLoggedOut =
          lastDisconnect?.error?.output?.statusCode ===
          b.DisconnectReason.loggedOut

        if (isLoggedOut) {
          status = 'loggedOut'
          return
        }

        status = 'closed'
        const delay = Math.min(
          1000 * Math.pow(2, reconnectAttempts),
          30_000,
        )
        reconnectAttempts++
        reconnectTimer = setTimeout(createSocket, delay)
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
  }

  const getSocket = (): WASocket | null => socket

  const getConnectionStatus = (): ConnectionStatus => status

  return { start, stop, getSocket, getConnectionStatus }
}
