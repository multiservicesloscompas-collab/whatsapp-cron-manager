/**
 * Sales Repository — Supabase queries for daily sales data.
 *
 * Aggregates sales by payment method, handling both direct payments
 * and multi-method splits via the sale_payment_splits table.
 *
 * @see docs/spec-whatsapp-service.md section 9
 */

import { type SupabaseClient } from 'npm:@supabase/supabase-js'
import { success, failure, type Result } from '../../types/result.ts'
import type { DailySalesSummary, SaleRow } from '../../domain/entities/sale.ts'

// ─── Types ─────────────────────────────────────────────────────────────────

export interface SalesRepositoryDeps {
  supabase: SupabaseClient
}

export interface SalesRepository {
  /**
   * Get aggregated sales summary for a specific date.
   * If sale has payment splits, aggregates from splits.
   * Otherwise uses direct payment_method and totals.
   */
  getTodaySales: (date: string) => Promise<Result<DailySalesSummary, string>>
}

/**
 * Raw sale_payment_splits row from Supabase.
 */
interface SaleSplitRow {
  id: string
  sale_id: string
  payment_method: string
  amount_bs: number
  amount_usd: number
}

/**
 * Sale row with nested payment splits from the Supabase join.
 */
interface SaleWithSplitsRow extends SaleRow {
  sale_payment_splits: SaleSplitRow[]
}

// ─── Helpers ───────────────────────────────────────────────────────────────

const createEmptySummary = (): DailySalesSummary => ({
  totalBs: 0,
  totalUsd: 0,
  byPaymentMethod: {},
  exchangeRate: null,
  saleCount: 0,
})

// ─── Factory ───────────────────────────────────────────────────────────────

export const makeSalesRepository = (
  deps: SalesRepositoryDeps,
): SalesRepository => {
  const getTodaySales = async (
    date: string,
  ): Promise<Result<DailySalesSummary, string>> => {
    try {
      const { data, error } = await deps.supabase
        .from('sales')
        .select('*, sale_payment_splits(*)')
        .eq('date', date)

      if (error) {
        return failure(`Error al obtener ventas: ${error.message}`)
      }

      const rows = (data || []) as SaleWithSplitsRow[]
      if (rows.length === 0) return success(createEmptySummary())

      let totalBs = 0
      let totalUsd = 0
      let exchangeRate: number | null = null
      const byPaymentMethod: Record<
        string,
        { count: number; bs: number; usd: number }
      > = {}

      for (const sale of rows) {
        // Track the latest non-null exchange rate
        if (sale.exchange_rate != null) {
          exchangeRate = sale.exchange_rate
        }

        const splits = sale.sale_payment_splits

        if (splits && splits.length > 0) {
          // Aggregate from splits
          for (const split of splits) {
            const method = split.payment_method
            if (!byPaymentMethod[method]) {
              byPaymentMethod[method] = { count: 0, bs: 0, usd: 0 }
            }
            byPaymentMethod[method].count += 1
            byPaymentMethod[method].bs += split.amount_bs
            byPaymentMethod[method].usd += split.amount_usd
            totalBs += split.amount_bs
            totalUsd += split.amount_usd
          }
        } else {
          // Use direct fields from the sale
          const method = sale.payment_method
          if (!byPaymentMethod[method]) {
            byPaymentMethod[method] = { count: 0, bs: 0, usd: 0 }
          }
          byPaymentMethod[method].count += 1
          byPaymentMethod[method].bs += sale.total_bs
          byPaymentMethod[method].usd += sale.total_usd
          totalBs += sale.total_bs
          totalUsd += sale.total_usd
        }
      }

      return success({
        totalBs,
        totalUsd,
        byPaymentMethod,
        exchangeRate,
        saleCount: rows.length,
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      return failure(`Error inesperado: ${reason}`)
    }
  }

  return { getTodaySales }
}
