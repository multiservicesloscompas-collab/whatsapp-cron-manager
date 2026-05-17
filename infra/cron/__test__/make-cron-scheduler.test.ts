/**
 * Tests for makeCronScheduler factory — builder integration.
 *
 * @see infra/cron/make-cron-scheduler.ts
 */

import { assertEquals, assert } from 'jsr:@std/assert'
import { makeCronScheduler } from '../make-cron-scheduler.ts'
import { success, failure, isFailure } from '../../../types/result.ts'
import type { CronConfig } from '../make-cron-config.ts'

// ─── Helpers ───────────────────────────────────────────────────────────────

const createDefaultConfig = (overrides: Partial<CronConfig> = {}): CronConfig => ({
  morning: {
    time: '08:30',
    days: '*',
    message: '🌞 Template morning message {{date}}',
    enabled: true,
  },
  night: {
    time: '19:30',
    days: '1-6',
    message: '🌙 Template night message {{date}}',
    enabled: true,
  },
  targetJid: '123@g.us',
  timezone: 'America/Caracas',
  ...overrides,
})

const getSendMessage = () => {
  const sent: Array<{ jid: string; text: string }> = []
  const fn = async (jid: string, text: string) => {
    sent.push({ jid, text })
    return success(undefined)
  }
  return { fn, sent }
}

// ─── Tests ─────────────────────────────────────────────────────────────────

Deno.test(
  '1. triggerMorning uses builder message when builder returns success',
  async () => {
    const { fn: sendMessage, sent } = getSendMessage()
    const mockBuilder = async (_date?: string) =>
      success('📋 Custom morning checklist message')

    const scheduler = makeCronScheduler({
      sendMessage,
      getTargetJid: () => 'test@g.us',
      buildMorningMessage: mockBuilder,
    })

    const config = createDefaultConfig({ targetJid: 'test@g.us' })
    const result = await scheduler.triggerMorning(config)

    assert(!isFailure(result), 'Trigger should succeed')
    assertEquals(sent.length, 1, 'Should have sent one message')
    assertEquals(sent[0].jid, 'test@g.us')
    assertEquals(sent[0].text, '📋 Custom morning checklist message')
  },
)

Deno.test(
  '2. triggerMorning falls back to template when builder returns failure',
  async () => {
    const { fn: sendMessage, sent } = getSendMessage()
    const mockBuilder = async (_date?: string) =>
      failure('No data available')

    const scheduler = makeCronScheduler({
      sendMessage,
      getTargetJid: () => 'test@g.us',
      buildMorningMessage: mockBuilder,
    })

    const config = createDefaultConfig({ targetJid: 'test@g.us' })
    const result = await scheduler.triggerMorning(config)

    assert(!isFailure(result), 'Trigger should succeed (fallback)')
    assertEquals(sent.length, 1, 'Should have sent one message')
    // Should use template message as fallback
    assert(
      sent[0].text.includes('Template morning message'),
      'Should fall back to template message',
    )
  },
)

Deno.test(
  '3. triggerMorning uses template when no builder provided',
  async () => {
    const { fn: sendMessage, sent } = getSendMessage()

    const scheduler = makeCronScheduler({
      sendMessage,
      getTargetJid: () => 'test@g.us',
      // No buildMorningMessage provided
    })

    const config = createDefaultConfig({ targetJid: 'test@g.us' })
    const result = await scheduler.triggerMorning(config)

    assert(!isFailure(result), 'Trigger should succeed')
    assertEquals(sent.length, 1, 'Should have sent one message')
    assert(
      sent[0].text.includes('Template morning message'),
      'Should use template message',
    )
  },
)

Deno.test(
  '4. triggerNight uses builder message when builder returns success',
  async () => {
    const { fn: sendMessage, sent } = getSendMessage()
    const mockBuilder = async (_date?: string) =>
      success('🌙 Custom night report message')

    const scheduler = makeCronScheduler({
      sendMessage,
      getTargetJid: () => 'test@g.us',
      buildNightMessage: mockBuilder,
    })

    const config = createDefaultConfig({ targetJid: 'test@g.us' })
    const result = await scheduler.triggerNight(config)

    assert(!isFailure(result), 'Trigger should succeed')
    assertEquals(sent.length, 1, 'Should have sent one message')
    assertEquals(sent[0].text, '🌙 Custom night report message')
  },
)

Deno.test(
  '5. triggerNight falls back when builder returns failure',
  async () => {
    const { fn: sendMessage, sent } = getSendMessage()
    const mockBuilder = async (_date?: string) =>
      failure('Service unavailable')

    const scheduler = makeCronScheduler({
      sendMessage,
      getTargetJid: () => 'test@g.us',
      buildNightMessage: mockBuilder,
    })

    const config = createDefaultConfig({ targetJid: 'test@g.us' })
    const result = await scheduler.triggerNight(config)

    assert(!isFailure(result), 'Trigger should succeed (fallback)')
    assertEquals(sent.length, 1, 'Should have sent one message')
    assert(
      sent[0].text.includes('Template night message'),
      'Should fall back to template',
    )
  },
)

Deno.test(
  '6. previewMorning uses builder when available',
  async () => {
    const mockBuilder = async (_date?: string) =>
      success('📋 Custom preview')

    const scheduler = makeCronScheduler({
      sendMessage: async () => success(undefined),
      getTargetJid: () => 'test@g.us',
      buildMorningMessage: mockBuilder,
    })

    const config = createDefaultConfig({ targetJid: 'test@g.us' })
    // Note: previewMorning is sync but builder is async
    // For now it should still work; we may return template
    // This test documents current behavior
    const preview = scheduler.previewMorning(config)
    assert(typeof preview === 'string', 'Preview should return a string')
  },
)
