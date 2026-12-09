import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { randomBytes, randomUUID } from 'node:crypto'
import { FnnClient, ckbHash256, currencyForEnvironment, type FnnPayment } from '@zerobreak/fiber-rpc'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

export type Session = { id: string; maxBudget: number; spent: number; expiresAt: number; revoked: boolean }
export type Hold = { id: string; paymentHash: string; preimage: string; amount: number; vendor: 'vendor1' | 'vendor2'; sessionId?: string; status: 'pending' | 'settled' | 'cancelled' }
type PaymentRecord = { at: string; vendor: string; amount: number; latencyMs: number; kind?: 'payment' | 'hold-settle' | 'hold-cancel' | 'refund'; payment: FnnPayment }

export const sessions = new Map<string, Session>()
export const holds = new Map<string, Hold>()
export const payments: PaymentRecord[] = []
let faultInjected = false

export const clientConfig = {
  hub: process.env.FNN_HUB_RPC ?? 'http://127.0.0.1:8300',
  vendor1: process.env.FNN_VENDOR1_RPC ?? 'http://127.0.0.1:8301',
  vendor2: process.env.FNN_VENDOR2_RPC ?? 'http://127.0.0.1:8302',
}
export const clients = { hub: new FnnClient(clientConfig.hub), vendor1: new FnnClient(clientConfig.vendor1), vendor2: new FnnClient(clientConfig.vendor2) }
const getVendor = (name: 'vendor1' | 'vendor2') => clients[name]
const root = path.resolve(new URL('../../..', import.meta.url).pathname)
async function readEvidence(name: string): Promise<Record<string, unknown> | null> { try { return JSON.parse(await readFile(path.join(root, 'docs/evidence', name), 'utf8')) } catch { return null } }

export function createSession(maxBudget: number, ttlMs = 6 * 60 * 60 * 1000): Session {
  if (!Number.isFinite(maxBudget) || maxBudget <= 0) throw new Error('maxBudget must be positive')
  const session = { id: randomUUID(), maxBudget, spent: 0, expiresAt: Date.now() + ttlMs, revoked: false }
  sessions.set(session.id, session); return session
}
export function authorizeSpend(id: string, amount: number): Session {
  const s = sessions.get(id)
  if (!s || s.revoked || s.expiresAt < Date.now()) throw new Error('session unavailable or expired')
  if (!Number.isFinite(amount) || amount <= 0 || s.spent + amount > s.maxBudget) throw new Error('spend exceeds session budget')
  s.spent += amount; return s
}
export function revokeSession(id: string): void { const s = sessions.get(id); if (s) s.revoked = true }
export function remainingBalance(id: string): number { const s = sessions.get(id); return s ? Math.max(0, s.maxBudget - s.spent) : 0 }
function preimage(): string { return `0x${randomBytes(32).toString('hex')}` }
function ensureVendor(v: unknown): 'vendor1' | 'vendor2' { return v === 'vendor2' ? 'vendor2' : 'vendor1' }
function ensureSession(data: { sessionId?: string }, amount: number): Session { if (!data.sessionId) throw new Error('sessionId required'); return authorizeSpend(data.sessionId, amount) }

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: false })
  app.get('/health', async () => ({ service: 'zerobreak-hub-api', status: 'ok', environment: process.env.ENV ?? 'local-forge', currency: currencyForEnvironment() }))
  app.get('/api/topology', async () => {
    const ticket = await readEvidence('pudge-ticket.json')
    const topology = await readEvidence('pudge-testnet-topology.json')
    return {
      environment: process.env.ENV ?? 'local-forge',
      currency: currencyForEnvironment(),
      topology,
      ticket,
      boundaries: {
        live: [
          '3 independent FNN v0.9.0-rc7 nodes (Venue Hub, Vendor 1, Vendor 2) on Official CKB Public Pudge Testnet',
          'Real off-chain Fiber HTLC payments (Fibt) with live channel balance deltas',
          'Native Fiber Hold Invoices (Open → Received → settle_invoice / cancel_invoice with automatic budget restore)',
          'Real on-chain CKB Pudge Testnet Event Pass cell (ZB-MX9VAW1X) & channel funding txs verifiable on pudge.explorer.nervos.org',
          'Real off-chain Vendor → Hub reverse rebalancing on Demo Reset',
        ],
        observed: [
          'Temporary event-duration Hub session custody (explicitly disclosed; improves on closed-loop RFID wristbands)',
          'Standard CKB Event Pass cell for MVP (custom resale-cap type script is Week-2 stretch; no "scalper-proof" claim)',
        ],
        simulated: [
          '1-Click Judge Demo Pass (pre-funded venue session so judges test in 30s without installing a wallet or Docker)',
          'UI "Inject Route Failure" toggle uses a deterministic 503 API gate (protocol-level peer-partition verified in Gate 1 fixtures)',
          'Address-only refund logs external ckt1... payout boundary unless a live Fibt Fiber invoice is supplied',
        ],
      },
    }
  })
  app.get('/api/holds', async () => ({ holds: Array.from(holds.values()) }))
  app.post<{ Body: { maxBudget?: number; ttlMs?: number } }>('/api/sessions', async (req, reply) => reply.code(201).send(createSession(Number(req.body.maxBudget ?? 40), Number(req.body.ttlMs ?? 6 * 60 * 60 * 1000))))
  app.post<{ Params: { id: string } }>('/api/sessions/:id/revoke', async (req) => { revokeSession(req.params.id); return { ok: true } })

  app.post<{ Body: { sessionId?: string; amount?: number; vendor?: string; invoice?: string } }>('/api/pay', async (req, reply) => {
    if (faultInjected) return reply.code(503).send({ error: 'deliberate route failure: Vendor 2 is isolated', faultInjected: true })
    const amount = Number(req.body.amount ?? 5); const session = ensureSession(req.body, amount); const target = ensureVendor(req.body.vendor)
    if (!req.body.invoice) throw new Error('invoice required (use a real Fiber invoice from the vendor POS)')
    const startedAt = Date.now()
    try {
      const started = await clients.hub.sendPayment(req.body.invoice)
      const payment = started.payment_hash ? await clients.hub.waitForPayment(started.payment_hash) : started
      const latencyMs = Date.now() - startedAt
      const record: PaymentRecord = { at: new Date().toISOString(), vendor: target, amount, latencyMs, kind: 'payment', payment }; payments.push(record)
      return { session, vendor: target, payment, latencyMs }
    } catch (error) {
      session.spent -= amount
      const message = error instanceof Error ? error.message : String(error)
      if (/already|paid|duplicate|invoice/i.test(message)) return reply.code(409).send({ error: message, code: 'INVOICE_NOT_PAYABLE', session })
      throw error
    }
  })

  app.post<{ Params: { vendor: string }; Body: { amount?: number; description?: string } }>('/api/vendors/:vendor/invoice', async (req) => {
    const vendor = ensureVendor(req.params.vendor)
    return getVendor(vendor).newInvoice({ amountCkb: Number(req.body.amount ?? 5), description: req.body.description ?? 'ZeroBreak stall charge' })
  })
  app.post<{ Body: { amount?: number; vendor?: string; description?: string; sessionId?: string } }>('/api/holds', async (req, reply) => {
    const amount = Number(req.body.amount ?? 5); const vendor = ensureVendor(req.body.vendor)
    if (req.body.sessionId) authorizeSpend(req.body.sessionId, amount)
    const secret = preimage(); const paymentHash = ckbHash256(secret)
    try {
      const invoice = await getVendor(vendor).newInvoice({ amountCkb: amount, paymentHash, description: req.body.description ?? 'ZeroBreak refundable pickup/deposit' })
      const hold: Hold = { id: randomUUID(), paymentHash, preimage: secret, amount, vendor, sessionId: req.body.sessionId, status: 'pending' }; holds.set(hold.id, hold)
      return reply.code(201).send({ hold, invoice, session: req.body.sessionId ? sessions.get(req.body.sessionId) : undefined })
    } catch (error) {
      if (req.body.sessionId) sessions.get(req.body.sessionId)!.spent -= amount
      throw error
    }
  })
  app.post<{ Params: { id: string } }>('/api/holds/:id/lock', async (req, reply) => {
    const hold = holds.get(req.params.id); if (!hold) throw new Error('hold not found'); if (hold.status !== 'pending') throw new Error(`hold is ${hold.status}`)
    const releaseReservation = () => {
      hold.status = 'cancelled'
      if (hold.sessionId) { const session = sessions.get(hold.sessionId); if (session) session.spent = Math.max(0, session.spent - hold.amount) }
      return hold.sessionId ? sessions.get(hold.sessionId) : undefined
    }
    if (faultInjected) {
      const session = releaseReservation()
      return reply.code(503).send({ error: 'deliberate route failure: Vendor 2 is isolated', faultInjected: true, hold, session })
    }
    const startedAt = Date.now()
    try {
      const invoice = await getVendor(hold.vendor).getInvoice(hold.paymentHash)
      if (invoice.status !== 'Open') throw new Error(`hold invoice is ${invoice.status}`)
      const started = await clients.hub.sendPayment(invoice.invoice_address)
      const locked = await getVendor(hold.vendor).waitForInvoiceLock(hold.paymentHash)
      return { hold, payment: started, invoice: locked, latencyMs: Date.now() - startedAt }
    } catch (error) {
      releaseReservation()
      throw error
    }
  })
  app.post<{ Params: { id: string } }>('/api/holds/:id/settle', async (req) => {
    const hold = holds.get(req.params.id); if (!hold) throw new Error('hold not found'); if (hold.status !== 'pending') throw new Error(`hold is ${hold.status}`)
    const startedAt = Date.now()
    const result = await getVendor(hold.vendor).settleInvoice(hold.paymentHash, hold.preimage)
    hold.status = 'settled'
    const latencyMs = Date.now() - startedAt
    const now = new Date().toISOString()
    payments.push({ at: now, vendor: hold.vendor, amount: hold.amount, latencyMs, kind: 'hold-settle', payment: { payment_hash: hold.paymentHash, status: 'Settled', created_at: now, last_updated_at: now, failed_error: null, fee: '0x0' } })
    return { hold, session: hold.sessionId ? sessions.get(hold.sessionId) : undefined, result, latencyMs }
  })
  app.post<{ Params: { id: string } }>('/api/holds/:id/cancel', async (req) => {
    const hold = holds.get(req.params.id); if (!hold) throw new Error('hold not found'); if (hold.status !== 'pending') throw new Error(`hold is ${hold.status}`)
    const startedAt = Date.now()
    const result = await getVendor(hold.vendor).cancelInvoice(hold.paymentHash)
    hold.status = 'cancelled'
    if (hold.sessionId) { const session = sessions.get(hold.sessionId); if (session) session.spent = Math.max(0, session.spent - hold.amount) }
    const latencyMs = Date.now() - startedAt
    const now = new Date().toISOString()
    payments.push({ at: now, vendor: hold.vendor, amount: hold.amount, latencyMs, kind: 'hold-cancel', payment: { payment_hash: hold.paymentHash, status: 'Cancelled', created_at: now, last_updated_at: now, failed_error: null, fee: '0x0' } })
    return { hold, session: hold.sessionId ? sessions.get(hold.sessionId) : undefined, result, latencyMs }
  })
  app.post<{ Body: { sessionId?: string; destination?: string; invoice?: string } }>('/api/refund', async (req, reply) => {
    if (!req.body.sessionId) throw new Error('sessionId required')
    const amount = remainingBalance(req.body.sessionId)
    if (!req.body.invoice) return { ok: true, amount, destination: req.body.destination ?? 'invoice-required', note: 'Provide a Fiber invoice to receive the refundable session balance.' }
    if (amount <= 0) return reply.code(409).send({ error: 'no refundable balance remains', amount })
    const shannons = BigInt(Math.floor(amount * 100_000_000))
    const invoice = await clients.hub.parseInvoice(req.body.invoice)
    if (BigInt(invoice.invoice.amount) > shannons) return reply.code(409).send({ error: 'invoice exceeds refundable balance', amount })
    const started = await clients.hub.sendPayment(req.body.invoice)
    const payment = started.payment_hash ? await clients.hub.waitForPayment(started.payment_hash) : started
    if (payment.status !== 'Success') return reply.code(502).send({ error: 'refund payment did not settle', payment })
    const session = sessions.get(req.body.sessionId)!
    session.spent = session.maxBudget
    return { ok: true, amount, paid: true, payment, destination: req.body.destination ?? 'fiber-invoice' }
  })

  app.post<{ Body: { enabled?: boolean } }>('/api/demo/fault', async (req) => { faultInjected = req.body?.enabled ?? true; return { faultInjected, note: 'API-side deterministic failure gate; use fiber-forge fault for protocol-level isolation.' } })
  app.post('/api/demo/reset', async () => {
    faultInjected = false
    const rebalances: Array<{ vendor: string; amountShannons: string; status: string; error?: string }> = []
    for (const name of ['vendor1', 'vendor2'] as const) {
      try {
        const { channels } = await getVendor(name).listChannels()
        const ready = channels.find((c) => c.state?.state_name === 'ChannelReady')
        if (!ready) { rebalances.push({ vendor: name, amountShannons: '0', status: 'skipped-no-ready-channel' }); continue }
        const available = BigInt(ready.local_balance) - 100_000_000n
        if (available <= 0n) { rebalances.push({ vendor: name, amountShannons: '0', status: 'skipped-no-reverse-liquidity' }); continue }
        const amountShannons = available > 10_000_000_000n ? 10_000_000_000n : available
        const hubInvoice = await clients.hub.newInvoice({ amountCkb: Number(amountShannons) / 100_000_000, description: `ZeroBreak reset ${name} ${randomUUID()}` })
        const started = await getVendor(name).sendPayment(hubInvoice.invoice_address)
        const final = started.payment_hash ? await getVendor(name).waitForPayment(started.payment_hash, { timeoutMs: 15_000, pollMs: 500 }) : started
        rebalances.push({ vendor: name, amountShannons: `0x${amountShannons.toString(16)}`, status: final.status })
      } catch (error) {
        rebalances.push({ vendor: name, amountShannons: '0', status: 'failed', error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { ok: true, faultInjected, rebalances, note: 'Best-effort off-chain vendor-to-hub reverse payments using measured available local balance.' }
  })
  app.get('/api/nodes/live', async () => {
    const nodes = await Promise.all(Object.entries(clients).map(async ([name, client]) => ({ name, node: await client.nodeInfo(), channels: await client.listChannels() })))
    return { nodes, payments: payments.slice(-20), faultInjected }
  })
  return app
}

export async function startServer(port = Number(process.env.HUB_API_PORT ?? 8787)): Promise<FastifyInstance> { const app = buildApp(); await app.listen({ port, host: '0.0.0.0' }); return app }
if (process.env.START_SERVER === '1') void startServer()
