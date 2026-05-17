/**
 * whatsapp-deno — Multiservicio Los Compas WhatsApp Bot
 *
 * Bot de WhatsApp para envío de mensajes CRON:
 *   - Matutino (8:30 AM): Checklist diario + lavadoras pendientes de retiro
 *   - Nocturno (7:30 PM Lun-Sáb): Reporte de ventas del día
 *
 * Web UI para configurar horarios, mensajes y gatillar manualmente.
 *
 * Stack: Deno + Baileys + Supabase
 * Patrones: Value Objects, Result Pattern, Make Pattern (DI funcional)
 *
 * @see docs/spec-whatsapp-service.md — Especificación completa
 */

import { success, failure, isFailure } from './types/result.ts'
import { makeWhatsAppClient, type WASocket } from './infra/whatsapp/make-whatsapp-client.ts'
import { makeSendMessage } from './infra/whatsapp/make-send-message.ts'
import { makeGroupFinder } from './infra/whatsapp/make-group-finder.ts'
import { makeMessageStore } from './infra/whatsapp/make-message-store.ts'
import { makeCronConfig } from './infra/cron/make-cron-config.ts'
import { makeCronScheduler } from './infra/cron/make-cron-scheduler.ts'
import { makeWebServer } from './app/web/make-web-server.ts'
import {
  makeSupabaseClient,
  getSupabaseEnv,
} from './infra/supabase/make-supabase-client.ts'
import { makeRentalsRepository } from './infra/supabase/make-rentals-repository.ts'
import { makeSalesRepository } from './infra/supabase/make-sales-repository.ts'
import { makeExchangeRateRepository } from './infra/supabase/make-exchange-rate-repository.ts'
import { makeSalesReportService } from './domain/services/make-sales-report-service.ts'
import { makeChecklistService } from './domain/services/make-checklist-service.ts'
import { makeMediaDownloader } from './infra/whatsapp/make-media-downloader.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js'

// ─── Module-level state ────────────────────────────────────────────────────

let _sendMessage: ReturnType<typeof makeSendMessage> | null = null
let _bootstrapPromise: Promise<void> | null = null
let _connectionStatus: () => string = () => 'closed'
let _webServer: ReturnType<typeof makeWebServer> | null = null
let _client: ReturnType<typeof makeWhatsAppClient> | null = null
let _cronScheduler: ReturnType<typeof makeCronScheduler> | null = null
let _cronConfigManager: ReturnType<typeof makeCronConfig> | null = null
let _messageStore: ReturnType<typeof makeMessageStore> | null = null
let _supabase: SupabaseClient | null = null
let _rentalsRepo: ReturnType<typeof makeRentalsRepository> | null = null
let _salesRepo: ReturnType<typeof makeSalesRepository> | null = null
let _exchangeRateRepo: ReturnType<typeof makeExchangeRateRepository> | null = null
let _salesReportService: ReturnType<typeof makeSalesReportService> | null = null
let _checklistService: ReturnType<typeof makeChecklistService> | null = null

// Target JID — mutable, updated via config or group detection
let _targetJid = ''

const getTargetJid = (): string => _targetJid
const setTargetJid = (jid: string) => { _targetJid = jid }

/**
 * Returns the Supabase client. 
 * Throws if bootstrap has not been called or Supabase init failed.
 */
export const getSupabase = (): SupabaseClient => {
  if (!_supabase) throw new Error('Supabase no inicializado')
  return _supabase
}

/**
 * Returns the Rentals repository.
 * Throws if bootstrap has not been called.
 */
export const getRentalsRepo = (): ReturnType<typeof makeRentalsRepository> => {
  if (!_rentalsRepo) throw new Error('Repositorio de alquileres no inicializado')
  return _rentalsRepo
}

export const getSalesReportService = (): ReturnType<typeof makeSalesReportService> => {
  if (!_salesReportService) throw new Error('Servicio de reportes no inicializado')
  return _salesReportService
}

export const getChecklistService = (): ReturnType<typeof makeChecklistService> => {
  if (!_checklistService) throw new Error('Servicio de checklist no inicializado')
  return _checklistService
}

/**
 * Returns the configured sendMessage function.
 * Throws if bootstrap has not been called yet.
 */
export const getSendMessage = (): ReturnType<typeof makeSendMessage> => {
  if (!_sendMessage) throw new Error('WhatsApp no iniciado')
  return _sendMessage
}

/**
 * Ensures bootstrap has run. Idempotent — safe to call multiple times.
 */
export const ensureBootstrapped = async (): Promise<void> => {
  if (!_bootstrapPromise) {
    _bootstrapPromise = bootstrap()
  }
  await _bootstrapPromise
}

// ─── Bootstrapping ─────────────────────────────────────────────────────────

const bootstrap = async () => {
  console.log('═══════════════════════════════════════════')
  console.log('  Multiservicio Los Compas — WhatsApp Bot')
  console.log('═══════════════════════════════════════════\n')

  // ─── Phase 1: Init config ──────────────────────────────────────

  console.log('[1/5] Inicializando configuración CRON...')
  _cronConfigManager = makeCronConfig({
    configPath: './config/cron-config.json',
  })

  // Ensure config directory exists
  try {
    await Deno.mkdir('./config', { recursive: true })
  } catch {
    // directory already exists
  }

  const cronConfigResult = await _cronConfigManager.read()
  if (isFailure(cronConfigResult)) {
    console.log(`  ⚠️  Error al leer config: ${cronConfigResult.getError()}`)
    console.log('  Usando configuración por defecto...')
  }

  const initialConfig = isFailure(cronConfigResult)
    ? _cronConfigManager.getDefaults()
    : cronConfigResult.getValue()

  // Set target JID from saved config
  if (initialConfig.targetJid) {
    setTargetJid(initialConfig.targetJid)
  }

  // ─── Phase 1.5: Init Supabase ──────────────────────────────────

  console.log('[1.5/5] Inicializando Supabase...')
  const supabaseEnv = getSupabaseEnv()
  const supabaseResult = makeSupabaseClient(supabaseEnv)

  if (isFailure(supabaseResult)) {
    console.log(`  ⚠️  Error al conectar Supabase: ${supabaseResult.getError()}`)
    console.log('  💡 El bot funcionará sin datos de Supabase')
  } else {
    _supabase = supabaseResult.getValue().client
    _rentalsRepo = makeRentalsRepository({ supabase: _supabase })
    _salesRepo = makeSalesRepository({ supabase: _supabase })
    _exchangeRateRepo = makeExchangeRateRepository({ supabase: _supabase })
    console.log('  ✅ Supabase conectado correctamente')

    // Quick test: check pending rentals
    const pendingResult = await _rentalsRepo.getPendingPickups()
    if (!isFailure(pendingResult)) {
      const pending = pendingResult.getValue()
      if (pending.length > 0) {
        console.log(`  📋 ${pending.length} lavadora(s) pendiente(s) de retiro`)
        for (const r of pending) {
          const status = r.isPaid ? '✅ Pagó' : '❌ No pagó'
          console.log(`     ${r.machineLabel} — ${r.customer?.name} — ${status}`)
        }
      } else {
        console.log('  ✅ No hay lavadoras pendientes de retiro')
      }
    }
  }

  // ─── Phase 1.6: Init report services ───────────────────────────

  console.log('[1.6/6] Inicializando servicios de reportes...')
  if (_salesRepo && _exchangeRateRepo) {
    _salesReportService = makeSalesReportService({
      salesRepo: _salesRepo,
      exchangeRateRepo: _exchangeRateRepo,
    })
    _checklistService = makeChecklistService({
      rentalsRepo: _rentalsRepo!,
    })
    console.log('  ✅ Servicios de reportes inicializados')
  } else {
    console.log('  ⚠️  Servicios de reportes no disponibles (sin Supabase)')
  }

  // ─── Phase 2: Init cron scheduler ──────────────────────────────

  console.log('[2/6] Inicializando programador CRON...')
  _cronScheduler = makeCronScheduler({
    sendMessage: async (jid: string, text: string) => {
      if (!_sendMessage) return failure('WhatsApp no iniciado')
      return _sendMessage(jid, text)
    },
    getTargetJid,
    buildMorningMessage: _checklistService
      ? (date?: string) => _checklistService!.buildMorningMessage(date)
      : undefined,
    buildNightMessage: _salesReportService
      ? (date?: string) => _salesReportService!.buildNightMessage(date || new Date().toISOString().slice(0, 10))
      : undefined,
  })

  _cronScheduler.startAll(initialConfig)

  // ─── Phase 3: Start web server ─────────────────────────────────

  console.log('[3/6] Iniciando servidor web...')
  // Create message store (starts listening after WhatsApp connects)
  _messageStore = makeMessageStore()

  // Media downloader (lazy — socket is obtained at call time)
  const mediaDownloader = makeMediaDownloader({
    getSocket: () => _client ? _client.getSocket() : null,
  })

  _webServer = makeWebServer({
    port: 3000,
    cronConfig: _cronConfigManager,
    cronScheduler: _cronScheduler,
    messageStore: _messageStore,
    sendMessageToJid: async (jid, text) => {
      const fn = _sendMessage || (() => Promise.resolve(failure('WhatsApp no iniciado')))
      return fn(jid, text)
    },
    getConnectionStatus: () => _client ? _client.getConnectionStatus() : 'closed',
    getTargetJid,
    downloadMedia: (key, content) => mediaDownloader.download(key, content),
  })

  await _webServer.start()

  // ─── Phase 4: Start WhatsApp ───────────────────────────────────

  console.log('[4/6] Iniciando WhatsApp Client...')
  _client = makeWhatsAppClient({ authFolder: 'auth_info' })
  _connectionStatus = _client.getConnectionStatus

  await _client.start()
  console.log(`  Estado: ${_client.getConnectionStatus()}`)

  // ─── Phase 6: Post-connection setup ────────────────────────────

  console.log('[5/6] Configurando servicios post-conexión...')

  // Create send message
  const sendMessage = makeSendMessage({ getSocket: _client.getSocket })
  _sendMessage = sendMessage

  // Start listening for incoming messages
  const sock = _client.getSocket()
  if (sock && _messageStore) {
    _messageStore.startListening(sock)
  }

  // Find group
  const findGroup = makeGroupFinder({
    getSocket: _client.getSocket,
    getConnectionStatus: _client.getConnectionStatus,
  })

  console.log('  Buscando grupo "Multiservicio Los Compas"...')
  const groupResult = await findGroup('Multiservicio Los Compas')

  if (isFailure(groupResult)) {
    console.log(`  ⚠️  Grupo no encontrado: ${groupResult.getError()}`)
    console.log('  💡 Configura el JID manualmente desde la Web UI')
  } else {
    const groupJid = groupResult.getValue()
    console.log(`  ✅ Grupo encontrado: ${groupJid}`)
    setTargetJid(groupJid)

    // Save discovered JID to config
    const configResult = await _cronConfigManager.read()
    if (!isFailure(configResult)) {
      const config = configResult.getValue()
      if (config.targetJid !== groupJid) {
        config.targetJid = groupJid
        await _cronConfigManager.write(config)
      }
    }
  }

  console.log('\n═══════════════════════════════════════════')
  console.log('  ✅ Sistema listo')
  console.log('═══════════════════════════════════════════\n')
}

// ─── Clean shutdown ────────────────────────────────────────────────────────

const shutdown = async () => {
  console.log('\nDeteniendo sistema...')
  if (_cronScheduler) _cronScheduler.stopAll()
  if (_webServer) await _webServer.stop()
  console.log('Sistema detenido. ¡Hasta luego!')
}

Deno.addSignalListener('SIGINT', async () => {
  await shutdown()
  Deno.exit(0)
})

Deno.addSignalListener('SIGTERM', async () => {
  await shutdown()
  Deno.exit(0)
})

// Export para uso desde Danet modules y CRON jobs
export { bootstrap }
export type { WhatsAppClient } from './infra/whatsapp/make-whatsapp-client.ts'

// ─── Entry point ───────────────────────────────────────────────────────────

if (import.meta.main) {
  bootstrap().catch((error) => {
    console.error('💥 Error fatal:', error)
    Deno.exit(1)
  })
}
