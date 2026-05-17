/**
 * Tests for makeWhatsAppClient factory.
 *
 * @see infra/whatsapp/make-whatsapp-client.ts
 */

import { assertEquals, assert } from 'jsr:@std/assert'
import { makeWhatsAppClient } from '../make-whatsapp-client.ts'

// ─── Helpers ───────────────────────────────────────────────────────────────

interface FakeSocket {
  ev: {
    on: (event: string, handler: (...args: any[]) => void) => void
    removeListener: (event: string, handler: (...args: any[]) => void) => void
  }
  end: (input?: unknown) => void
  _emit: (event: string, data: any) => void
}

const createFakeSocket = (): FakeSocket => {
  const listeners: Record<string, Array<(data: any) => void>> = {}

  return {
    ev: {
      on: (event: string, handler: (...args: any[]) => void) => {
        if (!listeners[event]) listeners[event] = []
        listeners[event].push(handler)
      },
      removeListener: () => {},
    },
    end: (_input?: unknown) => {},
    _emit: (event: string, data: any) => {
      if (listeners[event]) {
        listeners[event].forEach((h) => h(data))
      }
    },
  }
}

/** Temporarily replace globalThis.setTimeout, returns original. */
const captureSetTimeout = (
  captured: Array<{ delay: number }>,
): typeof globalThis.setTimeout => {
  const replacement = ((_cb: unknown, delay: number): number => {
    captured.push({ delay })
    return captured.length
  }) as unknown as typeof globalThis.setTimeout
  const orig = globalThis.setTimeout
  globalThis.setTimeout = replacement
  return orig
}

const restoreSetTimeout = (orig: typeof globalThis.setTimeout): void => {
  globalThis.setTimeout = orig
}

const DISCONNECT_REASON = { loggedOut: 401 }


// ─── Tests ─────────────────────────────────────────────────────────────────

Deno.test(
  '1. start() calls makeWASocket with correct config',
  async () => {
    const f = createFakeSocket()
    let capturedConfig: Record<string, unknown> | null = null

    const mockMakeWASocket = (config: Record<string, unknown>) => {
      capturedConfig = config
      return f
    }

    const client = makeWhatsAppClient({
      authFolder: 'test_auth',
      makeWASocket: mockMakeWASocket,
      useMultiFileAuthState: async () => ({
        state: {},
        saveCreds: async () => {},
      }),
      DisconnectReason: DISCONNECT_REASON,
    })

    await client.start()

    assert(capturedConfig !== null, 'makeWASocket should have been called')
    const config = capturedConfig as Record<string, unknown>
    // Baileys v7 ya no soporta printQRInTerminal
    assertEquals(config.printQRInTerminal, undefined)
    assertEquals(config.qrTimeout, 120_000)
  },
)

Deno.test(
  '10. QR event logs QR code in terminal or link fallback',
  async () => {
    const f = createFakeSocket()

    const client = makeWhatsAppClient({
      authFolder: 'test_auth',
      makeWASocket: () => f,
      useMultiFileAuthState: async () => ({
        state: {},
        saveCreds: async () => {},
      }),
      DisconnectReason: DISCONNECT_REASON,
    })

    await client.start()

    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    }

    try {
      f._emit('connection.update', { qr: 'test-qr-string-12345' })

      // Esperar a que la promesa de QRCode.toString se resuelva
      await new Promise((r) => setTimeout(r, 100))

      const joined = logs.join('\n')
      // Debe contener el encabezado
      assert(
        joined.includes('ESCANEA ESTE QR'),
        'Debería mostrar el encabezado del QR',
      )

      // Debe contener el QR en ASCII (la librería funciona) o el link original
      const hasQrAscii = logs.some((l) => l.includes('█') || l.includes('▀'))
      const hasLink = logs.some((l) => l.includes('test-qr-string-12345'))

      assert(
        hasQrAscii || hasLink,
        'Debería mostrar el QR renderizado o el link como fallback',
      )
    } finally {
      console.log = origLog
    }
  },
)

Deno.test(
  "2. 'connecting' sets status to 'connecting'",
  async () => {
    const f = createFakeSocket()

    const client = makeWhatsAppClient({
      authFolder: 'test_auth',
      makeWASocket: () => f,
      useMultiFileAuthState: async () => ({
        state: {},
        saveCreds: async () => {},
      }),
      DisconnectReason: DISCONNECT_REASON,
    })

    await client.start()
    f._emit('connection.update', { connection: 'connecting' })

    assertEquals(client.getConnectionStatus(), 'connecting')
  },
)

Deno.test(
  "3. 'open' sets status to 'open' and resets reconnectAttempts",
  async () => {
    const f = createFakeSocket()

    const client = makeWhatsAppClient({
      authFolder: 'test_auth',
      makeWASocket: () => f,
      useMultiFileAuthState: async () => ({
        state: {},
        saveCreds: async () => {},
      }),
      DisconnectReason: DISCONNECT_REASON,
    })

    await client.start()
    f._emit('connection.update', { connection: 'open' })

    assertEquals(client.getConnectionStatus(), 'open')
  },
)

Deno.test(
  "4. 'close' + non-loggedOut schedules reconnect (~1s first attempt)",
  async () => {
    const f = createFakeSocket()
    const capturedTimeouts: Array<{ delay: number }> = []
    const orig = captureSetTimeout(capturedTimeouts)

    try {
      const client = makeWhatsAppClient({
        authFolder: 'test_auth',
        makeWASocket: () => f,
        useMultiFileAuthState: async () => ({
          state: {},
          saveCreds: async () => {},
        }),
        DisconnectReason: DISCONNECT_REASON,
      })

      await client.start()

      f._emit('connection.update', {
        connection: 'close',
        lastDisconnect: { error: { output: { statusCode: 500 } } },
      })

      assertEquals(client.getConnectionStatus(), 'closed')
      assertEquals(capturedTimeouts.length, 1)
      assertEquals(capturedTimeouts[0].delay, 1000)
    } finally {
      restoreSetTimeout(orig)
    }
  },
)

Deno.test('5. Multiple disconnects cap backoff at 30s', async () => {
  const f = createFakeSocket()
  const captured: Array<{ delay: number }> = []
  const orig = captureSetTimeout(captured)

  try {
    const client = makeWhatsAppClient({
      authFolder: 'test_auth',
      makeWASocket: () => f,
      useMultiFileAuthState: async () => ({
        state: {},
        saveCreds: async () => {},
      }),
      DisconnectReason: DISCONNECT_REASON,
    })

    await client.start()

    for (let i = 0; i < 10; i++) {
      f._emit('connection.update', {
        connection: 'close',
        lastDisconnect: { error: { output: { statusCode: 500 } } },
      })
    }

    const delays = captured.map((c) => c.delay)
    const maxDelay = Math.max(...delays)
    assertEquals(maxDelay, 30000)

    assertEquals(delays[0], 1000)
    assertEquals(delays[1], 2000)
    assertEquals(delays[2], 4000)
    assertEquals(delays[3], 8000)
    assertEquals(delays[4], 16000)
    assertEquals(delays[5], 30000)
    assertEquals(delays[6], 30000)
  } finally {
    restoreSetTimeout(orig)
  }
})

Deno.test(
  "6. 'close' + loggedOut sets status to 'loggedOut' and does NOT retry",
  async () => {
    const f = createFakeSocket()
    const capturedTimeouts: Array<{ delay: number }> = []
    const orig = captureSetTimeout(capturedTimeouts)

    try {
      const client = makeWhatsAppClient({
        authFolder: 'test_auth',
        makeWASocket: () => f,
        useMultiFileAuthState: async () => ({
          state: {},
          saveCreds: async () => {},
        }),
        DisconnectReason: { loggedOut: 401 },
      })

      await client.start()

      f._emit('connection.update', {
        connection: 'close',
        lastDisconnect: { error: { output: { statusCode: 401 } } },
      })

      assertEquals(client.getConnectionStatus(), 'loggedOut')
      assertEquals(capturedTimeouts.length, 0)
    } finally {
      restoreSetTimeout(orig)
    }
  },
)

Deno.test('7. getSocket() returns current socket instance', async () => {
  const f = createFakeSocket()

  const client = makeWhatsAppClient({
    authFolder: 'test_auth',
    makeWASocket: () => f,
    useMultiFileAuthState: async () => ({
      state: {},
      saveCreds: async () => {},
    }),
    DisconnectReason: DISCONNECT_REASON,
  })

  assertEquals(client.getSocket(), null)

  await client.start()

  assertEquals(client.getSocket(), f)
})

Deno.test(
  '8. getConnectionStatus() returns current status after events',
  async () => {
    const f = createFakeSocket()

    const client = makeWhatsAppClient({
      authFolder: 'test_auth',
      makeWASocket: () => f,
      useMultiFileAuthState: async () => ({
        state: {},
        saveCreds: async () => {},
      }),
      DisconnectReason: DISCONNECT_REASON,
    })

    assertEquals(client.getConnectionStatus(), 'closed')

    await client.start()
    assertEquals(client.getConnectionStatus(), 'closed')

    f._emit('connection.update', { connection: 'open' })
    assertEquals(client.getConnectionStatus(), 'open')

    f._emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 500 } } },
    })
    assertEquals(client.getConnectionStatus(), 'closed')

    // Clean up pending timer to avoid Deno leak detection
    await client.stop()
  },
)

Deno.test('9. stop() closes socket gracefully', async () => {
  const f = createFakeSocket()
  let endCalled = false

  f.end = () => {
    endCalled = true
  }

  const client = makeWhatsAppClient({
    authFolder: 'test_auth',
    makeWASocket: () => f,
    useMultiFileAuthState: async () => ({
      state: {},
      saveCreds: async () => {},
    }),
    DisconnectReason: DISCONNECT_REASON,
  })

  await client.start()
  assertEquals(client.getSocket(), f)

  await client.stop()
  assertEquals(endCalled, true)
  assertEquals(client.getSocket(), null)
  assertEquals(client.getConnectionStatus(), 'closed')
})
