/**
 * Tests for makeSalesRepository factory.
 *
 * @see infra/supabase/make-sales-repository.ts
 */

import { assertEquals, assert } from 'jsr:@std/assert'
import { makeSalesRepository } from '../make-sales-repository.ts'
import { isFailure } from '../../../types/result.ts'
import type { DailySalesSummary } from '../../../domain/entities/sale.ts'

// ─── Helpers ───────────────────────────────────────────────────────────────

const createMockSupabase = (
  returnData: unknown[] | null,
  returnError: { message: string } | null = null,
) => ({
  from: () => ({
    select: () => ({
      eq: () => Promise.resolve({ data: returnData, error: returnError }),
    }),
  }),
})

// ─── Tests ─────────────────────────────────────────────────────────────────

Deno.test('1. getTodaySales returns summary with direct payment method', async () => {
  const mockData = [
    {
      id: 'sale-1',
      daily_number: 1,
      date: '2024-01-15',
      items: [],
      payment_method: 'efectivo',
      total_bs: 1500,
      total_usd: 15,
      exchange_rate: 100,
      notes: null,
      created_at: '2024-01-15T10:00:00.000Z',
      updated_at: '2024-01-15T10:00:00.000Z',
      sale_payment_splits: [],
    },
  ]

  const repo = makeSalesRepository({
    supabase: createMockSupabase(mockData) as any,
  })

  const result = await repo.getTodaySales('2024-01-15')

  assert(!isFailure(result), 'Result should be success')
  const summary = result.getValue()
  assertEquals(summary.totalBs, 1500)
  assertEquals(summary.totalUsd, 15)
  assertEquals(summary.saleCount, 1)
  assertEquals(summary.exchangeRate, 100)
  assertEquals(summary.byPaymentMethod.efectivo.count, 1)
  assertEquals(summary.byPaymentMethod.efectivo.bs, 1500)
  assertEquals(summary.byPaymentMethod.efectivo.usd, 15)
})

Deno.test('2. getTodaySales aggregates from splits when present', async () => {
  const mockData = [
    {
      id: 'sale-2',
      daily_number: 2,
      date: '2024-01-15',
      items: [],
      payment_method: 'efectivo',
      total_bs: 5000,
      total_usd: 50,
      exchange_rate: 100,
      notes: null,
      created_at: '2024-01-15T10:00:00.000Z',
      updated_at: '2024-01-15T10:00:00.000Z',
      sale_payment_splits: [
        { id: 'split-1', sale_id: 'sale-2', payment_method: 'efectivo', amount_bs: 2000, amount_usd: 20 },
        { id: 'split-2', sale_id: 'sale-2', payment_method: 'pago_movil', amount_bs: 3000, amount_usd: 30 },
      ],
    },
  ]

  const repo = makeSalesRepository({
    supabase: createMockSupabase(mockData) as any,
  })

  const result = await repo.getTodaySales('2024-01-15')

  assert(!isFailure(result), 'Result should be success')
  const summary = result.getValue()
  assertEquals(summary.totalBs, 5000)
  assertEquals(summary.totalUsd, 50)
  assertEquals(summary.saleCount, 1)
  // Should use split amounts, NOT direct sale fields
  assertEquals(summary.byPaymentMethod.efectivo.bs, 2000)
  assertEquals(summary.byPaymentMethod.efectivo.usd, 20)
  assertEquals(summary.byPaymentMethod.pago_movil.bs, 3000)
  assertEquals(summary.byPaymentMethod.pago_movil.usd, 30)
})

Deno.test('3. getTodaySales returns empty summary when no sales', async () => {
  const repo = makeSalesRepository({
    supabase: createMockSupabase([]) as any,
  })

  const result = await repo.getTodaySales('2024-01-15')

  assert(!isFailure(result), 'Result should be success')
  const summary = result.getValue()
  assertEquals(summary.totalBs, 0)
  assertEquals(summary.totalUsd, 0)
  assertEquals(summary.saleCount, 0)
  assertEquals(Object.keys(summary.byPaymentMethod).length, 0)
  assertEquals(summary.exchangeRate, null)
})

Deno.test('4. getTodaySales returns failure on Supabase error', async () => {
  const repo = makeSalesRepository({
    supabase: createMockSupabase(null, { message: 'Connection timeout' }) as any,
  })

  const result = await repo.getTodaySales('2024-01-15')

  assert(isFailure(result), 'Result should be failure')
  assert(
    result.getError().includes('Connection timeout'),
    'Error should contain Supabase message',
  )
})

Deno.test('5. getTodaySales aggregates multiple sales with mixed methods', async () => {
  const mockData = [
    {
      id: 'sale-3',
      daily_number: 3,
      date: '2024-01-15',
      items: [],
      payment_method: 'efectivo',
      total_bs: 1000,
      total_usd: 10,
      exchange_rate: 100,
      notes: null,
      created_at: '2024-01-15T10:00:00.000Z',
      updated_at: '2024-01-15T10:00:00.000Z',
      sale_payment_splits: [],
    },
    {
      id: 'sale-4',
      daily_number: 4,
      date: '2024-01-15',
      items: [],
      payment_method: 'pago_movil',
      total_bs: 2000,
      total_usd: 20,
      exchange_rate: 110,
      notes: null,
      created_at: '2024-01-15T11:00:00.000Z',
      updated_at: '2024-01-15T11:00:00.000Z',
      sale_payment_splits: [],
    },
  ]

  const repo = makeSalesRepository({
    supabase: createMockSupabase(mockData) as any,
  })

  const result = await repo.getTodaySales('2024-01-15')

  assert(!isFailure(result), 'Result should be success')
  const summary = result.getValue()
  assertEquals(summary.totalBs, 3000)
  assertEquals(summary.totalUsd, 30)
  assertEquals(summary.saleCount, 2)
  // Uses last non-null exchange rate
  assertEquals(summary.exchangeRate, 110)
  assertEquals(summary.byPaymentMethod.efectivo.bs, 1000)
  assertEquals(summary.byPaymentMethod.pago_movil.bs, 2000)
})
