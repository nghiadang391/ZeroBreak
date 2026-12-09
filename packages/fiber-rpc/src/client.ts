/**
 * ZeroBreak typed FNN (Fiber Network Node) JSON-RPC client.
 *
 * RPC shapes verified against a live FNN v0.9.0-rc7 cluster (fiber-forge@0.4.1 star:3)
 * and the authoritative nervosnetwork/fiber sources (crates/fiber-json-types):
 *  - `params` is a positional JSON ARRAY: params: [{ ...struct... }]
 *  - amounts are hex CKB integers (1 CKB = 0x1)
 *  - currency: "Fibd" (devnet), "Fibt" (testnet), "Fibb" (mainnet)
 *  - Hash256 fields are "0x"-prefixed 32-byte hex
 *  - payment_hash = CKB blake2b-256(preimage) with "ckb-default-hash" personalization
 *  - send_payment is ASYNC (returns status Created); final state via get_payment poll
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

export class FnnClient {
  private rpcId = 0
  readonly endpoint: string
  readonly timeoutMs: number
  constructor(endpoint: string, timeoutMs = 10_000) {
    this.endpoint = endpoint
    this.timeoutMs = timeoutMs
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
  /** Async: returns immediately with status "Created". Poll getPayment() for the final state. */
  sendPayment(invoiceAddress: string, timeoutSeconds = 60): Promise<FnnPayment> {
    return this.call('send_payment', { invoice: invoiceAddress, timeout_seconds: integerToHex(timeoutSeconds) })
  }
  getPayment(paymentHash: string): Promise<FnnPayment> { return this.call('get_payment', { payment_hash: paymentHash }) }
  /** Poll getPayment until Success/Failed. Rejects after timeoutMs (default 60s). */
  async waitForPayment(paymentHash: string, opts: { timeoutMs?: number; pollMs?: number } = {}): Promise<FnnPayment> {
    const { timeoutMs = 60_000, pollMs = 1_000 } = opts
    const deadline = Date.now() + timeoutMs
    let last: FnnPayment
    do {
      last = await this.getPayment(paymentHash)
      if (last.status === 'Success' || last.status === 'Failed') return last
      await new Promise((r) => setTimeout(r, pollMs))
    } while (Date.now() < deadline)
    throw new FnnRpcError('waitForPayment', `still ${last.status} after ${timeoutMs}ms`)
  }
  /** Poll getInvoice until it leaves `Open` (i.e., the payer's HTLC has locked → `Received`). */
  async waitForInvoiceLock(paymentHash: string, opts: { timeoutMs?: number; pollMs?: number } = {}): Promise<FnnGetInvoiceResult> {
    const { timeoutMs = 60_000, pollMs = 1_000 } = opts
    const deadline = Date.now() + timeoutMs
    let cur = await this.getInvoice(paymentHash)
    do {
      if (cur.status !== 'Open') return cur
      await new Promise((r) => setTimeout(r, pollMs))
      cur = await this.getInvoice(paymentHash)
    } while (Date.now() < deadline)
    throw new FnnRpcError('waitForInvoiceLock', `invoice still Open after ${timeoutMs}ms`)
  }
}
