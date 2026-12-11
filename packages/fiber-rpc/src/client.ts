/**
 * ZeroBreak typed FNN (Fiber Network Node) JSON-RPC client.
 *
 * RPC shapes verified against a live FNN v0.9.0-rc7 cluster (fiber-forge@0.4.1 star:3)
 * and the authoritative nervosnetwork/fiber sources (crates/fiber-json-types):
 *  - `params` is a positional JSON ARRAY: params: [{ ...struct... }]
 *  - amounts are hex shannon integers (1 CKB = 10^8 shannons = 0x5f5e100)
 *  - currency: "Fibd" (devnet), "Fibt" (testnet), "Fibb" (mainnet)
 *  - Hash256 fields are "0x"-prefixed 32-byte hex
 *  - payment_hash = CKB blake2b-256(preimage) with "ckb-default-hash" personalization
 *  - send_payment is ASYNC (returns status Created); final state via adaptive get_payment
 *    (with an embedded-style IRQ hook and opt-in WebSocket pubsub accelerator)
 *  - list_channels {} → { channels: [ { state:{state_name}, local_balance, remote_balance,
 *    pending_tlcs:[{id, amount, payment_hash, status}], ... } ] }
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { blake2bHex } = require('blakejs') as { blake2bHex: (input: Uint8Array, key?: Uint8Array | null, outlen?: number, salt?: Uint8Array | null, personal?: Uint8Array | null) => string }

/** CKB blake2b-256 of a hex string ("0x…" or bare hex) — matches FNN payment_hash derivation. */
export function ckbHash256(preimageHex: string): string {
  const bytes = Buffer.from(preimageHex.startsWith('0x') ? preimageHex.slice(2) : preimageHex, 'hex')
  return `0x${blake2bHex(bytes, null, 32, null, Buffer.from('ckb-default-hash'))}`
}

/** Convert a CKB amount to the shannon integer expected by FNN invoice/channel RPCs. */
export function ckbToShannonsHex(amountCkb: number): string {
  if (!Number.isFinite(amountCkb) || amountCkb < 0) throw new Error('amountCkb must be non-negative')
  const shannons = BigInt(Math.round(amountCkb * 100_000_000))
  return `0x${shannons.toString(16)}`
}

/** Convert a count/timeout integer to the ordinary hex encoding used by FNN. */
export function integerToHex(value: number): string {
  if (!Number.isInteger(value) || value < 0) throw new Error('value must be a non-negative integer')
  return `0x${value.toString(16)}`
}

export function shannonsToCkb(value: string | number | bigint): number {
  return Number(BigInt(value)) / 100_000_000
}

export interface FnnNodeInfo {
  version: string
  commit_hash: string
  pubkey: string
  chain_hash: string
  channel_count: string
  peers_count: string
  [key: string]: unknown
}

export interface FnnTlc {
  id: string
  amount: string
  payment_hash: string
  expiry: string
  status: { Inbound?: string; Outbound?: string } | string
}

export interface FnnChannel {
  channel_id: string
  is_acceptor: boolean
  state: { state_name: string }
  local_balance: string
  remote_balance: string
  offered_tlc_balance: string
  received_tlc_balance: string
  pending_tlcs: FnnTlc[]
  [key: string]: unknown
}

export interface FnnInvoiceData {
  timestamp: string
  payment_hash: string
  attrs: Array<Record<string, unknown>>
}

export interface FnnCkbInvoice {
  currency: string
  amount: string
  data: FnnInvoiceData
  [key: string]: unknown
}

export interface FnnNewInvoiceResult {
  invoice_address: string
  invoice: FnnCkbInvoice
}

export interface FnnGetInvoiceResult {
  invoice_address: string
  invoice: FnnCkbInvoice
  status: 'Open' | 'Received' | 'Paid' | 'Cancelled' | 'Expired'
}

export type FnnPaymentStatus = 'Created' | 'Inflight' | 'Success' | 'Failed' | 'Pending'

export interface FnnPayment {
  payment_hash: string
  status: FnnPaymentStatus | string
  created_at: string
  last_updated_at: string
  failed_error: string | null
  fee: string
  [key: string]: unknown
}

export class FnnRpcError extends Error {
  method: string
  detail: unknown
  constructor(method: string, detail: unknown) {
    super(`FNN RPC ${method} failed: ${JSON.stringify(detail)}`)
    this.method = method
    this.detail = detail
  }
}

export type FiberCurrency = 'Fibd' | 'Fibt' | 'Fibb'
export function currencyForEnvironment(environment = process.env.ENV): FiberCurrency {
  return environment === 'pudge-testnet' ? 'Fibt' : 'Fibd'
}

export interface NewInvoiceParams {
  amountCkb?: number
  currency?: FiberCurrency
  description?: string
  expirySeconds?: number
  /** Hold invoice: lock funds until the preimage is revealed (payment_hash set, preimage absent). */
  paymentHash?: string
  /** Settle-ready invoice: preimage known up front (mutually exclusive with paymentHash). */
  preimage?: string
}

export interface WaitOptions {
  timeoutMs?: number
  /** Explicit fixed polling interval override (preserves compatibility when provided). */
  pollMs?: number
  /** Starting adaptive delay in ms when pollMs is omitted (default 25ms). */
  initialDelayMs?: number
  /** Maximum adaptive delay cap in ms before load scaling (default 1000ms). */
  maxDelayMs?: number
  /** Exponential growth factor per probe (default 2). */
  backoffFactor?: number
  /** Bounded decorrelation jitter ratio (default 0.15). */
  jitterRatio?: number
  signal?: AbortSignal
}

export interface FnnClientOptions {
  timeoutMs?: number
  /** Opt-in WebSocket subscribe_store_changes accelerator (default false on v0.9.0-rc7 due to Issue #1717). */
  enablePubSub?: boolean
}

export interface WaitTelemetry {
  activeWaiters: number
  pubSubEnabled: boolean
  pubSubConnected: boolean
  pubSubDegraded: boolean
}

export class FnnClient {
  private rpcId = 0
  readonly endpoint: string
  readonly timeoutMs: number
  readonly enablePubSub: boolean

  private activeWaiters = 0
  private pendingPaymentPolls = new Map<string, Promise<FnnPayment>>()
  private pendingInvoicePolls = new Map<string, Promise<FnnGetInvoiceResult>>()

  private irqWaiters = new Map<string, Set<() => void>>()
  private recentIrqHashes = new Map<string, number>()

  private ws: WebSocket | null = null
  private wsConnecting = false
  private pubSubConnected = false
  private pubSubDegraded = false
  private missedIrqCount = 0

  constructor(endpoint: string, timeoutOrOpts: number | FnnClientOptions = 10_000) {
    this.endpoint = endpoint
    if (typeof timeoutOrOpts === 'number') {
      this.timeoutMs = timeoutOrOpts
      this.enablePubSub = false
    } else {
      this.timeoutMs = timeoutOrOpts.timeoutMs ?? 10_000
      this.enablePubSub = timeoutOrOpts.enablePubSub ?? false
    }
  }

  getWaitTelemetry(): WaitTelemetry {
    return {
      activeWaiters: this.activeWaiters,
      pubSubEnabled: this.enablePubSub,
      pubSubConnected: this.pubSubConnected,
      pubSubDegraded: this.pubSubDegraded,
    }
  }

  /**
   * Embedded-style interrupt wake-up for a specific payment_hash.
   * Wakes any active waitForPayment/waitForInvoiceLock immediately without waiting for the backoff timer.
   */
  notifyInterrupt(paymentHash: string): void {
    const now = Date.now()
    this.recentIrqHashes.set(paymentHash, now)
    if (this.recentIrqHashes.size > 256) {
      for (const [k, ts] of this.recentIrqHashes) {
        if (now - ts > 30_000 || this.recentIrqHashes.size > 256) this.recentIrqHashes.delete(k)
      }
    }
    this.missedIrqCount = 0
    const callbacks = this.irqWaiters.get(paymentHash)
    if (callbacks) {
      this.irqWaiters.delete(paymentHash)
      for (const cb of callbacks) cb()
    }
  }

  /** Cleanly close any open WebSocket subscription and clear pending interrupt listeners. */
  close(): void {
    if (this.ws) {
      try { this.ws.close() } catch { /* ignore */ }
      this.ws = null
    }
    this.wsConnecting = false
    this.pubSubConnected = false
    this.irqWaiters.clear()
  }

  private ensurePubSubSocket(): void {
    if (!this.enablePubSub || this.pubSubDegraded || this.ws || this.wsConnecting) return
    if (typeof globalThis.WebSocket !== 'function') return
    const wsUrl = this.endpoint.replace(/^http/i, 'ws')
    this.wsConnecting = true
    try {
      const socket = new globalThis.WebSocket(wsUrl)
      this.ws = socket
      socket.onopen = () => {
        this.wsConnecting = false
        try {
          socket.send(JSON.stringify({ jsonrpc: '2.0', id: ++this.rpcId, method: 'subscribe_store_changes', params: [] }))
        } catch {
          this.pubSubConnected = false
        }
      }
      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            result?: unknown
            error?: unknown
            method?: string
            params?: { result?: Record<string, unknown> }
          }
          if (msg.error) {
            this.pubSubDegraded = true
            this.close()
            return
          }
          if (typeof msg.result === 'string') {
            this.pubSubConnected = true
            return
          }
          if (msg.method === 'store_changes' && msg.params?.result) {
            this.handleStoreChange(msg.params.result)
          }
        } catch {
          // ignore malformed frames
        }
      }
      socket.onerror = () => {
        this.wsConnecting = false
        this.pubSubConnected = false
      }
      socket.onclose = () => {
        this.wsConnecting = false
        this.pubSubConnected = false
        this.ws = null
      }
    } catch {
      this.wsConnecting = false
      this.pubSubConnected = false
    }
  }

  private handleStoreChange(change: Record<string, unknown>): void {
    const payEvt = change.PutPaymentSession as { payment_hash?: string; payment_session?: { status?: string } } | undefined
    if (payEvt?.payment_hash && (payEvt.payment_session?.status === 'Success' || payEvt.payment_session?.status === 'Failed')) {
      this.notifyInterrupt(payEvt.payment_hash)
      return
    }
    const invEvt = change.PutCkbInvoiceStatus as { payment_hash?: string; invoice_status?: string } | undefined
    if (invEvt?.payment_hash && invEvt.invoice_status && invEvt.invoice_status !== 'Open') {
      this.notifyInterrupt(invEvt.payment_hash)
    }
  }

  private computeDelayMs(attempt: number, opts: WaitOptions, remainingMs: number): number {
    if (opts.pollMs !== undefined) return Math.min(Math.max(1, opts.pollMs), remainingMs)
    const initial = opts.initialDelayMs ?? 25
    const max = opts.maxDelayMs ?? 1_000
    const factor = opts.backoffFactor ?? 2
    const jitter = opts.jitterRatio ?? 0.15
    // Scale polling intervals up cleanly when multiple concurrent payments are in-flight.
    const loadScale = Math.min(4, 1 + Math.max(0, this.activeWaiters - 2) * 0.25)
    const raw = Math.min(max * loadScale, initial * loadScale * (factor ** attempt))
    const jittered = Math.round(raw * (1 + (Math.random() * 2 - 1) * jitter))
    return Math.min(Math.max(10, jittered), remainingMs)
  }

  private sleepOrInterrupt(paymentHash: string, delayMs: number, waitStartedAt: number, signal?: AbortSignal): Promise<'irq' | 'timer'> {
    const recentTs = this.recentIrqHashes.get(paymentHash)
    if (recentTs !== undefined && recentTs >= waitStartedAt - 1_000) {
      this.recentIrqHashes.delete(paymentHash)
      return Promise.resolve('irq')
    }
    if (signal?.aborted) {
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Wait aborted'))
    }

    return new Promise<'irq' | 'timer'>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let setRef: Set<() => void> | undefined

      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer)
        if (setRef) {
          setRef.delete(onIrq)
          if (setRef.size === 0) this.irqWaiters.delete(paymentHash)
        }
        if (signal) signal.removeEventListener('abort', onAbort)
      }

      const onIrq = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve('irq')
      }

      const onTimer = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve('timer')
      }

      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(signal?.reason instanceof Error ? signal.reason : new Error('Wait aborted'))
      }

      setRef = this.irqWaiters.get(paymentHash)
      if (!setRef) {
        setRef = new Set()
        this.irqWaiters.set(paymentHash, setRef)
      }
      setRef.add(onIrq)
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(onTimer, delayMs)
    })
  }

  private async waitUntilResolved<T>(
    label: string,
    paymentHash: string,
    opts: WaitOptions,
    pendingMap: Map<string, Promise<T>>,
    fetchState: () => Promise<T>,
    isResolved: (value: T) => boolean,
    formatTimeout: (last: T, timeoutMs: number) => string,
  ): Promise<T> {
    if (!opts.signal) {
      const existing = pendingMap.get(paymentHash)
      if (existing) return existing
    }

    const timeoutMs = opts.timeoutMs ?? 60_000
    const run = (async () => {
      this.activeWaiters += 1
      this.ensurePubSubSocket()
      const waitStartedAt = Date.now()
      const deadline = waitStartedAt + timeoutMs
      let attempt = 0
      let sawIrq = false

      try {
        let last = await fetchState()
        while (!isResolved(last)) {
          const remaining = deadline - Date.now()
          if (remaining <= 0) throw new FnnRpcError(label, formatTimeout(last, timeoutMs))
          const delayMs = this.computeDelayMs(attempt, opts, remaining)
          const wakeReason = await this.sleepOrInterrupt(paymentHash, delayMs, waitStartedAt, opts.signal)
          if (wakeReason === 'irq') sawIrq = true
          attempt += 1
          last = await fetchState()
        }

        // Issue #1717 watchdog: detect silent FNN pubsub stalls and fall back permanently to adaptive polling.
        if (this.enablePubSub && this.pubSubConnected && !this.pubSubDegraded && attempt >= 1 && !sawIrq) {
          this.missedIrqCount += 1
          if (this.missedIrqCount >= 2) {
            this.pubSubDegraded = true
            this.close()
          }
        }
        return last
      } finally {
        this.activeWaiters = Math.max(0, this.activeWaiters - 1)
      }
    })()

    if (!opts.signal) {
      pendingMap.set(paymentHash, run)
      run.finally(() => {
        if (pendingMap.get(paymentHash) === run) pendingMap.delete(paymentHash)
      }).catch(() => undefined)
    }

    return run
  }

  private async call<T>(method: string, params?: object | null, timeoutMs?: number): Promise<T> {
    const body: Record<string, unknown> = { jsonrpc: '2.0', id: ++this.rpcId, method }
    // FNN encodes a single-struct params field as a positional array.
    if (params !== undefined && params !== null) body.params = [params]
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
    })
    if (!response.ok) throw new FnnRpcError(method, `HTTP ${response.status} @ ${this.endpoint}`)
    const json = (await response.json()) as { result?: T; error?: { code?: number; message?: string } }
    if (json.error) throw new FnnRpcError(method, json.error)
    return json.result as T
  }

  nodeInfo(timeoutMs?: number): Promise<FnnNodeInfo> { return this.call('node_info', null, timeoutMs) }
  listChannels(timeoutMs?: number): Promise<{ channels: FnnChannel[] }> { return this.call('list_channels', {}, timeoutMs) }

  newInvoice(params: NewInvoiceParams = {}): Promise<FnnNewInvoiceResult> {
    const { amountCkb = 0, currency = currencyForEnvironment(), description, expirySeconds = 3600, paymentHash, preimage } = params
    const body: Record<string, unknown> = {
      amount: ckbToShannonsHex(amountCkb),
      currency,
      expiry: integerToHex(expirySeconds),
    }
    if (description) body.description = description
    if (paymentHash) body.payment_hash = paymentHash
    if (preimage) body.payment_preimage = preimage
    return this.call('new_invoice', body)
  }

  parseInvoice(invoice: string): Promise<{ invoice: FnnCkbInvoice }> { return this.call('parse_invoice', { invoice }) }
  getInvoice(paymentHash: string): Promise<FnnGetInvoiceResult> { return this.call('get_invoice', { payment_hash: paymentHash }) }
  settleInvoice(paymentHash: string, preimage: string): Promise<unknown> {
    return this.call('settle_invoice', { payment_hash: paymentHash, payment_preimage: preimage })
  }
  cancelInvoice(paymentHash: string): Promise<unknown> { return this.call('cancel_invoice', { payment_hash: paymentHash }) }

  /** Async: returns immediately with status "Created". Resolves via adaptive backoff + IRQ hook. */
  sendPayment(invoiceAddress: string, timeoutSeconds = 60): Promise<FnnPayment> {
    return this.call('send_payment', { invoice: invoiceAddress, timeout_seconds: integerToHex(timeoutSeconds) })
  }
  getPayment(paymentHash: string): Promise<FnnPayment> { return this.call('get_payment', { payment_hash: paymentHash }) }

  /** Wait for getPayment to reach Success/Failed using traffic-aware adaptive backoff + IRQ wake-up. */
  waitForPayment(paymentHash: string, opts: WaitOptions = {}): Promise<FnnPayment> {
    return this.waitUntilResolved(
      'waitForPayment',
      paymentHash,
      opts,
      this.pendingPaymentPolls,
      () => this.getPayment(paymentHash),
      (p) => p.status === 'Success' || p.status === 'Failed',
      (last, timeoutMs) => `still ${last.status} after ${timeoutMs}ms`,
    )
  }

  /** Wait for getInvoice to leave `Open` (e.g. `Received`) using traffic-aware adaptive backoff + IRQ wake-up. */
  waitForInvoiceLock(paymentHash: string, opts: WaitOptions = {}): Promise<FnnGetInvoiceResult> {
    return this.waitUntilResolved(
      'waitForInvoiceLock',
      paymentHash,
      opts,
      this.pendingInvoicePolls,
      () => this.getInvoice(paymentHash),
      (inv) => inv.status !== 'Open',
      (_last, timeoutMs) => `invoice still Open after ${timeoutMs}ms`,
    )
  }
}
