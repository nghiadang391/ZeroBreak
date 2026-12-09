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
})
