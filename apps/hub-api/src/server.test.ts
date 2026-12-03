import { describe, expect, it } from 'vitest'
import { authorizeSpend, createSession, remainingBalance, revokeSession, sessions } from './server.js'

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
})
