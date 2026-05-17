/**
 * Checklist Service — Builds the morning message with pending pickup list.
 *
 * Uses the existing rentals repository and formatRentalForChecklist helper
 * to generate the morning checklist WhatsApp message.
 *
 * @see docs/spec-whatsapp-service.md section 4.2
 */

import { success, failure, isFailure, type Result } from '../../types/result.ts'
import { formatRentalForChecklist } from '../entities/washer-rental.ts'
import type { RentalsRepository } from '../../infra/supabase/make-rentals-repository.ts'

// ─── Types ─────────────────────────────────────────────────────────────────

export interface ChecklistServiceDeps {
  rentalsRepo: RentalsRepository
}

export interface ChecklistService {
  /**
   * Builds the complete morning message with greeting, reminders, and pending pickups.
   * @param date Optional date string (YYYY-MM-DD). Defaults to today.
   */
  buildMorningMessage: (date?: string) => Promise<Result<string, string>>
}

// ─── Constants ─────────────────────────────────────────────────────────────

const MAX_CHECKLIST_ITEMS = 15

// ─── Helpers ───────────────────────────────────────────────────────────────

const getDayName = (): string => {
  const days = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
  return days[new Date().getDay()]
}

// ─── Factory ───────────────────────────────────────────────────────────────

export const makeChecklistService = (
  deps: ChecklistServiceDeps,
): ChecklistService => {
  const buildMorningMessage = async (
    _date?: string,
  ): Promise<Result<string, string>> => {
    const rentalsResult = await deps.rentalsRepo.getPendingPickups()
    if (isFailure(rentalsResult)) return failure(rentalsResult.getError())

    const allRentals = rentalsResult.getValue()
    const totalCount = allRentals.length

    const dayName = getDayName()
    const parts: string[] = [
      `🌞 ¡Feliz ${dayName} equipo! Vamos con todo.`,
      '',
      'Recordemos hoy:',
      '✅ Limpieza del frente del local',
      '✅ Limpieza del baño',
      '✅ Revisar niveles del agua',
      '✅ Ser siempre amables con nuestros clientes',
      '',
    ]

    if (totalCount === 0) {
      parts.push('📋 No hay lavadoras pendientes de retiro. ¡Buen trabajo!')
    } else {
      // Limit display to MAX_CHECKLIST_ITEMS
      const displayRentals = allRentals.slice(0, MAX_CHECKLIST_ITEMS)
      const checklistItems = displayRentals.map(formatRentalForChecklist)
      parts.push(`📋 TENEMOS ${totalCount} PENDIENTES PARA RETIRAR HOY:`)
      parts.push('')
      parts.push(...checklistItems)
    }

    parts.push('')
    parts.push('¡A darle con toda!')

    return success(parts.join('\n'))
  }

  return { buildMorningMessage }
}
