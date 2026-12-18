import Fastify, { type FastifyInstance } from 'fastify'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  FnnClient,
  FnnRpcError,
  ckbHash256,
  currencyForEnvironment,
  type FnnChannel,
  type FnnNodeInfo,
  type FnnPayment,
} from '@zerobreak/fiber-rpc'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

export const MAX_DEMO_BUDGET_CKB = 40

export type Session = { id: string; maxBudget: number; spent: number; expiresAt: number; revoked: boolean }
export type Hold = {
  id: string
  paymentHash: string
  preimage: string
  amount: number
  vendor: 'vendor1' | 'vendor2'
  sessionId?: string
  status: 'pending' | 'settled' | 'cancelled'
}
export type PublicHold = {
  id: string
  paymentHash: string
  amount: number
  vendor: 'vendor1' | 'vendor2'
  status: Hold['status']
}

export function toPublicHold(hold: Hold): PublicHold {
  return {
    id: hold.id,
    paymentHash: hold.paymentHash,
    amount: hold.amount,
    vendor: hold.vendor,
    status: hold.status,
  }
}
type PaymentRecord = {
  at: string
  vendor: string
  amount: number
  latencyMs: number
  kind?: 'payment' | 'hold-settle' | 'hold-cancel' | 'refund'
  payment: FnnPayment
}

export class HttpError extends Error {
  readonly statusCode: number
  readonly code: string
  constructor(statusCode: number, message: string, code = 'BAD_REQUEST') {
    super(message)
    this.statusCode = statusCode
    this.code = code
  }
}

export const sessions = new Map<string, Session>()
export const holds = new Map<string, Hold>()
export const payments: PaymentRecord[] = []
export const faultedSessions = new Set<string>()
let faultInjected = false

export const clientConfig = {
  hub: process.env.FNN_HUB_RPC ?? 'http://127.0.0.1:8300',
  vendor1: process.env.FNN_VENDOR1_RPC ?? 'http://127.0.0.1:8301',
  vendor2: process.env.FNN_VENDOR2_RPC ?? 'http://127.0.0.1:8302',
}
const clientOpts = { enablePubSub: process.env.FNN_PUBSUB_ENABLED === '1' }
export const clients = {
  hub: new FnnClient(clientConfig.hub, clientOpts),
  vendor1: new FnnClient(clientConfig.vendor1, clientOpts),
  vendor2: new FnnClient(clientConfig.vendor2, clientOpts),
}
const getVendor = (name: 'vendor1' | 'vendor2') => clients[name]
const root = path.resolve(new URL('../../..', import.meta.url).pathname)

async function readEvidence(name: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(path.join(root, 'docs/evidence', name), 'utf8'))
  } catch {
    return null
  }
}

function sanitizeTopology(raw: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!raw) return null
  const rawNodes = raw.nodes as Record<string, Record<string, unknown>> | undefined
  const nodes = rawNodes
    ? Object.fromEntries(
        Object.entries(rawNodes).map(([k, v]) => [
          k,
          {
            pubkey: v.pubkey,
            address: v.address,
          },
        ]),
      )
    : undefined
  const rawChannels = Array.isArray(raw.channels) ? (raw.channels as Array<Record<string, unknown>>) : undefined
  const channels = rawChannels?.map((c) => ({
    peer: c.peer,
    peer_pubkey: c.peer_pubkey,
    channel_id: c.channel_id,
    state: c.state,
    local_balance_ckb: c.local_balance_ckb,
    remote_balance_ckb: c.remote_balance_ckb,
    funding_tx_hash: c.funding_tx_hash,
    explorer_url: c.explorer_url,
  }))
  return {
    environment: raw.environment,
    status: raw.status,
    fnn_version: raw.fnn_version,
    chain_hash: raw.chain_hash,
    currency: raw.currency,
    updated_at: raw.updated_at,
    nodes,
    channels,
  }
}

export function createSession(maxBudget: number, ttlMs = 6 * 60 * 60 * 1000): Session {
  if (
    typeof maxBudget !== 'number' ||
    !Number.isFinite(maxBudget) ||
    !Number.isInteger(maxBudget) ||
    maxBudget <= 0 ||
    maxBudget > MAX_DEMO_BUDGET_CKB
  ) {
    throw new HttpError(400, `maxBudget must be an integer between 1 and ${MAX_DEMO_BUDGET_CKB} CKB`, 'INVALID_BUDGET')
  }
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new HttpError(400, 'ttlMs must be a positive finite number', 'INVALID_TTL')
  }
  const session = { id: randomUUID(), maxBudget, spent: 0, expiresAt: Date.now() + ttlMs, revoked: false }
  sessions.set(session.id, session)
  return session
}

export function authorizeSpend(id: string, amount: number): Session {
  const s = sessions.get(id)
  if (!s) throw new HttpError(404, 'Demo session not found — authorize a new venue tab', 'SESSION_NOT_FOUND')
  if (s.revoked || s.expiresAt < Date.now()) {
    throw new HttpError(409, 'Your demo session expired or was revoked — start a new venue tab', 'SESSION_INACTIVE')
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new HttpError(400, 'amount must be a positive finite number', 'INVALID_AMOUNT')
  }
  if (s.spent + amount > s.maxBudget) {
    throw new HttpError(409, 'Amount exceeds remaining session budget', 'BUDGET_EXCEEDED')
  }
  s.spent += amount
  return s
}

export function revokeSession(id: string): Session {
  const s = sessions.get(id)
  if (!s) throw new HttpError(404, 'Session not found', 'SESSION_NOT_FOUND')
  s.revoked = true
  return s
}

export function remainingBalance(id: string): number {
  const s = sessions.get(id)
  return s ? Math.max(0, s.maxBudget - s.spent) : 0
}

function preimage(): string {
  return `0x${randomBytes(32).toString('hex')}`
}

function ensureVendor(v: unknown): 'vendor1' | 'vendor2' {
  if (v === 'vendor1' || v === 'vendor2') return v
  throw new HttpError(400, "Unknown vendor — expected 'vendor1' or 'vendor2'", 'INVALID_VENDOR')
}

function ensurePositiveAmount(raw: unknown, fallback = 5): number {
  if (raw === undefined) return fallback
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new HttpError(400, 'amount must be a positive finite number', 'INVALID_AMOUNT')
  }
  return raw
}

function ensureSession(data: { sessionId?: string }, amount: number): Session {
  if (!data.sessionId) throw new HttpError(400, 'sessionId is required', 'MISSING_SESSION_ID')
  return authorizeSpend(data.sessionId, amount)
}

function isFaulted(sessionId?: string): boolean {
  return faultInjected || Boolean(sessionId && faultedSessions.has(sessionId))
}

function isNetworkUnavailable(error: unknown): boolean {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error)
  return /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|TimeoutError|AbortError|timed out/i.test(msg)
}

async function probeNodes(): Promise<{
  liveCount: number
  nodes: Array<{
    name: string
    status: 'ok' | 'error'
    node: FnnNodeInfo | null
    channels: { channels: FnnChannel[] }
    error?: string
  }>
}> {
  const entries = Object.entries(clients)
  const settled = await Promise.allSettled(
    entries.map(async ([name, client]) => {
      const [node, channels] = await Promise.all([client.nodeInfo(3000), client.listChannels(3000)])
      return { name, status: 'ok' as const, node, channels }
    }),
  )

  let liveCount = 0
  const nodes = settled.map((res, idx) => {
    const name = entries[idx][0]
    if (res.status === 'fulfilled') {
      liveCount += 1
      return res.value
    }
    const reason = res.reason instanceof Error ? res.reason.message : String(res.reason)
    return { name, status: 'error' as const, node: null, channels: { channels: [] }, error: reason }
  })

  return { liveCount, nodes }
}

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: false })

  // Allow empty JSON bodies on body-less POST actions while rejecting malformed JSON with 400.
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = typeof body === 'string' ? body.trim() : ''
    if (!raw) return done(null, {})
    try {
      return done(null, JSON.parse(raw))
    } catch {
      return done(new HttpError(400, 'Malformed JSON request body', 'INVALID_JSON'))
    }
  })

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.message, code: err.code })
    }
    if (err instanceof FnnRpcError) {
      const msg = err.message
      if (/already|paid|cancelled/i.test(msg)) {
        return reply.code(409).send({ error: msg, code: 'INVOICE_STATE_CONFLICT' })
      }
      if (/invalid|parse|decode|param/i.test(msg)) {
        return reply.code(400).send({ error: msg, code: 'INVALID_FIBER_PARAM' })
      }
      return reply.code(502).send({ error: msg, code: 'UPSTREAM_RPC_ERROR' })
    }
    if (isNetworkUnavailable(err)) {
      return reply.code(503).send({
        error: 'Live Fiber node temporarily unreachable — verify node health or check static topology proof.',
        code: 'UPSTREAM_NODE_UNAVAILABLE',
      })
    }
    const statusCode = (err as { statusCode?: number } | null | undefined)?.statusCode
    const errMessage = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({ error: errMessage || 'Bad Request', code: 'BAD_REQUEST' })
    }
    return reply.code(500).send({ error: errMessage || 'Internal Server Error', code: 'INTERNAL_ERROR' })
  })

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff')
    reply.header('x-frame-options', 'DENY')
    reply.header('referrer-policy', 'strict-origin-when-cross-origin')
    return payload
  })

  app.addHook('onClose', async () => {
    for (const c of Object.values(clients)) c.close()
  })

  app.get('/health', async () => ({
    service: 'zerobreak-hub-api',
    status: 'ok',
    environment: process.env.ENV ?? 'local-forge',
    currency: currencyForEnvironment(),
    waitStrategy: 'adaptive-traffic-aware-with-irq-hook',
    pubSubOptIn: process.env.FNN_PUBSUB_ENABLED === '1',
  }))

  app.get('/api/topology', async () => {
    const ticket = await readEvidence('pudge-ticket.json')
    const topology = sanitizeTopology(await readEvidence('pudge-testnet-topology.json'))
    const { liveCount } = await probeNodes()
    const allLive = liveCount === 3

    const runtimeClaims = [
      '3 independent FNN v0.9.0-rc7 nodes (Venue Hub, Vendor 1, Vendor 2) on Official CKB Public Pudge Testnet',
      'Real off-chain Fiber HTLC payments (Fibt) with live channel balance deltas',
      'Native Fiber Hold Invoices (Open → Received → settle_invoice / cancel_invoice with automatic budget restore)',
      'Real off-chain Vendor → Hub reverse rebalancing on Demo Reset',
    ]
    const staticOnChainClaim =
      'Real on-chain CKB Pudge Testnet Event Pass cell (ZB-MX9VAW1X) & channel funding txs verifiable on pudge.explorer.nervos.org'

    return {
      environment: process.env.ENV ?? 'local-forge',
      currency: currencyForEnvironment(),
      runtimeHealth: {
        status: allLive ? 'healthy' : 'degraded',
        liveNodes: liveCount,
        totalNodes: 3,
      },
      topology,
      ticket,
      boundaries: {
        live: allLive ? [...runtimeClaims, staticOnChainClaim] : [staticOnChainClaim],
        observed: [
          ...(allLive
            ? []
            : [
                `Degraded node telemetry (${liveCount}/3 FNN nodes reachable right now): runtime Fiber flows require all 3 nodes online.`,
                ...runtimeClaims,
              ]),
          'Temporary event-duration Hub session custody (explicitly disclosed; improves on closed-loop RFID wristbands)',
          'Standard CKB Event Pass cell for MVP (custom resale-cap type script is Week-2 stretch; no "scalper-proof" claim)',
        ],
        simulated: [
          '1-Click Judge Demo Pass (pre-funded venue session so judges test in 30s without installing a wallet or Docker)',
          'UI "Inject Route Failure" toggle uses a deterministic 503 API gate (protocol-level peer-partition verified in Gate 1 fixtures)',
          'Preflight refund checks balance without sending an L1 sweep unless a live Fibt Fiber invoice is supplied',
        ],
      },
    }
  })

  app.get<{ Querystring: { sessionId?: string } }>('/api/holds', async (req) => {
    const sessionId = typeof req.query?.sessionId === 'string' && req.query.sessionId.trim() ? req.query.sessionId.trim() : undefined
    if (!sessionId) return { holds: [] }
    return {
      holds: Array.from(holds.values())
        .filter((h) => h.sessionId === sessionId)
        .map(toPublicHold),
    }
  })

  app.post<{ Body: { maxBudget?: unknown; ttlMs?: unknown } }>('/api/sessions', async (req, reply) => {
    const body = req.body ?? {}
    const maxBudget = body.maxBudget === undefined ? MAX_DEMO_BUDGET_CKB : body.maxBudget
    const ttlMs = body.ttlMs === undefined ? 6 * 60 * 60 * 1000 : body.ttlMs
    return reply.code(201).send(createSession(maxBudget as number, ttlMs as number))
  })

  app.post<{ Params: { id: string } }>('/api/sessions/:id/revoke', async (req) => {
    const session = revokeSession(req.params.id)
    return { ok: true, session }
  })

  app.post<{ Body: { sessionId?: string; amount?: number; vendor?: string; invoice?: string } }>('/api/pay', async (req, reply) => {
    const body = req.body ?? {}
    const target = ensureVendor(body.vendor ?? 'vendor1')
    const amount = ensurePositiveAmount(body.amount, 5)
    if (!body.invoice || typeof body.invoice !== 'string') {
      throw new HttpError(400, 'invoice is required (use a real Fiber invoice from the vendor POS)', 'MISSING_INVOICE')
    }
    if (isFaulted(body.sessionId)) {
      return reply.code(503).send({ error: 'deliberate route failure: Vendor route is temporarily isolated', faultInjected: true })
    }
    const session = ensureSession(body, amount)
    const startedAt = Date.now()
    try {
      const started = await clients.hub.sendPayment(body.invoice)
      const payment = started.payment_hash ? await clients.hub.waitForPayment(started.payment_hash) : started
      const latencyMs = Date.now() - startedAt
      if (payment.status === 'Failed') {
        session.spent = Math.max(0, session.spent - amount)
        return reply.code(502).send({
          error: payment.failed_error ?? 'Fiber payment failed to route',
          code: 'PAYMENT_FAILED',
          session,
          payment,
          latencyMs,
        })
      }
      const record: PaymentRecord = { at: new Date().toISOString(), vendor: target, amount, latencyMs, kind: 'payment', payment }
      payments.push(record)
      return { session, vendor: target, payment, latencyMs }
    } catch (error) {
      session.spent = Math.max(0, session.spent - amount)
      const message = error instanceof Error ? error.message : String(error)
      if (/already|paid|duplicate|Payment session already exists/i.test(message)) {
        return reply.code(409).send({
          error: 'That Fiber invoice was already paid or locked — generate a fresh invoice from Vendor POS.',
          code: 'INVOICE_NOT_PAYABLE',
          session,
        })
      }
      throw error
    }
  })

  app.post<{ Params: { vendor: string }; Body: { amount?: number; description?: string } }>('/api/vendors/:vendor/invoice', async (req) => {
    const body = req.body ?? {}
    const vendor = ensureVendor(req.params.vendor)
    const amount = ensurePositiveAmount(body.amount, 5)
    if (amount > MAX_DEMO_BUDGET_CKB) {
      throw new HttpError(400, `Demo vendor invoice amount cannot exceed ${MAX_DEMO_BUDGET_CKB} CKB`, 'INVOICE_AMOUNT_LIMIT')
    }
    return getVendor(vendor).newInvoice({ amountCkb: amount, description: body.description ?? 'ZeroBreak stall charge' })
  })

  app.post<{ Body: { amount?: number; vendor?: string; description?: string; sessionId?: string } }>('/api/holds', async (req, reply) => {
    const body = req.body ?? {}
    const amount = ensurePositiveAmount(body.amount, 5)
    if (amount > MAX_DEMO_BUDGET_CKB) {
      throw new HttpError(400, `Demo hold amount cannot exceed ${MAX_DEMO_BUDGET_CKB} CKB`, 'INVOICE_AMOUNT_LIMIT')
    }
    const vendor = ensureVendor(body.vendor ?? 'vendor1')
    if (body.sessionId) authorizeSpend(body.sessionId, amount)
    const secret = preimage()
    const paymentHash = ckbHash256(secret)
    try {
      const invoice = await getVendor(vendor).newInvoice({
        amountCkb: amount,
        paymentHash,
        description: body.description ?? 'ZeroBreak refundable pickup/deposit',
      })
      const hold: Hold = { id: randomUUID(), paymentHash, preimage: secret, amount, vendor, sessionId: body.sessionId, status: 'pending' }
      holds.set(hold.id, hold)
      return reply.code(201).send({ hold: toPublicHold(hold), invoice, session: body.sessionId ? sessions.get(body.sessionId) : undefined })
    } catch (error) {
      if (body.sessionId) {
        const s = sessions.get(body.sessionId)
        if (s) s.spent = Math.max(0, s.spent - amount)
      }
      throw error
    }
  })

  app.post<{ Params: { id: string } }>('/api/holds/:id/lock', async (req, reply) => {
    const hold = holds.get(req.params.id)
    if (!hold) throw new HttpError(404, 'That pickup hold was not found', 'HOLD_NOT_FOUND')
    if (hold.status !== 'pending') throw new HttpError(409, `That pickup hold is already ${hold.status}`, 'HOLD_NOT_PENDING')
    const releaseReservation = () => {
      hold.status = 'cancelled'
      if (hold.sessionId) {
        const session = sessions.get(hold.sessionId)
        if (session) session.spent = Math.max(0, session.spent - hold.amount)
      }
      return hold.sessionId ? sessions.get(hold.sessionId) : undefined
    }
    if (isFaulted(hold.sessionId)) {
      const session = releaseReservation()
      return reply.code(503).send({
        error: 'deliberate route failure: Vendor route is temporarily isolated',
        faultInjected: true,
        hold: toPublicHold(hold),
        session,
      })
    }
    const startedAt = Date.now()
    try {
      const invoice = await getVendor(hold.vendor).getInvoice(hold.paymentHash)
      if (invoice.status !== 'Open') throw new HttpError(409, `Hold invoice is ${invoice.status}`, 'INVOICE_NOT_OPEN')
      const started = await clients.hub.sendPayment(invoice.invoice_address)
      const locked = await getVendor(hold.vendor).waitForInvoiceLock(hold.paymentHash)
      return { hold: toPublicHold(hold), payment: started, invoice: locked, latencyMs: Date.now() - startedAt }
    } catch (error) {
      releaseReservation()
      throw error
    }
  })

  app.post<{ Params: { id: string } }>('/api/holds/:id/settle', async (req) => {
    const hold = holds.get(req.params.id)
    if (!hold) throw new HttpError(404, 'That pickup hold was not found', 'HOLD_NOT_FOUND')
    if (hold.status !== 'pending') throw new HttpError(409, `That pickup hold is already ${hold.status}`, 'HOLD_NOT_PENDING')
    const startedAt = Date.now()
    const result = await getVendor(hold.vendor).settleInvoice(hold.paymentHash, hold.preimage)
    hold.status = 'settled'
    const latencyMs = Date.now() - startedAt
    const now = new Date().toISOString()
    payments.push({
      at: now,
      vendor: hold.vendor,
      amount: hold.amount,
      latencyMs,
      kind: 'hold-settle',
      payment: { payment_hash: hold.paymentHash, status: 'Settled', created_at: now, last_updated_at: now, failed_error: null, fee: '0x0' },
    })
    return { hold: toPublicHold(hold), session: hold.sessionId ? sessions.get(hold.sessionId) : undefined, result, latencyMs }
  })

  app.post<{ Params: { id: string } }>('/api/holds/:id/cancel', async (req) => {
    const hold = holds.get(req.params.id)
    if (!hold) throw new HttpError(404, 'That pickup hold was not found', 'HOLD_NOT_FOUND')
    if (hold.status !== 'pending') throw new HttpError(409, `That pickup hold is already ${hold.status}`, 'HOLD_NOT_PENDING')
    const startedAt = Date.now()
    const result = await getVendor(hold.vendor).cancelInvoice(hold.paymentHash)
    hold.status = 'cancelled'
    if (hold.sessionId) {
      const session = sessions.get(hold.sessionId)
      if (session) session.spent = Math.max(0, session.spent - hold.amount)
    }
    const latencyMs = Date.now() - startedAt
    const now = new Date().toISOString()
    payments.push({
      at: now,
      vendor: hold.vendor,
      amount: hold.amount,
      latencyMs,
      kind: 'hold-cancel',
      payment: { payment_hash: hold.paymentHash, status: 'Cancelled', created_at: now, last_updated_at: now, failed_error: null, fee: '0x0' },
    })
    return { hold: toPublicHold(hold), session: hold.sessionId ? sessions.get(hold.sessionId) : undefined, result, latencyMs }
  })

  app.post<{ Body: { sessionId?: string; destination?: string; invoice?: string } }>('/api/refund', async (req, reply) => {
    const body = req.body ?? {}
    if (!body.sessionId) throw new HttpError(400, 'sessionId is required', 'MISSING_SESSION_ID')
    const session = sessions.get(body.sessionId)
    if (!session) throw new HttpError(404, 'Demo session not found — authorize a new venue tab', 'SESSION_NOT_FOUND')
    const amount = remainingBalance(body.sessionId)
    if (!body.invoice) {
      return {
        ok: true,
        paid: false,
        amount,
        remainingAfter: amount,
        destination: 'preflight-only',
        note: 'Preflight balance verified. Paste a Fibt Fiber invoice to execute a live off-chain payout (on-chain ckt1 sweeps are on the post-hackathon roadmap).',
      }
    }
    if (amount <= 0) return reply.code(409).send({ error: 'No refundable balance remains on this tab', code: 'ZERO_BALANCE', amount })
    let parsedInvoice: { invoice: { amount: string } }
    try {
      parsedInvoice = await clients.hub.parseInvoice(body.invoice)
    } catch (error) {
      if (isNetworkUnavailable(error)) throw error
      throw new HttpError(400, 'Invalid Fiber invoice — paste a valid Fibt invoice', 'INVALID_INVOICE')
    }
    const invoiceShannons = BigInt(parsedInvoice.invoice.amount)
    if (invoiceShannons <= 0n) {
      throw new HttpError(400, 'Refund invoice must specify a positive Fibt amount', 'INVALID_INVOICE')
    }
    const shannons = BigInt(Math.floor(amount * 100_000_000))
    if (invoiceShannons > shannons) {
      return reply.code(409).send({ error: 'Invoice exceeds remaining refundable balance', code: 'REFUND_EXCEEDS_BALANCE', amount })
    }
    const started = await clients.hub.sendPayment(body.invoice)
    const payment = started.payment_hash ? await clients.hub.waitForPayment(started.payment_hash) : started
    if (payment.status !== 'Success') {
      return reply.code(502).send({ error: payment.failed_error ?? 'Refund payment did not settle', code: 'REFUND_FAILED', payment })
    }
    const paidAmount = Number(invoiceShannons) / 100_000_000
    session.spent = Math.min(session.maxBudget, Number((session.spent + paidAmount).toFixed(8)))
    const remainingAfter = remainingBalance(body.sessionId)
    return {
      ok: true,
      paid: true,
      paidAmount,
      amount: paidAmount,
      remainingAfter,
      payment,
      session,
      destination: body.destination ?? 'fiber-invoice',
    }
  })

  app.post<{ Body: { enabled?: boolean; sessionId?: string } }>('/api/demo/fault', async (req) => {
    const body = req.body ?? {}
    const enabled = body.enabled ?? true
    if (body.sessionId !== undefined) {
      if (!sessions.has(body.sessionId)) {
        throw new HttpError(404, 'Demo session not found — authorize a new venue tab', 'SESSION_NOT_FOUND')
      }
      if (enabled) faultedSessions.add(body.sessionId)
      else faultedSessions.delete(body.sessionId)
      return {
        faultInjected: enabled,
        scope: 'session',
        sessionId: body.sessionId,
        note: 'Session-scoped deterministic failure gate active for your tab; other concurrent judges are unaffected.',
      }
    }
    faultInjected = enabled
    return {
      faultInjected,
      scope: 'global',
      note: 'Global API deterministic failure gate; pass sessionId for judge-isolated fault testing.',
    }
  })

  app.post<{ Body: { sessionId?: string } }>('/api/demo/reset', async (req) => {
    const startedAt = Date.now()
    const body = req.body ?? {}
    if (body.sessionId !== undefined) {
      if (!sessions.has(body.sessionId)) {
        throw new HttpError(404, 'Demo session not found — authorize a new venue tab', 'SESSION_NOT_FOUND')
      }
      faultedSessions.delete(body.sessionId)
    } else {
      faultInjected = false
      faultedSessions.clear()
    }

    // Best-effort cancel any lingering pending holds for this session (or all if global reset)
    for (const hold of holds.values()) {
      if (hold.status !== 'pending') continue
      if (body.sessionId && hold.sessionId !== body.sessionId) continue
      try {
        await getVendor(hold.vendor).cancelInvoice(hold.paymentHash)
      } catch {
        // best-effort cleanup
      }
      hold.status = 'cancelled'
      if (hold.sessionId) {
        const s = sessions.get(hold.sessionId)
        if (s) s.spent = Math.max(0, s.spent - hold.amount)
      }
    }

    const rebalances: Array<{ vendor: string; amountShannons: string; status: string; error?: string }> = []
    for (const name of ['vendor1', 'vendor2'] as const) {
      try {
        const { channels } = await getVendor(name).listChannels(3000)
        const ready = channels.find((c) => c.state?.state_name === 'ChannelReady')
        if (!ready) {
          rebalances.push({ vendor: name, amountShannons: '0', status: 'skipped-no-ready-channel' })
          continue
        }
        const available = BigInt(ready.local_balance) - 100_000_000n
        if (available <= 0n) {
          rebalances.push({ vendor: name, amountShannons: '0', status: 'skipped-no-reverse-liquidity' })
          continue
        }
        const amountShannons = available > 10_000_000_000n ? 10_000_000_000n : available
        const hubInvoice = await clients.hub.newInvoice({
          amountCkb: Number(amountShannons) / 100_000_000,
          description: `ZeroBreak reset ${name} ${randomUUID()}`,
        })
        const started = await getVendor(name).sendPayment(hubInvoice.invoice_address)
        const final = started.payment_hash
          ? await getVendor(name).waitForPayment(started.payment_hash, { timeoutMs: 15_000 })
          : started
        rebalances.push({ vendor: name, amountShannons: `0x${amountShannons.toString(16)}`, status: final.status })
      } catch (error) {
        rebalances.push({
          vendor: name,
          amountShannons: '0',
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return {
      ok: true,
      faultInjected,
      faultedSessions: Array.from(faultedSessions),
      rebalances,
      latencyMs: Date.now() - startedAt,
      note: 'Best-effort off-chain vendor-to-hub reverse payments using measured available local balance.',
    }
  })

  app.get('/api/nodes/live', async () => {
    const { liveCount, nodes } = await probeNodes()
    return {
      status: liveCount === 3 ? 'healthy' : 'degraded',
      liveCount,
      totalCount: 3,
      nodes,
      payments: payments.slice(-20),
      faultInjected,
      faultedSessions: Array.from(faultedSessions),
    }
  })

  return app
}

export async function startServer(port = Number(process.env.HUB_API_PORT ?? 8787)): Promise<FastifyInstance> {
  const app = buildApp()
  await app.listen({ port, host: '0.0.0.0' })
  return app
}
if (process.env.START_SERVER === '1') void startServer()
