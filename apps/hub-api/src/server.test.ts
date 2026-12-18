import { describe, expect, it, vi } from 'vitest'
import { authorizeSpend, buildApp, clients, createSession, holds, remainingBalance, revokeSession, sessions } from './server.js'

describe('scoped venue session policy & error mapping', () => {
  it('caps spend and returns remaining balance', () => {
    const s = createSession(40)
    authorizeSpend(s.id, 10)
    expect(remainingBalance(s.id)).toBe(30)
    expect(() => authorizeSpend(s.id, 31)).toThrow()
  })

  it('rejects spend on revoked sessions', () => {
    const s = createSession(40)
    revokeSession(s.id)
    expect(() => authorizeSpend(s.id, 1)).toThrow()
  })

  it('rejects invalid budgets', () => {
    expect(() => createSession(0)).toThrow()
    expect(() => createSession(Number.NaN)).toThrow()
  })

  it('sessions registry is populated', () => {
    expect(sessions.size).toBeGreaterThan(0)
  })

  it('maps validation & missing resources to 400/404/409 and accepts empty POST bodies', async () => {
    const app = buildApp()

    const emptySess = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { 'content-type': 'application/json' },
      payload: '',
    })
    expect(emptySess.statusCode).toBe(201)

    const badJson = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { 'content-type': 'application/json' },
      payload: '{bad',
    })
    expect(badJson.statusCode).toBe(400)

    const zeroBudget = await app.inject({ method: 'POST', url: '/api/sessions', payload: { maxBudget: 0 } })
    expect(zeroBudget.statusCode).toBe(400)

    const badVendor = await app.inject({ method: 'POST', url: '/api/vendors/nope/invoice', payload: { amount: 1 } })
    expect(badVendor.statusCode).toBe(400)

    const missingRevoke = await app.inject({ method: 'POST', url: '/api/sessions/nonexistent/revoke', payload: {} })
    expect(missingRevoke.statusCode).toBe(404)

    const missingHold = await app.inject({ method: 'POST', url: '/api/holds/nope/cancel', payload: {} })
    expect(missingHold.statusCode).toBe(404)

    const badSessionPay = await app.inject({
      method: 'POST',
      url: '/api/pay',
      payload: { sessionId: 'bad-id', amount: 5, vendor: 'vendor1', invoice: 'fibt1...' },
    })
    expect(badSessionPay.statusCode).toBe(404)

    await app.close()
  })

  it('isolates faults per session without impacting concurrent judges', async () => {
    const app = buildApp()
    const sA = createSession(40)
    const sB = createSession(40)

    await app.inject({ method: 'POST', url: '/api/demo/fault', payload: { enabled: true, sessionId: sA.id } })

    const payA = await app.inject({
      method: 'POST',
      url: '/api/pay',
      payload: { sessionId: sA.id, amount: 5, vendor: 'vendor2', invoice: 'dummy' },
    })
    expect(payA.statusCode).toBe(503)
    expect(remainingBalance(sA.id)).toBe(40)

    // Session B is NOT faulted (missing invoice produces 400, not 503)
    const payB = await app.inject({
      method: 'POST',
      url: '/api/pay',
      payload: { sessionId: sB.id, amount: 5, vendor: 'vendor2' },
    })
    expect(payB.statusCode).toBe(400)

    await app.inject({ method: 'POST', url: '/api/demo/fault', payload: { enabled: false, sessionId: sA.id } })
    await app.close()
  })

  it('returns 200 degraded telemetry on /api/nodes/live and /api/topology when a node is offline', async () => {
    const spyHub = vi.spyOn(clients.hub, 'nodeInfo').mockRejectedValue(new TypeError('fetch failed'))
    const spyV1 = vi.spyOn(clients.vendor1, 'nodeInfo').mockResolvedValue({
      version: '0.9.0-rc7',
      commit_hash: 'test',
      pubkey: '0x01',
      chain_hash: '0x00',
      channel_count: '0x1',
      peers_count: '0x1',
    })
    const spyV1Ch = vi.spyOn(clients.vendor1, 'listChannels').mockResolvedValue({ channels: [] })
    const spyV2 = vi.spyOn(clients.vendor2, 'nodeInfo').mockRejectedValue(new TypeError('fetch failed'))

    const app = buildApp()
    const liveRes = await app.inject({ method: 'GET', url: '/api/nodes/live' })
    expect(liveRes.statusCode).toBe(200)
    const live = liveRes.json()
    expect(live.status).toBe('degraded')
    expect(live.liveCount).toBe(1)
    expect(live.nodes.find((n: { name: string }) => n.name === 'hub').status).toBe('error')

    const topoRes = await app.inject({ method: 'GET', url: '/api/topology' })
    expect(topoRes.statusCode).toBe(200)
    const topo = topoRes.json()
    expect(topo.runtimeHealth.status).toBe('degraded')
    expect(topo.boundaries.observed.some((x: string) => x.includes('Degraded node telemetry'))).toBe(true)

    const holdsRes = await app.inject({ method: 'GET', url: '/api/holds' })
    expect(holdsRes.statusCode).toBe(200)
    expect(Array.isArray(holdsRes.json().holds)).toBe(true)
    expect(holds).toBeDefined()

    spyHub.mockRestore()
    spyV1.mockRestore()
    spyV1Ch.mockRestore()
    spyV2.mockRestore()
    await app.close()
  })

  it('rejects unknown sessionId on fault/reset, enforces invoice cap, and accounts exact/partial refunds', async () => {
    const app = buildApp()

    const badFault = await app.inject({ method: 'POST', url: '/api/demo/fault', payload: { enabled: true, sessionId: 'no-such-session' } })
    expect(badFault.statusCode).toBe(404)
    expect(badFault.json().code).toBe('SESSION_NOT_FOUND')

    const badReset = await app.inject({ method: 'POST', url: '/api/demo/reset', payload: { sessionId: 'no-such-session' } })
    expect(badReset.statusCode).toBe(404)
    expect(badReset.json().code).toBe('SESSION_NOT_FOUND')

    const hugeInv = await app.inject({ method: 'POST', url: '/api/vendors/vendor1/invoice', payload: { amount: 100 } })
    expect(hugeInv.statusCode).toBe(400)
    expect(hugeInv.json().code).toBe('INVOICE_AMOUNT_LIMIT')

    const s = createSession(40)
    authorizeSpend(s.id, 15) // 25 CKB remaining

    const preflight = await app.inject({ method: 'POST', url: '/api/refund', payload: { sessionId: s.id, destination: 'ckt1ignored' } })
    expect(preflight.statusCode).toBe(200)
    expect(preflight.json().paid).toBe(false)
    expect(preflight.json().destination).toBe('preflight-only')
    expect(preflight.json().amount).toBe(25)

    // Mock a 1 CKB invoice payout: must deduct only 1 CKB, leaving 24 CKB refundable
    const spyParse = vi.spyOn(clients.hub, 'parseInvoice').mockResolvedValue({
      invoice: { currency: 'Fibt', amount: '0x5f5e100', data: { timestamp: '0x0', payment_hash: '0x01', attrs: [] } },
    })
    const spySend = vi.spyOn(clients.hub, 'sendPayment').mockResolvedValue({
      payment_hash: '0xabc',
      status: 'Created',
      created_at: '0x0',
      last_updated_at: '0x0',
      failed_error: null,
      fee: '0x0',
    })
    const spyWait = vi.spyOn(clients.hub, 'waitForPayment').mockResolvedValue({
      payment_hash: '0xabc',
      status: 'Success',
      created_at: '0x0',
      last_updated_at: '0x0',
      failed_error: null,
      fee: '0x0',
    })

    const paidRes = await app.inject({ method: 'POST', url: '/api/refund', payload: { sessionId: s.id, invoice: 'fibt1valid' } })
    expect(paidRes.statusCode).toBe(200)
    const paidBody = paidRes.json()
    expect(paidBody.paid).toBe(true)
    expect(paidBody.paidAmount).toBe(1)
    expect(paidBody.amount).toBe(1)
    expect(paidBody.remainingAfter).toBe(24)
    expect(remainingBalance(s.id)).toBe(24)

    spyParse.mockRestore()
    spySend.mockRestore()
    spyWait.mockRestore()
    await app.close()
  })

  it('enforces <=40 integer budgets, strips hold preimages, sanitizes topology, and sets security headers', async () => {
    const app = buildApp()

    for (const bad of [41, 1.5, '40']) {
      const res = await app.inject({ method: 'POST', url: '/api/sessions', payload: { maxBudget: bad } })
      expect(res.statusCode).toBe(400)
      expect(res.json().code).toBe('INVALID_BUDGET')
    }

    const strAmt = await app.inject({ method: 'POST', url: '/api/vendors/vendor1/invoice', payload: { amount: '5' } })
    expect(strAmt.statusCode).toBe(400)
    expect(strAmt.json().code).toBe('INVALID_AMOUNT')

    const sessRes = await app.inject({ method: 'POST', url: '/api/sessions', payload: { maxBudget: 40 } })
    expect(sessRes.statusCode).toBe(201)
    const sessionId = sessRes.json().id as string

    const spyNewInv = vi.spyOn(clients.vendor1, 'newInvoice').mockResolvedValue({
      invoice_address: 'fibt1mock',
      invoice: { currency: 'Fibt', amount: '0x1dcd6500', data: { timestamp: '0x0', payment_hash: '0x01', attrs: [] } },
    })
    const holdRes = await app.inject({
      method: 'POST',
      url: '/api/holds',
      payload: { sessionId, vendor: 'vendor1', amount: 5 },
    })
    expect(holdRes.statusCode).toBe(201)
    const createdHold = holdRes.json().hold
    expect(createdHold.preimage).toBeUndefined()
    expect(createdHold.sessionId).toBeUndefined()
    spyNewInv.mockRestore()

    const noFilterHolds = await app.inject({ method: 'GET', url: '/api/holds' })
    expect(noFilterHolds.statusCode).toBe(200)
    expect(noFilterHolds.json().holds).toEqual([])

    const scopedHolds = await app.inject({ method: 'GET', url: `/api/holds?sessionId=${sessionId}` })
    expect(scopedHolds.statusCode).toBe(200)
    expect(scopedHolds.json().holds).toHaveLength(1)
    expect(scopedHolds.json().holds[0].preimage).toBeUndefined()
    expect(scopedHolds.json().holds[0].sessionId).toBeUndefined()

    const spyHub = vi.spyOn(clients.hub, 'nodeInfo').mockRejectedValue(new TypeError('fetch failed'))
    const spyV1 = vi.spyOn(clients.vendor1, 'nodeInfo').mockRejectedValue(new TypeError('fetch failed'))
    const spyV2 = vi.spyOn(clients.vendor2, 'nodeInfo').mockRejectedValue(new TypeError('fetch failed'))

    const topoRes = await app.inject({ method: 'GET', url: '/api/topology' })
    expect(topoRes.statusCode).toBe(200)
    const rawTopo = topoRes.body
    expect(rawTopo).not.toContain('127.0.0.1')
    expect(rawTopo).not.toContain('p2p_port')
    expect(rawTopo).not.toContain('.testnet-data')
    expect(topoRes.json().topology?.channels?.[0]?.explorer_url).toContain('pudge.explorer.nervos.org')

    expect(topoRes.headers['x-content-type-options']).toBe('nosniff')
    expect(topoRes.headers['x-frame-options']).toBe('DENY')
    expect(topoRes.headers['referrer-policy']).toBe('strict-origin-when-cross-origin')

    spyHub.mockRestore()
    spyV1.mockRestore()
    spyV2.mockRestore()
    await app.close()
  })
})
