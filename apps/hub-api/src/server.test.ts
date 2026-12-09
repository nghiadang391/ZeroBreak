import { describe, expect, it } from 'vitest'
import { authorizeSpend, buildApp, createSession, remainingBalance, revokeSession, sessions } from './server.js'

describe('scoped venue session policy', () => {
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
  it('exposes topology, holds list, and deterministic fault gate', async () => {
    const app = buildApp()
    const topoRes = await app.inject({ method: 'GET', url: '/api/topology' })
    expect(topoRes.statusCode).toBe(200)
    const topo = topoRes.json()
    expect(Array.isArray(topo.boundaries?.live)).toBe(true)

    const holdsRes = await app.inject({ method: 'GET', url: '/api/holds' })
    expect(holdsRes.statusCode).toBe(200)
    expect(Array.isArray(holdsRes.json().holds)).toBe(true)

    await app.inject({ method: 'POST', url: '/api/demo/fault', payload: { enabled: true } })
    const s = createSession(40)
    const payRes = await app.inject({ method: 'POST', url: '/api/pay', payload: { sessionId: s.id, amount: 5, vendor: 'vendor2', invoice: 'dummy' } })
    expect(payRes.statusCode).toBe(503)
    expect(remainingBalance(s.id)).toBe(40)
    await app.inject({ method: 'POST', url: '/api/demo/fault', payload: { enabled: false } })
    await app.close()
  })
})
