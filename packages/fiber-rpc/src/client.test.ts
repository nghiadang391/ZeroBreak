import { afterEach, describe, expect, it, vi } from 'vitest'
import { FnnClient, ckbHash256, ckbToShannonsHex, shannonsToCkb, currencyForEnvironment } from './client.js'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('FnnClient', () => {
  it('uses verified FNN RPC array params and hex formats', async () => {
    const calls: unknown[] = []
    globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)))
      return { ok: true, json: async () => ({ result: { pubkey: 'hub' } }) }
    }) as unknown as typeof fetch

    const client = new FnnClient('http://node/rpc')
    await client.nodeInfo()
    expect(calls[0]).toMatchObject({ method: 'node_info' })

    const invoice = await client.newInvoice({ amountCkb: 5, paymentHash: ckbHash256(`0x${'01'.repeat(32)}`) })
    expect(invoice).toBeTruthy()
    const request = calls[1] as { params: Array<{ amount: string; currency: string; payment_hash: string }> }
    expect(request.params[0]).toMatchObject({ amount: '0x1dcd6500', currency: 'Fibd' })
    expect(request.params[0].payment_hash).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it('converts CKB to shannons and back', () => {
    expect(ckbToShannonsHex(5)).toBe('0x1dcd6500')
    expect(shannonsToCkb('0x1dcd6500')).toBe(5)
    expect(() => ckbToShannonsHex(-1)).toThrow()
  })

  it('selects currency by environment', () => {
    expect(currencyForEnvironment('local-forge')).toBe('Fibd')
    expect(currencyForEnvironment('pudge-testnet')).toBe('Fibt')
  })

  it('settles fast via adaptive backoff (<150ms vs legacy 1000ms)', async () => {
    let probes = 0
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      probes += 1
      return {
        ok: true,
        json: async () => ({
          result: {
            payment_hash: '0x01',
            status: probes >= 2 ? 'Success' : 'Inflight',
            created_at: '0x1',
            last_updated_at: '0x1',
            failed_error: null,
            fee: '0x0',
          },
        }),
      }
    }) as unknown as typeof fetch

    const client = new FnnClient('http://node/rpc')
    const started = Date.now()
    const payment = await client.waitForPayment('0x01', { initialDelayMs: 20, jitterRatio: 0 })
    const elapsed = Date.now() - started

    expect(payment.status).toBe('Success')
    expect(probes).toBe(2)
    expect(elapsed).toBeLessThan(150)
  })

  it('coalesces concurrent waiters on the same payment hash into one poll sequence', async () => {
    let probes = 0
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      probes += 1
      return {
        ok: true,
        json: async () => ({
          result: {
            payment_hash: '0xsame',
            status: probes >= 2 ? 'Success' : 'Inflight',
            created_at: '0x1',
            last_updated_at: '0x1',
            failed_error: null,
            fee: '0x0',
          },
        }),
      }
    }) as unknown as typeof fetch

    const client = new FnnClient('http://node/rpc')
    const results = await Promise.all([
      client.waitForPayment('0xsame', { initialDelayMs: 20, jitterRatio: 0 }),
      client.waitForPayment('0xsame', { initialDelayMs: 20, jitterRatio: 0 }),
      client.waitForPayment('0xsame', { initialDelayMs: 20, jitterRatio: 0 }),
      client.waitForPayment('0xsame', { initialDelayMs: 20, jitterRatio: 0 }),
      client.waitForPayment('0xsame', { initialDelayMs: 20, jitterRatio: 0 }),
    ])

    expect(results.every((r) => r.status === 'Success')).toBe(true)
    expect(probes).toBe(2)
    expect(client.getWaitTelemetry().activeWaiters).toBe(0)
  })

  it('scales backoff delay dynamically under concurrent traffic pressure', async () => {
    const counts = new Map<string, number>()
    globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { params?: Array<{ payment_hash: string }> }
      const hash = body.params?.[0]?.payment_hash ?? 'unknown'
      const n = (counts.get(hash) ?? 0) + 1
      counts.set(hash, n)
      return {
        ok: true,
        json: async () => ({
          result: {
            payment_hash: hash,
            status: n >= 2 ? 'Success' : 'Inflight',
            created_at: '0x1',
            last_updated_at: '0x1',
            failed_error: null,
            fee: '0x0',
          },
        }),
      }
    }) as unknown as typeof fetch

    const client = new FnnClient('http://node/rpc')
    const started = Date.now()
    // 6 concurrent distinct waiters -> loadScale = 2.0 (40ms -> 80ms instead of 40ms)
    const hashes = ['0xa1', '0xa2', '0xa3', '0xa4', '0xa5', '0xa6']
    const results = await Promise.all(
      hashes.map((h) => client.waitForPayment(h, { initialDelayMs: 40, jitterRatio: 0 })),
    )
    const elapsed = Date.now() - started

    expect(results.every((r) => r.status === 'Success')).toBe(true)
    expect(elapsed).toBeGreaterThanOrEqual(70)
  })

  it('wakes immediately on notifyInterrupt IRQ before long backoff timer fires', async () => {
    let probes = 0
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      probes += 1
      return {
        ok: true,
        json: async () => ({
          result: {
            payment_hash: '0xirq',
            status: probes >= 2 ? 'Success' : 'Inflight',
            created_at: '0x1',
            last_updated_at: '0x1',
            failed_error: null,
            fee: '0x0',
          },
        }),
      }
    }) as unknown as typeof fetch

    const client = new FnnClient('http://node/rpc')
    setTimeout(() => client.notifyInterrupt('0xirq'), 25)
    const started = Date.now()
    const payment = await client.waitForPayment('0xirq', { initialDelayMs: 2_000, jitterRatio: 0 })
    const elapsed = Date.now() - started

    expect(payment.status).toBe('Success')
    expect(probes).toBe(2)
    expect(elapsed).toBeLessThan(300)
  })
})
