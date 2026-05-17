/**
 * CRON Scheduler — Simple interval-based job scheduling.
 *
 * Manages start/stop/reload for morning and night CRON jobs.
 * Supports manual trigger for testing.
 * Uses setInterval instead of @std/cron for full lifecycle control.
 *
 * @see docs/spec-whatsapp-service.md section 8.4
 */

import { success, failure, isFailure, type Result } from '../../types/result.ts'
import type { CronConfig, CronEntryConfig } from './make-cron-config.ts'

// ─── Types ─────────────────────────────────────────────────────────────────

export interface CronSchedulerDeps {
  /** Function to send a WhatsApp message */
  sendMessage: (jid: string, text: string) => Promise<Result<void, string>>
  /** Current target JID (group or contact) */
  getTargetJid: () => string
  /** Optional builder for real morning message data */
  buildMorningMessage?: (date?: string) => Promise<Result<string, string>>
  /** Optional builder for real night message data */
  buildNightMessage?: (date?: string) => Promise<Result<string, string>>
}

export interface CronScheduler {
  /** Start all cron jobs from config */
  startAll: (config: CronConfig) => void
  /** Stop all running cron jobs */
  stopAll: () => void
  /** Reload cron jobs from updated config */
  reload: (config: CronConfig) => void
  /** Manually trigger morning cron */
  triggerMorning: (config: CronConfig) => Promise<Result<void, string>>
  /** Manually trigger night cron */
  triggerNight: (config: CronConfig) => Promise<Result<void, string>>
  /** Preview rendered morning message */
  previewMorning: (config: CronConfig) => string
  /** Preview rendered night message */
  previewNight: (config: CronConfig) => string
}

// ─── Message helpers ───────────────────────────────────────────────────────

const getTodayDate = (): string => {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const getDayName = (): string => {
  const days = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
  return days[new Date().getDay()]
}

const formatTime = (): string => {
  const now = new Date()
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/**
 * Replaces template placeholders in the message.
 * Supports: {{date}}, {{day}}, {{time}}
 */
const renderMessage = (template: string): string => {
  return template
    .replace(/\{\{date\}\}/g, getTodayDate())
    .replace(/\{\{day\}\}/g, getDayName())
    .replace(/\{\{time\}\}/g, formatTime())
}

/**
 * Check if current time matches HH:mm within a 1-minute window.
 */
const isTimeMatch = (hhmm: string): boolean => {
  const now = new Date()
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const current = `${hh}:${mm}`
  return current === hhmm
}

/**
 * Check if today's day-of-week matches a CRON days expression.
 * Supports: "*" (any), "1-5" (Mon-Fri), "1-6" (Mon-Sat), "0,6" (Sat-Sun)
 */
const isDayMatch = (daysExpr: string): boolean => {
  if (daysExpr === '*') return true

  const today = new Date().getDay() // 0=Sun, 1=Mon, ..., 6=Sat

  // Parse ranges like "1-5" and lists like "0,6"
  for (const part of daysExpr.split(',')) {
    const trimmed = part.trim()
    if (trimmed.includes('-')) {
      const [start, end] = trimmed.split('-').map(Number)
      if (today >= start && today <= end) return true
    } else if (Number(trimmed) === today) {
      return true
    }
  }

  return false
}

// ─── Factory ───────────────────────────────────────────────────────────────

export const makeCronScheduler = (deps: CronSchedulerDeps): CronScheduler => {
  let checkInterval: ReturnType<typeof setInterval> | null = null
  let morningLastFired: string | null = null
  let nightLastFired: string | null = null

  // Store current config for checker
  let currentConfig: CronConfig | null = null

  // Check every 30 seconds (half-minute granularity)
  const CHECK_INTERVAL_MS = 30_000

  // ─── Minute checker ───────────────────────────────────────────────

  const tick = async (): Promise<void> => {
    if (!currentConfig) return

    const now = new Date()
    const todayKey = getTodayDate()

    // Morning check
    if (currentConfig.morning.enabled) {
      const fireKey = `${todayKey}-${currentConfig.morning.time}`
      if (isTimeMatch(currentConfig.morning.time) && morningLastFired !== fireKey) {
        if (isDayMatch(currentConfig.morning.days)) {
          morningLastFired = fireKey
          console.log(`[${now.toISOString()}] ⏰ CRON MATUTINO disparado`)
          await executeJob(currentConfig.morning, 'MATUTINO', currentConfig.targetJid, deps.buildMorningMessage)
        }
      }
    }

    // Night check
    if (currentConfig.night.enabled) {
      const fireKey = `${todayKey}-${currentConfig.night.time}`
      if (isTimeMatch(currentConfig.night.time) && nightLastFired !== fireKey) {
        if (isDayMatch(currentConfig.night.days)) {
          nightLastFired = fireKey
          console.log(`[${now.toISOString()}] ⏰ CRON NOCTURNO disparado`)
          await executeJob(currentConfig.night, 'NOCTURNO', currentConfig.targetJid, deps.buildNightMessage)
        }
      }
    }
  }

  // ─── Job executor ──────────────────────────────────────────────────

  const executeJob = async (
    entry: CronEntryConfig,
    label: string,
    targetJidOverride?: string,
    builder?: (date?: string) => Promise<Result<string, string>>,
  ): Promise<Result<void, string>> => {
    const jid = targetJidOverride || deps.getTargetJid()
    if (!jid) {
      console.error(`[${label}] No hay JID destino configurado`)
      return failure('No hay JID destino configurado')
    }

    // Try builder first if available
    let message: string
    if (builder) {
      const builderResult = await builder(getTodayDate())
      if (isFailure(builderResult)) {
        console.warn(`[${label}] Builder falló: ${builderResult.getError()}. Usando plantilla.`)
        message = renderMessage(entry.message)
      } else {
        message = builderResult.getValue()
      }
    } else {
      message = renderMessage(entry.message)
    }

    const result = await deps.sendMessage(jid, message)

    if (isFailure(result)) {
      console.error(`[${label}] Error al enviar: ${result.getError()}`)
    } else {
      console.log(`[${label}] Mensaje enviado correctamente`)
    }

    return result
  }

  // ─── Public API ────────────────────────────────────────────────────

  const startAll = (config: CronConfig): void => {
    currentConfig = config
    morningLastFired = null
    nightLastFired = null

    if (checkInterval !== null) {
      clearInterval(checkInterval)
    }

    checkInterval = setInterval(tick, CHECK_INTERVAL_MS)

    console.log('✅ CRON scheduler iniciado')
    if (config.morning.enabled) {
      console.log(`   🌞 Matutino: ${config.morning.time} (${config.morning.days !== '*' ? `días ${config.morning.days}` : 'diario'})`)
    } else {
      console.log(`   🌞 Matutino: deshabilitado`)
    }
    if (config.night.enabled) {
      console.log(`   🌙 Nocturno: ${config.night.time} (${config.night.days !== '*' ? `días ${config.night.days}` : 'diario'})`)
    } else {
      console.log(`   🌙 Nocturno: deshabilitado`)
    }

    // Also do an immediate check
    tick()
  }

  const stopAll = (): void => {
    if (checkInterval !== null) {
      clearInterval(checkInterval)
      checkInterval = null
    }
    currentConfig = null
    morningLastFired = null
    nightLastFired = null
    console.log('CRON scheduler detenido')
  }

  const reload = (config: CronConfig): void => {
    console.log('Recargando configuración CRON...')
    startAll(config)
  }

  const triggerMorning = async (config: CronConfig): Promise<Result<void, string>> => {
    console.log('🔵 Gatillo manual: CRON MATUTINO')
    return executeJob(config.morning, 'MATUTINO (manual)', config.targetJid, deps.buildMorningMessage)
  }

  const triggerNight = async (config: CronConfig): Promise<Result<void, string>> => {
    console.log('🟡 Gatillo manual: CRON NOCTURNO')
    return executeJob(config.night, 'NOCTURNO (manual)', config.targetJid, deps.buildNightMessage)
  }

  const previewMorning = (config: CronConfig): string => {
    return renderMessage(config.morning.message)
  }

  const previewNight = (config: CronConfig): string => {
    return renderMessage(config.night.message)
  }

  return {
    startAll,
    stopAll,
    reload,
    triggerMorning,
    triggerNight,
    previewMorning,
    previewNight,
  }
}
