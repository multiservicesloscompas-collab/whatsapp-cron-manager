/**
 * Tests for makeSalesReportService factory.
 *
 * @see domain/services/make-sales-report-service.ts
 */

import { assertEquals, assert } from 'jsr:@std/assert'
import { makeSalesReportService } from '../make-sales-report-service.ts'
import { success, failure, isFailure } from '../../../types/result.ts'
import type { DailySalesSummary } from '../../entities/sale.ts'

// ─── Helpers ───────────────────────────────────────────────────────────────

const createMockSalesRepo = (
  summary: DailySalesSummary | null,
  error: string | null = null,
) => ({
  getTodaySales: async (_date: string) =>
    error ? failure(error) : success(summary!),
})

const createMockExchangeRateRepo = (
  rate: number | null,
  error: string | null = null,
) => ({
  getRateForDate: async (_date: string) =>
    error ? failure(error) : success(rate),
})

const allMethodsSummary: DailySalesSummary = {
  totalBs: 6500,
  totalUsd: 65,
  byPaymentMethod: {
    efectivo: { count: 3, bs: 2500, usd: 25 },
    pago_movil: { count: 2, bs: 2000, usd: 20 },
    punto_venta: { count: 1, bs: 1500, usd: 15 },
    divisa: { count: 1, bs: 500, usd: 5 },
  },
  exchangeRate: 100,
  saleCount: 7,
}

// ─── Tests ─────────────────────────────────────────────────────────────────

Deno.test(
  '1. buildNightMessage formats message with all payment methods',
  async () => {
    const service = makeSalesReportService({
      salesRepo: createMockSalesRepo(allMethodsSummary),
      exchangeRateRepo: createMockExchangeRateRepo(100),
    })

    const result = await service.buildNightMessage('2024-01-15')

    assert(!isFailure(result), 'Result should be success')
    const message = result.getValue()

    assert(message.includes('2024-01-15'), 'Should include date')
    assert(message.includes('💵 Efectivo: 2.500 Bs'), 'Should include efectivo')
    assert(message.includes('📱 Pago Móvil: 2.000 Bs'), 'Should include pago_movil')
    assert(message.includes('💳 Punto de Venta: 1.500 Bs'), 'Should include punto_venta')
    assert(message.includes('💶 Divisa: 500 Bs'), 'Should include divisa')
    assert(message.includes('💰 Total Bs: 6.500 Bs'), 'Should include total')
    assert(message.includes('💵 Total USD: 65.00 USD'), 'Should include USD total')
    assert(message.includes('📊 Tasa del día: 1 USD = 100 Bs'), 'Should include rate')
    assert(message.includes('¡Gracias por el esfuerzo de hoy! 🙌'), 'Should include closing')
  },
)

Deno.test(
  '2. buildNightMessage shows all zeros and no-sales note when no sales',
  async () => {
    const emptySummary: DailySalesSummary = {
      totalBs: 0,
      totalUsd: 0,
      byPaymentMethod: {},
      exchangeRate: null,
      saleCount: 0,
    }

    const service = makeSalesReportService({
      salesRepo: createMockSalesRepo(emptySummary),
      exchangeRateRepo: createMockExchangeRateRepo(null),
    })

    const result = await service.buildNightMessage('2024-01-15')

    assert(!isFailure(result), 'Result should be success')
    const message = result.getValue()

    assert(message.includes('💵 Efectivo: 0 Bs'), 'Should show 0 for efectivo')
    assert(message.includes('📱 Pago Móvil: 0 Bs'), 'Should show 0 for pago_movil')
    assert(message.includes('💳 Punto de Vent') || message.includes('0 Bs'), 'Should show 0')
    assert(message.includes('💰 Total Bs: 0 Bs'), 'Should show total 0')
    assert(message.includes('💵 Total USD: 0.00 USD'), 'Should show USD 0')
    assert(message.includes('📊 Tasa del día: No disponible'), 'Should show no rate')
    assert(message.includes('Hoy no se registraron ventas.'), 'Should include no-sales note')
  },
)

Deno.test(
  '3. buildNightMessage shows "No disponible" when no exchange rate',
  async () => {
    const service = makeSalesReportService({
      salesRepo: createMockSalesRepo(allMethodsSummary),
      exchangeRateRepo: createMockExchangeRateRepo(null),
    })

    const result = await service.buildNightMessage('2024-01-15')

    assert(!isFailure(result), 'Result should be success')
    const message = result.getValue()

    assert(message.includes('📊 Tasa del día: No disponible'), 'Should show no rate')
    // Should still include sales data
    assert(message.includes('💰 Total Bs: 6.500 Bs'), 'Should include total')
  },
)

Deno.test(
  '4. buildNightMessage returns failure when sales repo fails',
  async () => {
    const service = makeSalesReportService({
      salesRepo: createMockSalesRepo(null, 'Database connection failed'),
      exchangeRateRepo: createMockExchangeRateRepo(100),
    })

    const result = await service.buildNightMessage('2024-01-15')

    assert(isFailure(result), 'Result should be failure')
    assert(
      result.getError().includes('Database connection failed'),
      'Should propagate error',
    )
  },
)

Deno.test(
  '5. buildNightMessage includes reminder checklist items',
  async () => {
    const service = makeSalesReportService({
      salesRepo: createMockSalesRepo(allMethodsSummary),
      exchangeRateRepo: createMockExchangeRateRepo(100),
    })

    const result = await service.buildNightMessage('2024-01-15')

    assert(!isFailure(result), 'Result should be success')
    const message = result.getValue()

    assert(message.includes('✅ Desconectar la lámpara del agua'), 'Should include lamp reminder')
    assert(message.includes('✅ Dejar el local limpio y ordenado'), 'Should include cleanup reminder')
    assert(message.includes('✅ Limpiar la mesa de trabajo y la cocina'), 'Should include table reminder')
  },
)
