'use client'
import { useCallback, useEffect, useState } from 'react'

type Session = { id: string; maxBudget: number; spent: number; revoked?: boolean }
type Hold = { id: string; status: string; amount: number; vendor: string }
type Topology = { environment: string; currency: string; topology?: { channels?: Array<{ peer: string; state: string; channel_id?: string; explorer_url?: string }> }; ticket?: { explorer_url?: string; status?: string }; boundaries?: { live: string[]; observed: string[]; simulated: string[] } }
type Nodes = { nodes: Array<{ name: string; node: { pubkey: string; version: string }; channels: { channels: Array<{ channel_id: string; state: { state_name: string }; local_balance: string; remote_balance: string; pending_tlcs: unknown[] }> } }>; payments: unknown[]; faultInjected: boolean }

export default function Home() {
  const [session, setSession] = useState<Session>()
  const [holds, setHolds] = useState<Hold[]>([])
  const [nodes, setNodes] = useState<Nodes>()
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('Ready. Start the judge tour from the Attendee Pass.')
  const [environment, setEnvironment] = useState('unknown')
  const [topology, setTopology] = useState<Topology>()
  const [refundDestination, setRefundDestination] = useState('')
  const [showBoundaries, setShowBoundaries] = useState(false)
  const [walletMessage, setWalletMessage] = useState('Demo mode — wallet optional')

  const api = useCallback(async (path: string, body?: unknown) => {
    const r = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })
    const j = await r.json()
    if (!r.ok) throw new Error(`${r.status}: ${j.error ?? j.message ?? 'request failed'}`)
    return j
  }, [])

  const act = useCallback(async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setMessage(`Running ${label}…`)
    try { await fn(); setMessage(`${label} complete.`) } catch (e) { setMessage(`${label} failed — ${e instanceof Error ? e.message : String(e)}`) }
    setBusy('')
  }, [])

  const start = () => act('Authorize $40 venue tab', async () => {
    const j = await api('/sessions', { maxBudget: 40 })
    setSession({ id: j.id, maxBudget: j.maxBudget, spent: 0 })
  })

  const payVendor = async (vendor: string) => {
    if (!session) return
    // Vendor POS issues a real Fiber invoice, then the scoped session routes Hub → vendor.
    const inv = await api(`/vendors/${vendor}/invoice`, { amount: 5, description: 'ZeroBreak stall charge' })
    const j = await api('/pay', { sessionId: session.id, amount: 5, vendor, invoice: inv.invoice_address })
    setSession({ ...session, spent: j.session.spent })
    setMessage(`Paid ${vendor} — live Fiber payment ${String(j.payment.status ?? j.payment.payment_hash ?? '')} recorded.`)
  }

  const createHold = async () => {
    if (!session) return
    const j = await api('/holds', { amount: 5, vendor: 'vendor2', sessionId: session.id, description: 'refundable cup deposit' })
    setHolds((h) => [...h, j.hold])
    if (j.session) setSession(j.session)
    // Dedicated hold lock: send_payment is async and intentionally does not wait for Success.
    const locked = await api(`/holds/${j.hold.id}/lock`)
    setHolds((h) => h.map((i) => (i.id === j.hold.id ? { ...i, status: locked.invoice.status } : i)))
  }

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/nodes/live')
      setNodes(await r.json() as Nodes)
    } catch {
      setMessage('Live inspector unavailable — is hub-api running?')
    }
  }, [])

  useEffect(() => {
    fetch('/health').then((r) => r.json()).then((j) => setEnvironment(j.environment ?? 'unknown')).catch(() => setEnvironment('unavailable'))
    fetch('/api/topology').then((r) => r.json()).then(setTopology).catch(() => undefined)
    refresh()
    const t = setInterval(refresh, 3000)
    return () => clearInterval(t)
  }, [refresh])

  const pct = session ? Math.min(100, (session.spent / session.maxBudget) * 100) : 0

  return (
    <main>
      <header>
        <p className="eyebrow">ZEROBREAK · LIVE FIBER VENUE</p>
        <h1>Zero-breakage venue pass.</h1>
        <p>One bounded event tab across independent Fiber vendor nodes, with refundable holds, visible failure recovery, and a real 1-tap unspent refund.</p>
      </header>

      <section className="grid">
        <article>
          <h2>Attendee Pass</h2>
          <div className="ticket"><span>{environment.toUpperCase()} · {topology?.currency ?? 'Fibt'} · EVENT PASS</span><strong>Night Market Demo</strong><em>Refundable venue credit — no trapped balance</em>{topology?.ticket?.explorer_url && <a href={topology.ticket.explorer_url} target="_blank" rel="noreferrer">Verify Ticket on CKB Explorer ↗</a>}</div>
          <button disabled={busy !== '' || Boolean(session)} onClick={start}>Authorize $40 venue tab</button><button className="secondary" onClick={() => setWalletMessage('Optional wallet binding: paste a testnet address or connect JoyID/CCC in the public-testnet deployment.')}>Connect JoyID / CKB Wallet</button><small className="muted">{walletMessage}</small>
          {session && (
            <>
              <div className="meter"><span style={{ width: `${pct}%` }} /></div>
              <p>${session.spent} of ${session.maxBudget} spent · ${session.maxBudget - session.spent} refundable</p>
              <div className="actions">
                <button disabled={busy !== ''} onClick={() => act('Pay Vendor 1 · $5', () => payVendor('vendor1'))}>Pay Vendor 1 · $5</button>
                <button disabled={busy !== ''} onClick={() => act('Pay Vendor 2 · $5', () => payVendor('vendor2'))}>Pay Vendor 2 · $5</button>
              </div>
              <button disabled={busy !== ''} onClick={() => act('Create refundable hold · $5', createHold)}>Create refundable hold · $5</button>
              <input className="refund-input" value={refundDestination} onChange={(e) => setRefundDestination(e.target.value)} placeholder="Optional Fibt invoice or ckt1…" aria-label="Refund destination" />
              <button className="secondary" disabled={busy !== ''} onClick={() => act('1-Tap Refund', async () => {
                const j = await api('/refund', { sessionId: session.id, invoice: refundDestination.startsWith('fib') ? refundDestination : undefined, destination: refundDestination.startsWith('ckt1') ? refundDestination : undefined })
                setMessage(`${j.paid ? 'Refund paid' : 'Refund recorded'}: ${j.amount} CKB (destination: ${j.destination}).`)
              })}>1-Tap Refund</button>
            </>
          )}
        </article>

        <article>
          <h2>Vendor POS</h2>
          {holds.length === 0 && <p className="muted">No active holds. Create one from the Attendee Pass, then settle on pickup or cancel if sold out.</p>}
          {holds.map((h) => (
            <div className="hold" key={h.id}>
              <div><b>Hold · ${h.amount} · {h.vendor}</b><span>{h.status}</span></div>
              <div className="actions">
                <button disabled={busy !== ''} onClick={() => act(`Settle hold ${h.id.slice(0, 8)} (pickup QR)`, async () => {
                  const j = await api(`/holds/${h.id}/settle`)
                  if (j.session) setSession(j.session)
                  setHolds((x) => x.map((i) => (i.id === h.id ? { ...i, status: 'settled' } : i)))
                  void j
                })}>Settle Pickup</button>
                <button disabled={busy !== ''} onClick={() => act(`Cancel hold ${h.id.slice(0, 8)} (sold out)`, async () => {
                  const j = await api(`/holds/${h.id}/cancel`)
                  if (j.session) setSession(j.session)
                  setHolds((x) => x.map((i) => (i.id === h.id ? { ...i, status: 'cancelled' } : i)))
                  void j
                })}>Cancel Hold</button>
              </div>
            </div>
          ))}
        </article>

        <article>
          <h2>Judge Controls</h2>
          <div className="actions">
            <button disabled={busy !== ''} onClick={() => act('Inject Route Failure', async () => {
              await api('/demo/fault', { enabled: true })
              setMessage('Fault injected: /api/pay returns 503 until reset. (Protocol-level isolation: fiber-forge fault peer-partition.)')
            })}>Inject Route Failure</button>
            <button disabled={busy !== ''} onClick={() => act('Reset Demo', async () => {
              await api('/demo/reset')
              setMessage('API fault cleared. Live topology reset is driven by fiber-forge off-chain rebalance — see docs/evidence.')
            })}>Reset Demo</button>
          </div>
          <p className="status">{message}</p>
          <button className="secondary" onClick={() => setShowBoundaries((v) => !v)}>Live vs. simulated boundaries</button>
          {showBoundaries && <div className="boundaries"><b>Live</b><ul>{topology?.boundaries?.live.map((x) => <li key={x}>{x}</li>)}</ul><b>Observed</b><ul>{topology?.boundaries?.observed.map((x) => <li key={x}>{x}</li>)}</ul><b>Simulated</b><ul>{topology?.boundaries?.simulated.map((x) => <li key={x}>{x}</li>)}</ul></div>}
        </article>

        <article>
          <h2>Pudge channels</h2>
          <div className="links">{topology?.topology?.channels?.map((c) => <a key={c.channel_id ?? c.peer} href={c.explorer_url} target="_blank" rel="noreferrer">{c.peer} · {c.state} ↗</a>)}</div>
        </article>

        <article>
          <h2>Live Fiber Node Inspector</h2>
          <div className="inspector">
            {nodes?.nodes.map((n) => (
              <div key={n.name} className="node">
                <b>{n.name}</b>
                <code title={n.node.pubkey}>{n.node.pubkey?.slice(0, 10)}…</code>
                {n.channels.channels.map((c) => (
                  <span key={c.channel_id} title={c.channel_id}>
                    {String(c.state?.state_name ?? c.state)} · local {(Number(BigInt(c.local_balance ?? '0x0')) / 1e8).toFixed(2)} CKB · pending {c.pending_tlcs.length}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </article>
      </section>
    </main>
  )
}
