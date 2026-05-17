/**
 * CRON Config — Read/write persistent CRON configuration from a JSON file.
 *
 * Stores:
 *   - morning: { time, message, days }
 *   - night:   { time, message, days }
 *   - targetJid: the WhatsApp JID to send messages to
 *
 * @see docs/spec-whatsapp-service.md section 8
 */

import { success, failure, type Result } from '../../types/result.ts'
import { makeScheduleTime, type ScheduleTime } from '../../domain/value-objects/schedule-time.ts'

// ─── Types ─────────────────────────────────────────────────────────────────

export interface CronEntryConfig {
  /** Schedule time in HH:mm (Caracas timezone) */
  time: string
  /** CRON days expression: "*" = daily, "1-6" = Mon-Sat, etc. */
  days: string
  /** Message template to send. Supports {{date}} placeholder. */
  message: string
  /** Whether this cron is enabled */
  enabled: boolean
}

export interface CronConfig {
  morning: CronEntryConfig
  night: CronEntryConfig
  /** JID of the target group or contact */
  targetJid: string
  /** Timezone for scheduling */
  timezone: string
}

// ─── Defaults ──────────────────────────────────────────────────────────────

const DEFAULT_CONFIG: CronConfig = {
  morning: {
    time: '08:30',
    days: '*',
    message: `🌞 ¡Feliz {{day}} equipo! Vamos con todo.

Recordemos hoy:
✅ Limpieza del frente del local
✅ Limpieza del baño
✅ Revisar niveles del agua
✅ Ser siempre amables con nuestros clientes

¡A darle con toda!`,
    enabled: true,
  },
  night: {
    time: '19:30',
    days: '1-6',
    message: `🌙 Buenas equipo, cerramos el día.

Por favor, recordemos:
✅ Desconectar la lámpara del agua
✅ Dejar el local limpio y ordenado
✅ Limpiar la mesa de trabajo y la cocina

¡Gracias por el esfuerzo de hoy! 🙌`,
    enabled: true,
  },
  targetJid: '120363394083049638@g.us',
  timezone: 'America/Caracas',
}

// ─── Factory ───────────────────────────────────────────────────────────────

export interface CronConfigDeps {
  /** Path to the JSON config file */
  configPath: string
}

export const makeCronConfig = (deps: CronConfigDeps) => {
  // ─── Read ──────────────────────────────────────────────────────────

  const read = async (): Promise<Result<CronConfig, string>> => {
    try {
      const content = await Deno.readTextFile(deps.configPath)
      const parsed = JSON.parse(content) as CronConfig

      // Validate required fields with basic merging
      const config = {
        ...DEFAULT_CONFIG,
        ...parsed,
        morning: { ...DEFAULT_CONFIG.morning, ...parsed.morning },
        night: { ...DEFAULT_CONFIG.night, ...parsed.night },
      }

      // Validate times
      const morningTime = makeScheduleTime(config.morning.time)
      if (morningTime.isFailure) {
        return failure(`Hora matutina inválida: ${morningTime.getError()}`)
      }

      const nightTime = makeScheduleTime(config.night.time)
      if (nightTime.isFailure) {
        return failure(`Hora nocturna inválida: ${nightTime.getError()}`)
      }

      return success(config)
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) {
        // File doesn't exist yet — return defaults
        return success({ ...DEFAULT_CONFIG, targetJid: DEFAULT_CONFIG.targetJid })
      }
      const reason = error instanceof Error ? error.message : String(error)
      return failure(`Error al leer configuración: ${reason}`)
    }
  }

  // ─── Write ─────────────────────────────────────────────────────────

  const write = async (config: CronConfig): Promise<Result<void, string>> => {
    try {
      // Validate times before saving
      const morningTime = makeScheduleTime(config.morning.time)
      if (morningTime.isFailure) {
        return failure(`Hora matutina inválida: ${morningTime.getError()}`)
      }

      const nightTime = makeScheduleTime(config.night.time)
      if (nightTime.isFailure) {
        return failure(`Hora nocturna inválida: ${nightTime.getError()}`)
      }

      const json = JSON.stringify(config, null, 2)
      await Deno.writeTextFile(deps.configPath, json, { create: true })
      return success(undefined)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      return failure(`Error al guardar configuración: ${reason}`)
    }
  }

  // ─── Get defaults ──────────────────────────────────────────────────

  const getDefaults = (): CronConfig => ({ ...DEFAULT_CONFIG })

  return { read, write, getDefaults }
}

/** Extract type from factory */
export type CronConfigManager = ReturnType<typeof makeCronConfig>
