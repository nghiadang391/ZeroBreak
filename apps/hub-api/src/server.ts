import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
export type Session = { id:string; maxBudget:number; spent:number; expiresAt:number; revoked:boolean }
const sessions = new Map<string,Session>()
export function createSession(maxBudget:number, ttlMs=21600000): Session { if (!Number.isFinite(maxBudget)||maxBudget<=0) throw new Error('invalid budget'); const session={id:randomUUID(),maxBudget,spent:0,expiresAt:Date.now()+ttlMs,revoked:false}; sessions.set(session.id,session); return session }
export function authorizeSpend(id:string, amount:number): Session { const s=sessions.get(id); if(!s||s.revoked||s.expiresAt<Date.now()) throw new Error('session unavailable'); if(amount<=0||s.spent+amount>s.maxBudget) throw new Error('spend exceeds session budget'); s.spent+=amount; return s }
export function revokeSession(id:string){ const s=sessions.get(id); if(s) s.revoked=true }
export function remainingBalance(id:string){ const s=sessions.get(id); return s ? Math.max(0,s.maxBudget-s.spent) : 0 }
if (process.env.START_SERVER === '1') createServer((req,res)=>{res.setHeader('content-type','application/json'); res.end(JSON.stringify({service:'zerobreak-hub-api',status:'ok'}))}).listen(Number(process.env.HUB_API_PORT??8787))
