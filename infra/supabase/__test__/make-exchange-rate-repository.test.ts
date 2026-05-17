/**
 * Tests for makeExchangeRateRepository factory.
 *
 * @see infra/supabase/make-exchange-rate-repository.ts
 */

import { assertEquals, assert } from 'jsr:@std/assert'
import { makeExchangeRateRepository } from '../make-exchange-rate-repository.ts'
import { isFailure } from '../../../types/result.ts'

// ─── Helpers ───────────────────────────────────────────────────────────────

const createMockSupabase = (
  returnData: unknown[] | null,
  returnError: { message: string } | null = null,
) => ({
  from: () => ({
    select: () => ({
      eq: () => ({
        order: () => ({
          limit: () =>
            Promise.resolve({ data: returnData, error: returnError }),
        }),
      }),
    }),
  }),
})

// ─── Tests ─────────────────────────────────────────────────────────────────

Deno.test('1. getRateForDate returns rate when found', async () => {
  const mockData = [
    { id: 'rate-1', date: '2024-01-15', rate: 100, updated_at: '2024-01-15T10:00:00.000Z' },
  ]

  const repo = makeExchangeRateRepository({
    supabase: createMockSupabase(mockData) as any,
  })

  const result = await repo.getRateForDate('2024-01-15')

  assert(!isFailure(result), 'Result should be success')
  assertEquals(result.getValue(), 100)
})

Deno.test('2. getRateForDate returns null when no rate found', async () => {
  const repo = makeExchangeRateRepository({
    supabase: createMockSupabase([]) as any,
  })

  const result = await repo.getRateForDate('2024-01-15')

  assert(!isFailure(result), 'Result should be success')
  assertEquals(result.getValue(), null)
})

Deno.test('3. getRateForDate returns failure on Supabase error', async () => {
  const repo = makeExchangeRateRepository({
    supabase: createMockSupabase(null, { message: 'Database error' }) as any,
  })

  const result = await repo.getRateForDate('2024-01-15')

  assert(isFailure(result), 'Result should be failure')
  assert(
    result.getError().includes('Database error'),
    'Error should contain Supabase message',
  )
})
