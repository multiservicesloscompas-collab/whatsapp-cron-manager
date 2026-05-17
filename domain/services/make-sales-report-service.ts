/**
 * Sales Report Service — Builds the night message with daily sales summary.
 *
 * Combines data from the sales repository and exchange rate repository
 * into a formatted WhatsApp message for the team.
 *
 * @see docs/spec-whatsapp-service.md section 4.3
 */

import { success, failure, isFailure, type Result } from '../../types/result.ts'
import { formatCurrency } from '../entities/sale.ts'
import type { SalesRepository } from '../../infra/supabase/make-sales-repository.ts'
import type { ExchangeRateRepository } from '../../infra/supabase/make-exchange-rate-repository.ts'

// ─── Types ─────────────────────────────────────────────────────────────────

export interface SalesReportServiceDeps {
  salesRepo: SalesRepository
  exchangeRateRepo: ExchangeRateRepository
}

export interface SalesReportService {
  /**
   * Builds the complete night message for a given date.
   */
  buildNightMessage: (date: string) => Promise<Result<string, string>>
}

// ─── Constants ─────────────────────────────────────────────────────────────

const PAYMENT_METHOD_LINES = [
  { key: 'efectivo', label: '💵 Efectivo' },
  { key: 'pago_movil', label: '📱 Pago Móvil' },
  { key: 'punto_venta', label: '💳 Punto de Venta' },
  { key: 'divisa', label: '💶 Divisa' },
] as const

// ─── Factory ───────────────────────────────────────────────────────────────

export const makeSalesReportService = (
  deps: SalesReportServiceDeps,
): SalesReportService => {
  const buildNightMessage = async (
    date: string,
  ): Promise<Result<string, string>> => {
    // Get sales data
    const salesResult = await deps.salesRepo.getTodaySales(date)
    if (isFailure(salesResult)) return failure(salesResult.getError())

    const summary = salesResult.getValue()

    // Get exchange rate (non-fatal — service continues if it fails)
    const rateResult = await deps.exchangeRateRepo.getRateForDate(date)
    const exchangeRate = !isFailure(rateResult) ? rateResult.getValue() : null

    // Build payment method lines
    const paymentLines = PAYMENT_METHOD_LINES.map(({ key, label }) => {
      const data = summary.byPaymentMethod[key]
      const bs = data ? data.bs : 0
      return `${label}: ${formatCurrency(bs)} Bs`
    })

    // Exchange rate line
    const rateLine = exchangeRate !== null
      ? `📊 Tasa del día: 1 USD = ${exchangeRate} Bs`
      : '📊 Tasa del día: No disponible'

    // USD total with 2 decimal places
    const usdFormatted = summary.totalUsd.toFixed(2)

    // No-sales note
    const noSalesNote = summary.saleCount === 0
      ? '\nHoy no se registraron ventas.'
      : ''

    const message = [
      `🌙 Buenas equipo, el día de hoy ${date} los montos registrados son:`,
      '',
      ...paymentLines,
      '',
      `💰 Total Bs: ${formatCurrency(summary.totalBs)} Bs`,
      `💵 Total USD: ${usdFormatted} USD`,
      '',
      rateLine,
      '',
      'Por favor, recordemos:',
      '✅ Desconectar la lámpara del agua',
      '✅ Dejar el local limpio y ordenado',
      '✅ Limpiar la mesa de trabajo y la cocina',
      noSalesNote,
      '¡Gracias por el esfuerzo de hoy! 🙌',
    ].filter(Boolean).join('\n')

    return success(message)
  }

  return { buildNightMessage }
}
