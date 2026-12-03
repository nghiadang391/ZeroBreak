import { describe, expect, it, vi } from 'vitest'
import { FnnClient, ckbHash256, ckbToHex } from './client.js'

describe('FnnClient', () => {
  it('uses verified FNN RPC array params and hex formats', async () => {
    const calls: unknown[] = []
    const original = globalThis.fetch
    globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => { calls.push(JSON.parse(String(init?.body))); return { ok: true, json: async () => ({ result: { pubkey: 'hub' } }) } }) as unknown as typeof fetch
    const client = new FnnClient('http://node/rpc')
    await client.nodeInfo()
    expect(calls[0]).toMatchObject({ method: 'node_info' })
    const invoice = await client.newInvoice({ amountCkb: 10, paymentHash: ckbHash256(`0x${'01'.repeat(32)}`) })
    expect(invoice).toBeTruthy()
    const request = calls[1] as { params: Array<{ amount: string; currency: string; payment_hash: string }> }
    expect(request.params[0]).toMatchObject({ amount: '0xa', currency: 'Fibd' })
    expect(request.params[0].payment_hash).toMatch(/^0x[0-9a-f]{64}$/)
    globalThis.fetch = original
  })
  it('converts integer CKB amounts to hex', () => { expect(ckbToHex(10)).toBe('0xa'); expect(() => ckbToHex(-1)).toThrow() })
})
