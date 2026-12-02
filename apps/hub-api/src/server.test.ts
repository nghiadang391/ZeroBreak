import { describe, expect, it } from 'vitest'; import { authorizeSpend, createSession, remainingBalance } from './server.js'
describe('session policy',()=>{it('caps spend',()=>{const s=createSession(40); authorizeSpend(s.id,10); expect(remainingBalance(s.id)).toBe(30); expect(()=>authorizeSpend(s.id,31)).toThrow()})})
