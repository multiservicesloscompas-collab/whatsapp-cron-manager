/**
 * Web Server — Serves the CRON configuration UI, chat, and REST API.
 *
 * Routes:
 *   GET  /                        -> HTML frontend
 *   GET  /api/config              -> Get current CRON config
 *   PUT  /api/config              -> Update CRON config
 *   POST /api/trigger/morning     -> Trigger morning CRON manually
 *   POST /api/trigger/night       -> Trigger night CRON manually
 *   GET  /api/status              -> WhatsApp connection status
 *   GET  /api/chats               -> List conversations
 *   GET  /api/chats/:jid          -> Get messages for a conversation
 *   POST /api/chat/send           -> Send a message to a JID
 *
 * Uses Deno.serve() with AbortController for clean shutdown.
 */

import { isFailure, type Result } from '../../types/result.ts'
import type { CronConfig, CronConfigManager } from '../../infra/cron/make-cron-config.ts'
import type { CronScheduler } from '../../infra/cron/make-cron-scheduler.ts'
import type { MessageStore } from '../../infra/whatsapp/make-message-store.ts'

// ─── Types ─────────────────────────────────────────────────────────────────

export interface WebServerDeps {
  /** Port to listen on */
  port: number
  /** CRON config manager */
  cronConfig: CronConfigManager
  /** CRON scheduler */
  cronScheduler: CronScheduler
  /** Message store (incoming messages) */
  messageStore: MessageStore
  /** Send a message to an arbitrary JID */
  sendMessageToJid: (jid: string, text: string) => Promise<Result<void, string>>
  /** Get current WhatsApp connection status */
  getConnectionStatus: () => string
  /** Get current target JID */
  getTargetJid: () => string
  /** Download media from Baileys message */
  downloadMedia?: (messageKey: { id: string; remoteJid: string; fromMe: boolean }, messageContent: Record<string, unknown>) => Promise<Uint8Array | null>
  /** Path to HTML frontend file (default: relative to this file) */
  htmlPath?: string
}

export interface WebServer {
  /** Start the server (non-blocking) */
  start: () => Promise<void>
  /** Stop the server */
  stop: () => Promise<void>
}

// ─── Helpers ───────────────────────────────────────────────────────────────

const jsonResponse = (data: unknown, status = 200): Response => {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

const errorResponse = (message: string, status = 400): Response => {
  return jsonResponse({ ok: false, error: message }, status)
}

const successResponse = (data: Record<string, unknown>): Response => {
  return jsonResponse({ ok: true, ...data })
}

const corsHeaders = (res: Response): Response => {
  res.headers.set('Access-Control-Allow-Origin', '*')
  res.headers.set('Access-Control-Allow-Methods', 'GET, PUT, POST, OPTIONS')
  res.headers.set('Access-Control-Allow-Headers', 'Content-Type')
  return res
}

/**
 * Normalize a phone number to WhatsApp JID format.
 * "584129833320" -> "584129833320@s.whatsapp.net"
 * "+58 412-9833320" -> "584129833320@s.whatsapp.net"
 */
const normalizeJid = (input: string): string => {
  // If already a JID, return as-is
  if (input.includes('@')) return input

  // Strip everything except digits
  const digits = input.replace(/\D/g, '')

  // If it starts with 0, remove it (Venezuela: 0412... -> 58412...)
  // If it starts with 58 (country code), use as-is
  // Otherwise, prepend 58
  let normalized = digits
  if (normalized.startsWith('0')) {
    normalized = '58' + normalized.substring(1)
  } else if (!normalized.startsWith('58')) {
    normalized = '58' + normalized
  }

  return `${normalized}@s.whatsapp.net`
}

// ─── Factory ───────────────────────────────────────────────────────────────

export const makeWebServer = (deps: WebServerDeps): WebServer => {
  let abortController: AbortController | null = null

  // Resolve HTML path relative to this file
  const htmlUrl = deps.htmlPath
    ? new URL(deps.htmlPath, `file://${Deno.cwd()}/`)
    : new URL('./web-ui.html', import.meta.url)

  // Read and cache HTML on first request
  let cachedHtml: string | null = null

  const getHtml = (): string => {
    if (cachedHtml) return cachedHtml
    try {
      const data = Deno.readFileSync(htmlUrl)
      cachedHtml = new TextDecoder('utf-8').decode(data)
    } catch (error) {
      console.error('Error reading HTML:', error)
      cachedHtml = '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>WhatsApp Bot</title></head><body><h1>Error</h1><p>No se pudo cargar la interfaz.</p></body></html>'
    }
    return cachedHtml
  }

  // ─── Request Handler ───────────────────────────────────────────────

  const handleRequest = async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    const method = req.method
    const path = url.pathname

    // CORS preflight
    if (method === 'OPTIONS') {
      return corsHeaders(new Response(null, { status: 204 }))
    }

    try {
      // ─── Frontend ──────────────────────────────────────────────

      if (path === '/' || path === '/index.html') {
        return corsHeaders(new Response(getHtml(), {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }))
      }

      // ═══════════════════════════════════════════════════════════
      // CRON CONFIG ROUTES
      // ═══════════════════════════════════════════════════════════

      // ─── GET /api/config ─────────────────────────────────────

      if (method === 'GET' && path === '/api/config') {
        const result = await deps.cronConfig.read()
        if (isFailure(result)) return corsHeaders(errorResponse(result.getError()))
        return corsHeaders(successResponse({ config: result.getValue() }))
      }

      // ─── PUT /api/config ─────────────────────────────────────

      if (method === 'PUT' && path === '/api/config') {
        const body = await req.json() as { config: CronConfig }
        if (!body.config) {
          return corsHeaders(errorResponse('Se requiere el objeto "config"'))
        }

        const saveResult = await deps.cronConfig.write(body.config)
        if (isFailure(saveResult)) {
          return corsHeaders(errorResponse(saveResult.getError()))
        }

        // Reload cron scheduler with new config
        deps.cronScheduler.reload(body.config)

        return corsHeaders(successResponse({ config: body.config }))
      }

      // ─── POST /api/trigger/morning ───────────────────────────

      if (method === 'POST' && path === '/api/trigger/morning') {
        const configResult = await deps.cronConfig.read()
        if (isFailure(configResult)) {
          return corsHeaders(errorResponse(configResult.getError()))
        }

        const result = await deps.cronScheduler.triggerMorning(configResult.getValue())
        if (isFailure(result)) {
          return corsHeaders(errorResponse(result.getError()))
        }

        return corsHeaders(successResponse({
          message: '✅ Mensaje matutino enviado correctamente',
        }))
      }

      // ─── POST /api/trigger/night ─────────────────────────────

      if (method === 'POST' && path === '/api/trigger/night') {
        const configResult = await deps.cronConfig.read()
        if (isFailure(configResult)) {
          return corsHeaders(errorResponse(configResult.getError()))
        }

        const result = await deps.cronScheduler.triggerNight(configResult.getValue())
        if (isFailure(result)) {
          return corsHeaders(errorResponse(result.getError()))
        }

        return corsHeaders(successResponse({
          message: '✅ Mensaje nocturno enviado correctamente',
        }))
      }

      // ─── GET /api/status ─────────────────────────────────────

      if (method === 'GET' && path === '/api/status') {
        const configResult = await deps.cronConfig.read()
        const config = isFailure(configResult) ? null : configResult.getValue()

        return corsHeaders(successResponse({
          whatsapp: deps.getConnectionStatus(),
          targetJid: deps.getTargetJid() || 'No configurado',
          morningEnabled: config?.morning?.enabled ?? false,
          morningTime: config?.morning?.time ?? '08:30',
          nightEnabled: config?.night?.enabled ?? false,
          nightTime: config?.night?.time ?? '19:30',
          unread: deps.messageStore.getTotalUnread(),
        }))
      }

      // ═══════════════════════════════════════════════════════════
      // CHAT ROUTES
      // ═══════════════════════════════════════════════════════════

      // ─── GET /api/chats ──────────────────────────────────────

      if (method === 'GET' && path === '/api/chats') {
        const conversations = deps.messageStore.getConversations()
        return corsHeaders(successResponse({ conversations }))
      }

      // ─── GET /api/chats/:jid ─────────────────────────────────

      if (method === 'GET' && path.startsWith('/api/chats/')) {
        const jid = decodeURIComponent(path.replace('/api/chats/', ''))
        if (!jid) {
          return corsHeaders(errorResponse('JID requerido'))
        }
        const messages = deps.messageStore.getMessages(jid)
        const conversation = deps.messageStore.getConversation(jid)
        return corsHeaders(successResponse({ messages, conversation }))
      }

      // ─── POST /api/chat/send ─────────────────────────────────

      if (method === 'POST' && path === '/api/chat/send') {
        const body = await req.json() as { jid?: string; message?: string }

        if (!body.jid || !body.message) {
          return corsHeaders(errorResponse('Se requiere "jid" y "message"'))
        }

        // Normalize the JID
        const normalizedJid = normalizeJid(body.jid)

        // Validate message length
        if (body.message.length > 4096) {
          return corsHeaders(errorResponse('El mensaje es demasiado largo (máx 4096 caracteres)'))
        }

        console.log(`📤 Enviando mensaje a ${normalizedJid}...`)

        const result = await deps.sendMessageToJid(normalizedJid, body.message)

        if (isFailure(result)) {
          console.error(`📤 Error al enviar: ${result.getError()}`)
          return corsHeaders(errorResponse(result.getError()))
        }

        console.log(`📤 Mensaje enviado a ${normalizedJid}`)
        return corsHeaders(successResponse({
          message: '✅ Mensaje enviado correctamente',
          jid: normalizedJid,
        }))
      }

      // ═══════════════════════════════════════════════════════════
      // MEDIA ROUTE
      // ═══════════════════════════════════════════════════════════

      // ─── GET /api/media/:jid/:msgId ──────────────────────────

      if (method === 'GET' && path.startsWith('/api/media/') && deps.downloadMedia) {
        const parts = path.replace('/api/media/', '').split('/')
        if (parts.length < 2) {
          return corsHeaders(errorResponse('Se requiere jid y msgId'))
        }
        const mediaJid = decodeURIComponent(parts[0])
        const msgId = decodeURIComponent(parts.slice(1).join('/'))

        // Find the message in the store
        const messages = deps.messageStore.getMessages(mediaJid)
        const msg = messages.find((m) => m.id === msgId)

        if (!msg || !msg.media) {
          return corsHeaders(errorResponse('Mensaje no encontrado o sin multimedia', 404))
        }

        const buffer = await deps.downloadMedia(msg.media.messageKey, msg.media.messageContent)
        if (!buffer) {
          return corsHeaders(errorResponse('No se pudo descargar el multimedia', 500))
        }

        return corsHeaders(new Response(buffer, {
          status: 200,
          headers: {
            'Content-Type': msg.media.mimetype || 'image/jpeg',
            'Cache-Control': 'public, max-age=3600',
          },
        }))
      }

      // ─── 404 ─────────────────────────────────────────────────

      return corsHeaders(jsonResponse({ ok: false, error: 'Ruta no encontrada' }, 404))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      console.error('Error en request:', reason)
      return corsHeaders(errorResponse(`Error interno: ${reason}`, 500))
    }
  }

  // ─── Public API ────────────────────────────────────────────────────

  const start = async (): Promise<void> => {
    if (abortController) return // Already started

    abortController = new AbortController()

    Deno.serve({
      port: deps.port,
      signal: abortController.signal,
      onListen: ({ port, hostname }) => {
        console.log(`\n═══════════════════════════════════════════`)
        console.log(`  🌐 Web UI:     http://localhost:${port}`)
        console.log(`  📡 API:        http://localhost:${port}/api/`)
        console.log(`  ⏰ CRON hora:  ${new Date().toLocaleString('es-VE', { timeZone: 'America/Caracas' })}`)
        console.log(`═══════════════════════════════════════════\n`)
      },
    }, handleRequest)
  }

  const stop = async (): Promise<void> => {
    if (abortController) {
      abortController.abort()
      abortController = null
      console.log('Servidor web detenido')
    }
  }

  return { start, stop }
}
