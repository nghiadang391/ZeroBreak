'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { PickupQr } from './PickupQr'

const STORAGE_KEY = 'zerobreak_demo_state_v1'

type Session = {
  id: string
  maxBudget: number
  spent: number
  revoked?: boolean
}

type Hold = {
  id: string
  paymentHash: string
  status: string
  amount: number
  vendor: 'vendor1' | 'vendor2'
}

type ChannelInfo = {
  peer: string
  peer_pubkey?: string
  channel_id?: string
  state: string
  funding_tx_hash?: string
  explorer_url?: string
}

type Topology = {
  environment: string
  currency: string
  runtimeHealth?: {
    status: 'healthy' | 'degraded'
    liveNodes: number
    totalNodes: number
  }
  topology?: {
    channels?: ChannelInfo[]
  }
  ticket?: {
    status?: string
    tx_hash?: string | null
    explorer_url?: string | null
    pass_metadata?: {
      event?: string
      passId?: string
      policy?: string
    }
  }
  boundaries?: {
    live: string[]
    observed: string[]
    simulated: string[]
  }
}

type LiveChannel = {
  channel_id: string
  state: { state_name?: string } | string
  local_balance?: string
  remote_balance?: string
  pending_tlcs?: unknown[]
}

type LiveNode = {
  name: string
  status?: 'ok' | 'error'
  error?: string
  node: {
    pubkey: string
    version: string
  } | null
  channels: {
    channels: LiveChannel[]
  }
}

type PaymentActivity = {
  at: string
  vendor: string
  amount: number
  latencyMs?: number
  kind?: string
  payment?: {
    payment_hash?: string
    status?: string
  }
}

type NodesPayload = {
  status?: 'healthy' | 'degraded'
  liveCount?: number
  totalCount?: number
  nodes: LiveNode[]
  payments: PaymentActivity[]
  faultInjected: boolean
  faultedSessions?: string[]
}

function formatCkb(hexShannons?: string): string {
  try {
    const val = BigInt(hexShannons ?? '0x0')
    return (Number(val) / 1e8).toFixed(2)
  } catch {
    return '0.00'
  }
}

function channelStateLabel(state: LiveChannel['state']): string {
  if (typeof state === 'string') return state
  return String(state?.state_name ?? 'Unknown')
}

function friendlyError(raw: string): string {
  if (/SESSION_NOT_FOUND|Session not found|Demo session not found/i.test(raw)) {
    return 'Your demo session expired or reset — click "Authorize 40 CKB Venue Tab" to start a fresh tab.'
  }
  if (/HOLD_NOT_FOUND|hold was not found/i.test(raw)) {
    return 'That pickup hold is no longer active.'
  }
  if (/BUDGET_EXCEEDED/i.test(raw)) {
    return 'Amount exceeds your remaining 40 CKB venue tab budget — cancel a hold or reset demo to continue.'
  }
  if (/INVOICE_NOT_PAYABLE|already paid or locked/i.test(raw)) {
    return 'That Fiber invoice was already paid or locked — generate a fresh invoice from Vendor POS.'
  }
  if (/UPSTREAM_NODE_UNAVAILABLE|fetch failed/i.test(raw)) {
    return 'Live node telemetry is temporarily unreachable; check the static Pudge Explorer links below.'
  }
  return raw
}

export default function Home() {
  const [session, setSession] = useState<Session | undefined>()
  const [holds, setHolds] = useState<Hold[]>([])
  const [nodes, setNodes] = useState<NodesPayload | undefined>()
  const [topology, setTopology] = useState<Topology | undefined>()
  const [environment, setEnvironment] = useState('checking')
  const [currency, setCurrency] = useState('Fibt')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('Ready. Step 1: Authorize your 40 CKB venue tab on the Attendee Pass.')
  const [refundDestination, setRefundDestination] = useState('')
  const [walletStatus, setWalletStatus] = useState('1-Click Judge Demo active (optional wallet)')
  const [showBoundaries, setShowBoundaries] = useState(false)
  const [hydrated, setHydrated] = useState(false)

  // Track 5-step Judge Tour progress
  const [paidStall, setPaidStall] = useState(false)
  const [testedHoldFlow, setTestedHoldFlow] = useState(false)
  const [testedFault, setTestedFault] = useState(false)
  const [testedRefund, setTestedRefund] = useState(false)

  // Restore active demo session across accidental browser refreshes
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY)
      if (saved) {
        const parsed = JSON.parse(saved) as {
          session?: Session
          holds?: Hold[]
          paidStall?: boolean
          testedHoldFlow?: boolean
          testedFault?: boolean
          testedRefund?: boolean
        }
        if (parsed.session) setSession(parsed.session)
        if (Array.isArray(parsed.holds)) setHolds(parsed.holds)
        if (parsed.paidStall) setPaidStall(true)
        if (parsed.testedHoldFlow) setTestedHoldFlow(true)
        if (parsed.testedFault) setTestedFault(true)
        if (parsed.testedRefund) setTestedRefund(true)
      }
    } catch {
      // ignore storage errors
    } finally {
      setHydrated(true)
    }
  }, [])

  useEffect(() => {
    if (!hydrated) return
    try {
      if (!session && holds.length === 0) {
        sessionStorage.removeItem(STORAGE_KEY)
      } else {
        sessionStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ session, holds, paidStall, testedHoldFlow, testedFault, testedRefund }),
        )
      }
    } catch {
      // ignore storage errors
    }
  }, [hydrated, session, holds, paidStall, testedHoldFlow, testedFault, testedRefund])

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/nodes/live', { cache: 'no-store' })
      if (!r.ok) return
      setNodes((await r.json()) as NodesPayload)
    } catch {
      // preserve last known state without spamming error banners during transient blips
    }
  }, [])

  useEffect(() => {
    fetch('/health', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: { environment?: string; currency?: string }) => {
        setEnvironment(j.environment ?? 'unknown')
        if (j.currency) setCurrency(j.currency)
      })
      .catch(() => setEnvironment('unavailable'))

    fetch('/api/topology', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: Topology) => setTopology(j))
      .catch(() => undefined)

    refresh()
    const timer = setInterval(refresh, 3000)
    return () => clearInterval(timer)
  }, [refresh])

  const api = useCallback(async <T = Record<string, unknown>>(path: string, body?: unknown): Promise<T> => {
    const r = await fetch(`/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    })
    const j = (await r.json()) as T & { error?: string; message?: string; code?: string }
    if (!r.ok) {
      const raw = `${j.code ? `[${j.code}] ` : ''}${j.error ?? j.message ?? `HTTP ${r.status}`}`
      throw new Error(friendlyError(raw))
    }
    return j
  }, [])

  const act = useCallback(
    async (label: string, fn: () => Promise<string | void>) => {
      setBusy(label)
      setMessage(`Running ${label}…`)
      try {
        const customMessage = await fn()
        setMessage(typeof customMessage === 'string' && customMessage.length > 0 ? customMessage : `${label} complete.`)
        await refresh()
      } catch (e) {
        setMessage(`${label} failed — ${e instanceof Error ? e.message : String(e)}`)
      } finally {
        setBusy('')
      }
    },
    [refresh],
  )

  const startSession = () =>
    act('Authorize 40 CKB Venue Tab', async () => {
      const j = await api<Session>('/sessions', { maxBudget: 40 })
      setSession({ id: j.id, maxBudget: j.maxBudget, spent: 0, revoked: false })
      setHolds([])
      setPaidStall(false)
      setTestedHoldFlow(false)
      setTestedFault(false)
      setTestedRefund(false)
      return `Venue tab authorized: ${j.maxBudget} CKB bounded session ready (${currency} on ${environment}).`
    })

  const payVendor = (vendor: 'vendor1' | 'vendor2', stallLabel: string) =>
    act(`Pay ${stallLabel} (5 CKB)`, async () => {
      if (!session) return
      const inv = await api<{ invoice_address: string }>(`/vendors/${vendor}/invoice`, {
        amount: 5,
        description: `ZeroBreak ${stallLabel}`,
      })
      const j = await api<{ session: Session; latencyMs: number; payment: { status?: string; payment_hash?: string } }>(
        '/pay',
        { sessionId: session.id, amount: 5, vendor, invoice: inv.invoice_address },
      )
      setSession(j.session)
      setPaidStall(true)
      const hashShort = j.payment.payment_hash ? ` (${j.payment.payment_hash.slice(0, 10)}…)` : ''
      return `Paid ${stallLabel} 5 CKB via live Fiber HTLC in ${j.latencyMs}ms round-trip · status: ${j.payment.status ?? 'Success'}${hashShort}.`
    })

  const createHold = () =>
    act('Create Refundable Cup/Pickup Hold (5 CKB)', async () => {
      if (!session) return
      const created = await api<{
        hold: Hold
        invoice: { invoice_address: string }
        session?: Session
      }>('/holds', {
        amount: 5,
        vendor: 'vendor2',
        sessionId: session.id,
        description: 'ZeroBreak reusable cup & pickup deposit',
      })
      if (created.session) setSession(created.session)
      setHolds((prev) => [{ ...created.hold, status: 'locking…' }, ...prev])

      try {
        const locked = await api<{
          hold: Hold
          invoice: { status: string }
          latencyMs?: number
        }>(`/holds/${created.hold.id}/lock`)
        setHolds((prev) =>
          prev.map((h) => (h.id === created.hold.id ? { ...h, status: locked.invoice.status } : h)),
        )
        return `Hold locked (${locked.invoice.status}) in ${locked.latencyMs ?? 0}ms round-trip! Vendor 2 POS now shows Pickup QR — click Settle Pickup or Cancel Hold.`
      } catch (err) {
        setHolds((prev) =>
          prev.map((h) => (h.id === created.hold.id ? { ...h, status: 'cancelled' } : h)),
        )
        setSession((prev) => (prev ? { ...prev, spent: Math.max(0, prev.spent - 5) } : prev))
        throw err
      }
    })

  const settleHold = (hold: Hold) =>
    act(`Settle Pickup QR (${hold.id.slice(0, 8)})`, async () => {
      const j = await api<{ hold: Hold; session?: Session; latencyMs?: number }>(`/holds/${hold.id}/settle`)
      if (j.session) setSession(j.session)
      setHolds((prev) => prev.map((h) => (h.id === hold.id ? { ...h, status: 'settled' } : h)))
      setTestedHoldFlow(true)
      return `Pickup confirmed in ${j.latencyMs ?? 0}ms — Vendor 2 settled 5 CKB Hold Invoice on Fiber.`
    })

  const cancelHold = (hold: Hold) =>
    act(`Cancel Hold (${hold.id.slice(0, 8)})`, async () => {
      const j = await api<{ hold: Hold; session?: Session; latencyMs?: number }>(`/holds/${hold.id}/cancel`)
      if (j.session) setSession(j.session)
      setHolds((prev) => prev.map((h) => (h.id === hold.id ? { ...h, status: 'cancelled' } : h)))
      setTestedHoldFlow(true)
      return `Hold cancelled in ${j.latencyMs ?? 0}ms — 5 CKB unlocked & restored to your refundable tab.`
    })

  const triggerRefund = () =>
    act('1-Tap Exit Refund', async () => {
      if (!session) return
      const trimmed = refundDestination.trim()
      const isInvoice = trimmed.toLowerCase().startsWith('fib')
      const j = await api<{
        ok: boolean
        amount: number
        paidAmount?: number
        remainingAfter?: number
        paid?: boolean
        destination: string
        session?: Session
        payment?: { payment_hash?: string; status?: string }
      }>('/refund', {
        sessionId: session.id,
        invoice: isInvoice ? trimmed : undefined,
        destination: trimmed && !isInvoice ? trimmed : undefined,
      })
      if (j.session) {
        setSession(j.session)
      }
      setTestedRefund(true)
      return j.paid
        ? `Live Fiber refund settled: ${j.paidAmount ?? j.amount} CKB paid (${j.remainingAfter ?? 0} CKB remaining refundable, tx ${j.payment?.payment_hash?.slice(0, 10) ?? ''}…).`
        : `Refund preflight: ${j.amount} CKB available. Paste a Fibt Fiber invoice above to test live off-chain payout (on-chain ckt1 sweeps are post-hackathon).`
    })

  const revokeTab = () =>
    act('Revoke Venue Tab', async () => {
      if (!session) return
      await api(`/sessions/${session.id}/revoke`)
      setSession((prev) => (prev ? { ...prev, revoked: true } : prev))
      return 'Venue tab revoked — any further stall payments from this session are blocked.'
    })

  const injectFault = () =>
    act('Inject Route Failure', async () => {
      await api('/demo/fault', { enabled: true, sessionId: session?.id })
      setTestedFault(true)
      return session?.id
        ? 'Session-scoped fault active: Vendor route returns 503 for your tab until Reset Demo (other concurrent judges unaffected).'
        : 'Fault active: Vendor route returns 503 until Reset Demo.'
    })

  const resetDemo = () =>
    act('Reset Demo & Rebalance', async () => {
      const j = await api<{
        latencyMs?: number
        rebalances?: Array<{ vendor: string; amountShannons: string; status: string }>
      }>('/demo/reset', { sessionId: session?.id })
      setSession(undefined)
      setHolds([])
      setTestedFault(false)
      setTestedRefund(false)
      const summary = (j.rebalances ?? [])
        .map((r) => `${r.vendor}:${r.status}`)
        .join(', ')
      const timing = typeof j.latencyMs === 'number' ? ` in ${j.latencyMs}ms` : ''
      return `Demo reset & rebalanced${timing} (${summary || 'rebalanced'}). Ready for another 30-second tour.`
    })

  const lockedHoldAmount = useMemo(
    () =>
      holds
        .filter((h) => h.status === 'Received' || h.status === 'pending' || h.status === 'locking…')
        .reduce((sum, h) => sum + h.amount, 0),
    [holds],
  )

  const settledSpent = session ? Math.max(0, session.spent - lockedHoldAmount) : 0
  const refundableAmount = session ? Math.max(0, session.maxBudget - session.spent) : 0
  const settledPct = session ? Math.min(100, (settledSpent / session.maxBudget) * 100) : 0
  const lockedPct = session ? Math.min(100 - settledPct, (lockedHoldAmount / session.maxBudget) * 100) : 0

  const vendor1Node = nodes?.nodes.find((n) => n.name === 'vendor1')
  const vendor2Node = nodes?.nodes.find((n) => n.name === 'vendor2')
  const vendor1Bal = vendor1Node?.status === 'error' ? 'offline' : `${formatCkb(vendor1Node?.channels.channels[0]?.local_balance)} CKB`
  const vendor2Bal = vendor2Node?.status === 'error' ? 'offline' : `${formatCkb(vendor2Node?.channels.channels[0]?.local_balance)} CKB`
  const v1Explorer = topology?.topology?.channels?.find((c) => c.peer === 'vendor1')?.explorer_url
  const v2Explorer = topology?.topology?.channels?.find((c) => c.peer === 'vendor2')?.explorer_url

  const sessionFaultActive = Boolean(
    nodes?.faultInjected || (session && nodes?.faultedSessions?.includes(session.id)),
  )
  const degraded = nodes?.status === 'degraded'
  const liveCount = nodes?.liveCount ?? nodes?.nodes.filter((n) => n.status !== 'error').length ?? 0

  const activeStep = !session
    ? 1
    : !paidStall
      ? 2
      : !testedHoldFlow
        ? 3
        : !testedFault
          ? 4
          : !testedRefund
            ? 5
            : 6

  return (
    <main className="shell">
      <div className="topbar">
        <div className="brand">
          <span className="brand-mark">Z</span>
          <span>ZeroBreak · Fiber Venue Tab</span>
        </div>
        <div className="topbar-pills">
          <span className={`pill ${sessionFaultActive ? 'pill-fault' : 'pill-live'}`}>
            <span className={`dot ${sessionFaultActive ? 'fault' : ''}`} />
            {environment.toUpperCase()} · {currency} ·{' '}
            {sessionFaultActive
              ? 'FAULT ACTIVE'
              : degraded
                ? `${liveCount}/3 FNN NODES`
                : '3 FNN NODES LIVE'}
          </span>
          <button className="ghost" type="button" onClick={() => setShowBoundaries(true)}>
            Live vs. Simulated Boundaries
          </button>
        </div>
      </div>

      <header className="hero">
        <h1>Zero-breakage event pass.</h1>
        <p>
          Festivals trap 10–20% of fan funds on closed-loop wristbands and delay stall payouts for weeks. ZeroBreak pairs a
          CKB Event Pass with a bounded Fiber venue tab: pay independent vendor nodes in milliseconds, lock refundable pickup
          deposits via Hold Invoices, and sweep unspent balance in 1 tap.
        </p>
      </header>

      <section className="tour-strip" aria-label="30-second Judge Tour">
        {[
          { n: 1, label: 'Authorize 40 CKB Tab', done: Boolean(session) },
          { n: 2, label: 'Pay Independent Stalls', done: paidStall },
          { n: 3, label: 'Settle or Cancel Hold', done: testedHoldFlow },
          { n: 4, label: 'Test Fault & Rebalance', done: testedFault },
          { n: 5, label: '1-Tap Exit Refund', done: testedRefund },
        ].map((step) => (
          <div
            key={step.n}
            className={`tour-step ${step.done ? 'done' : activeStep === step.n ? 'active' : ''}`}
          >
            <span className="tour-num">{step.done ? '✓' : step.n}</span>
            <span>{step.label}</span>
          </div>
        ))}
      </section>

      {sessionFaultActive && (
        <div className="fault-banner" role="alert">
          <span>
            <strong>Route Failure Injected:</strong> Payments &amp; hold locks return HTTP 503 while your attendee session balance stays safely untouched.
          </span>
          <button type="button" className="secondary" disabled={busy !== ''} onClick={resetDemo}>
            Clear Fault &amp; Rebalance
          </button>
        </div>
      )}

      {degraded && (
        <div
          className="fault-banner"
          role="status"
          style={{
            background: 'rgba(251, 191, 36, 0.14)',
            borderColor: 'rgba(251, 191, 36, 0.5)',
            color: '#fef3c7',
          }}
        >
          <span>
            <strong>Degraded Node Telemetry ({liveCount}/3 FNN nodes online):</strong> Partial runtime state shown below; static Pudge Explorer links remain verifiable.
          </span>
        </div>
      )}

      <section className="main-grid">
        {/* Card 1: Attendee Mobile Pass */}
        <article className="card">
          <div className="card-head">
            <h2>1. Attendee Event Pass</h2>
            <span className="card-tag">Bounded Venue Session</span>
          </div>

          <div className="ticket-pass">
            <div className="ticket-top">
              <span>{environment.toUpperCase()} · {currency} PASS</span>
              <span>{topology?.ticket?.pass_metadata?.passId ?? 'DEMO-PASS'}</span>
            </div>
            <div className="ticket-title">
              {topology?.ticket?.pass_metadata?.event ?? 'ZeroBreak Night Market Demo'}
            </div>
            <div className="ticket-sub">
              One bounded tab across independent Fiber stalls · 0% exit breakage
            </div>
            <div className="ticket-footer">
              <span>
                {topology?.ticket?.status === 'MINTED_ON_PUDGE_TESTNET'
                  ? 'On-Chain CKB Cell Verified'
                  : 'Standard CKB Pass (MVP)'}
              </span>
              {topology?.ticket?.explorer_url && (
                <a
                  className="explorer-chip"
                  href={topology.ticket.explorer_url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Verify Pass on CKB Explorer ↗
                </a>
              )}
            </div>
          </div>

          <div className="btn-row">
            <button
              type="button"
              disabled={busy !== '' || Boolean(session && !session.revoked)}
              onClick={startSession}
            >
              {session && !session.revoked ? 'Venue Tab Active (40 CKB)' : 'Authorize 40 CKB Venue Tab'}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() =>
                setWalletStatus(
                  '1-Click Judge Demo is active for 30s testing. Paste a Fibt Fiber invoice below for a live off-chain refund (direct JoyID signing and L1 ckt1 sweeps are on the post-hackathon roadmap).',
                )
              }
            >
              Wallet / JoyID Info
            </button>
          </div>
          <span className="helper-text">{walletStatus}</span>

          {session && (
            <div className="budget-panel">
              <div className="budget-stats">
                <div className="stat-box">
                  <span>Settled Spend</span>
                  <strong>{settledSpent} CKB</strong>
                </div>
                <div className="stat-box locked">
                  <span>Locked in Holds</span>
                  <strong>{lockedHoldAmount} CKB</strong>
                </div>
                <div className="stat-box refund">
                  <span>Refundable</span>
                  <strong>{refundableAmount} CKB</strong>
                </div>
              </div>

              <div className="meter" aria-label="Session budget usage">
                <div className="meter-settled" style={{ width: `${settledPct}%` }} />
                <div className="meter-locked" style={{ width: `${lockedPct}%` }} />
              </div>

              <div className="btn-row">
                <button
                  type="button"
                  disabled={busy !== '' || Boolean(session.revoked)}
                  onClick={() => payVendor('vendor1', 'Vendor 1 · Coffee')}
                >
                  Pay Vendor 1 · 5 CKB
                </button>
                <button
                  type="button"
                  disabled={busy !== '' || Boolean(session.revoked)}
                  onClick={() => payVendor('vendor2', 'Vendor 2 · Merch')}
                >
                  Pay Vendor 2 · 5 CKB
                </button>
                <button
                  type="button"
                  className="amber"
                  disabled={busy !== '' || Boolean(session.revoked)}
                  onClick={createHold}
                >
                  Cup / Pickup Hold · 5 CKB
                </button>
              </div>

              <input
                className="input-box"
                value={refundDestination}
                onChange={(e) => setRefundDestination(e.target.value)}
                placeholder="Optional live payout: paste a Fibt Fiber invoice (leave blank for preflight)"
                aria-label="Refund destination"
              />
              <div className="btn-row">
                <button type="button" className="secondary" disabled={busy !== ''} onClick={triggerRefund}>
                  1-Tap Exit Refund ({refundableAmount} CKB)
                </button>
                <button
                  type="button"
                  className="ghost"
                  disabled={busy !== '' || Boolean(session.revoked)}
                  onClick={revokeTab}
                >
                  {session.revoked ? 'Tab Revoked' : 'Revoke Tab'}
                </button>
              </div>
            </div>
          )}
        </article>

        {/* Card 2: Vendor POS & Hold-Invoice Desk */}
        <article className="card">
          <div className="card-head">
            <h2>2. Independent Vendor POS</h2>
            <span className="card-tag">Real fnn Nodes · Hold Invoices</span>
          </div>

          <div className="vendor-pair">
            <div className="vendor-tile">
              <div className="vendor-tile-head">
                <strong>Vendor 1 · Coffee</strong>
                {v1Explorer && (
                  <a href={v1Explorer} target="_blank" rel="noreferrer">
                    Explorer ↗
                  </a>
                )}
              </div>
              <div className="vendor-bal">{vendor1Bal}</div>
              <code>{vendor1Node?.node?.pubkey ? `${vendor1Node.node.pubkey.slice(0, 14)}…` : 'connecting…'}</code>
            </div>

            <div className="vendor-tile">
              <div className="vendor-tile-head">
                <strong>Vendor 2 · Merch / Hold</strong>
                {v2Explorer && (
                  <a href={v2Explorer} target="_blank" rel="noreferrer">
                    Explorer ↗
                  </a>
                )}
              </div>
              <div className="vendor-bal">{vendor2Bal}</div>
              <code>{vendor2Node?.node?.pubkey ? `${vendor2Node.node.pubkey.slice(0, 14)}…` : 'connecting…'}</code>
            </div>
          </div>

          {holds.length === 0 ? (
            <div className="status-box">
              No active Hold Invoices yet. Click <strong>Cup / Pickup Hold · 5 CKB</strong> on the Attendee Pass to lock funds in{' '}
              <code>Received</code> state, then scan/settle pickup or cancel to restore budget.
            </div>
          ) : (
            holds.map((h) => {
              const isPending = h.status === 'Received' || h.status === 'pending'
              const badgeClass =
                h.status === 'settled'
                  ? 'badge-settled'
                  : h.status === 'cancelled'
                    ? 'badge-cancelled'
                    : 'badge-locked'
              return (
                <div
                  key={h.id}
                  className={`hold-card ${
                    h.status === 'settled' ? 'settled' : h.status === 'cancelled' ? 'cancelled' : 'locked'
                  }`}
                >
                  <div className="hold-meta">
                    <div className="btn-row" style={{ alignItems: 'center' }}>
                      <strong>
                        {h.amount} CKB · {h.vendor}
                      </strong>
                      <span className={`status-badge ${badgeClass}`}>{h.status}</span>
                    </div>
                    <code>hash: {h.paymentHash.slice(0, 16)}…</code>
                    <div className="btn-row">
                      <button
                        type="button"
                        disabled={busy !== '' || !isPending}
                        onClick={() => settleHold(h)}
                      >
                        Settle Pickup
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy !== '' || !isPending}
                        onClick={() => cancelHold(h)}
                      >
                        Cancel / Refund Hold
                      </button>
                    </div>
                  </div>
                  {isPending && <PickupQr value={h.paymentHash} label="Pickup QR" size={82} />}
                </div>
              )
            })
          )}
        </article>

        {/* Card 3: Judge Controls & Live Activity Feed */}
        <article className="card">
          <div className="card-head">
            <h2>3. Judge Controls &amp; Live Settlements</h2>
            <span className="card-tag">Session-Scoped Fault &amp; Rebalance</span>
          </div>

          <div className="btn-row">
            <button type="button" className="danger" disabled={busy !== ''} onClick={injectFault}>
              Inject Route Failure (503)
            </button>
            <button type="button" className="secondary" disabled={busy !== ''} onClick={resetDemo}>
              Reset Demo &amp; Rebalance
            </button>
          </div>

          <div className="status-box" role="status">
            {message}
          </div>

          <div className="feed-list">
            {(nodes?.payments ?? []).length === 0 ? (
              <span className="helper-text">
                Live Fiber HTLC payments &amp; hold settlements from this cluster will appear here with real latency.
              </span>
            ) : (
              [...(nodes?.payments ?? [])].reverse().map((p, idx) => (
                <div key={`${p.payment?.payment_hash ?? p.at}-${idx}`} className="feed-item">
                  <div className="feed-left">
                    <strong>
                      {p.kind === 'hold-settle'
                        ? 'Hold Settled'
                        : p.kind === 'hold-cancel'
                          ? 'Hold Cancelled'
                          : 'Fiber HTLC'}{' '}
                      · {p.vendor} · {p.amount} CKB
                    </strong>
                    <code>{p.payment?.payment_hash?.slice(0, 22) ?? p.at}…</code>
                  </div>
                  <div className="feed-right">
                    {typeof p.latencyMs === 'number' && (
                      <span className="status-badge badge-sky" title="End-to-end payment round-trip">
                        {p.latencyMs}ms rt
                      </span>
                    )}
                    <span
                      className={`status-badge ${
                        p.payment?.status === 'Failed' || p.payment?.status === 'Cancelled'
                          ? 'badge-cancelled'
                          : 'badge-settled'
                      }`}
                    >
                      {p.payment?.status ?? 'Settled'}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </article>

        {/* Card 4: Live Pudge Testnet Channels & Explorer Links */}
        <article className="card">
          <div className="card-head">
            <h2>4. Pudge Testnet Verifiability</h2>
            <span className="card-tag">On-Chain Funding &amp; Ticket Proof</span>
          </div>
          <p className="helper-text" style={{ margin: 0 }}>
            Every channel funding cell and Event Pass minted by ZeroBreak is publicly auditable on Nervos Pudge Testnet Explorer:
          </p>
          <div className="feed-list">
            {topology?.ticket?.explorer_url && (
              <div className="feed-item">
                <div className="feed-left">
                  <strong>Event Pass · {topology.ticket.pass_metadata?.passId ?? 'CKB Cell'}</strong>
                  <code>{topology.ticket.tx_hash?.slice(0, 24)}…</code>
                </div>
                <a className="explorer-chip" href={topology.ticket.explorer_url} target="_blank" rel="noreferrer">
                  Explorer ↗
                </a>
              </div>
            )}
            {(topology?.topology?.channels ?? []).map((c) => (
              <div key={c.channel_id ?? c.peer} className="feed-item">
                <div className="feed-left">
                  <strong>
                    Hub ↔ {c.peer} · {c.state}
                  </strong>
                  <code>channel: {c.channel_id?.slice(0, 20)}…</code>
                </div>
                {c.explorer_url && (
                  <a className="explorer-chip" href={c.explorer_url} target="_blank" rel="noreferrer">
                    Funding Tx ↗
                  </a>
                )}
              </div>
            ))}
          </div>
        </article>

        {/* Card 5: Wide Live Fiber Node Inspector */}
        <article className="card card-wide">
          <div className="card-head">
            <h2>5. Live Fiber Node Inspector (3 Independent fnn Processes)</h2>
            <span className="card-tag">Polled every 3s from JSON-RPC</span>
          </div>
          <div className="node-grid">
            {(nodes?.nodes ?? []).map((n) => (
              <div key={n.name} className="node-card">
                <div className="node-head">
                  <strong>{n.name.toUpperCase()}</strong>
                  {n.status === 'error' || !n.node ? (
                    <span className="status-badge badge-failed">offline</span>
                  ) : (
                    <span className="status-badge badge-settled">v{n.node.version}</span>
                  )}
                </div>
                {n.status === 'error' || !n.node ? (
                  <span className="helper-text">RPC unreachable: {n.error ?? 'node offline'}</span>
                ) : (
                  <>
                    <code title={n.node.pubkey}>pubkey: {n.node.pubkey.slice(0, 18)}…</code>
                    {n.channels.channels.map((c) => (
                      <div key={c.channel_id} className="channel-row" title={c.channel_id}>
                        <div>
                          <strong>{channelStateLabel(c.state)}</strong> · id <code>{c.channel_id.slice(0, 12)}…</code>
                        </div>
                        <div>
                          local <strong>{formatCkb(c.local_balance)} CKB</strong> · remote{' '}
                          <strong>{formatCkb(c.remote_balance)} CKB</strong> · pending TLCs{' '}
                          <strong>{(c.pending_tlcs ?? []).length}</strong>
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            ))}
          </div>
        </article>
      </section>

      {showBoundaries && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Live vs Simulated Boundaries"
          onClick={() => setShowBoundaries(false)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-head">
              <h2>Live vs. Simulated Boundaries (Honesty Table)</h2>
              <button type="button" className="secondary" onClick={() => setShowBoundaries(false)}>
                Close
              </button>
            </div>
            <div className="boundary-section">
              <h3 style={{ color: 'var(--emerald)' }}>Verified Live on Pudge Testnet</h3>
              <ul>
                {(topology?.boundaries?.live ?? []).map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <div className="boundary-section">
              <h3 style={{ color: 'var(--sky)' }}>Observed / Explicit Trust Boundary</h3>
              <ul>
                {(topology?.boundaries?.observed ?? []).map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <div className="boundary-section">
              <h3 style={{ color: 'var(--amber)' }}>Simulated for 30s Judge Demo</h3>
              <ul>
                {(topology?.boundaries?.simulated ?? []).map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
