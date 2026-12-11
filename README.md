# ZeroBreak

> **Programmable Event Pass & Zero-Breakage Fiber Venue Tab**  
> Built for *Show Me the Use Case: Fiber Network Product Hackathon* (Nervos CKB, Dec 4–18, 2026).

### 🌐 Live Hosted Judge Demo (Zero Docker Required)
- **Live App (30-second Judge Tour on CKB Public Pudge Testnet):** [`https://homeserver.tail361061.ts.net:8443`](https://homeserver.tail361061.ts.net:8443)
- **Backed by:** 3 independent `FNN v0.9.0-rc7` nodes (`Venue Hub`, `Vendor 1`, `Vendor 2`) running 24/7 on CKB Public Pudge Testnet (`Fibt`).

## The Problem ("Breakage")
At festivals, conferences, night markets, and campus fairs, closed-loop cashless wristbands create three major pain points:
1. **Attendees lose 10–20% of loaded funds ("breakage")** to unspent balances, $3–$5 manual refund fees, minimum refund thresholds, and short claim windows.
2. **Independent food/merch stalls wait T+7 to T+21 days** for settlement while losing 5–10% to central event operators.
3. **Pre-orders & reusable cup/equipment deposits** lock funds with clunky refund flows when items sell out or are returned.

## How ZeroBreak Solves It (Powered by Fiber + CKB)
- **One Bounded Venue Tab:** Authorize a scoped spending session once (e.g., `40 CKB` for 6 hours) — tap to pay any stall with zero wallet pop-up fatigue.
- **Instant Independent Stall Settlement:** `Vendor 1` and `Vendor 2` run **independent Fiber (`fnn`) nodes** connected to the `Venue Hub`. Every tap routes a real off-chain Fiber HTLC in milliseconds.
- **Native Fiber Hold Invoices for Pickup & Deposits:** Lock funds in-flight (`Open → Received`) for skip-the-line pickup or cup deposits → vendor scans pickup QR (`settle_invoice`) OR cancels out-of-stock/returned-cup holds (`cancel_invoice`, automatically restoring attendee budget).
- **1-Tap Exit Refund:** Sweep exact remaining unspent balance back to the attendee's external Fiber invoice or CKB address with zero breakage.

---

## Live Official CKB Public Testnet (`Pudge`) Proof
Our 3-node `FNN v0.9.0-rc7` cluster and Event Pass cell are live on **CKB Public Pudge Testnet** (`https://testnet.ckb.dev/rpc`, currency `Fibt`), with publicly verifiable transactions:
- **On-Chain Event Pass (`ZB-MX9VAW1X`):** [`0x2ca78186...25c5a9`](https://pudge.explorer.nervos.org/transaction/0x2ca78186f6ca51c6b3b551cd69196af44843d183e8236fd1917a108cb825c5a9)
- **Hub ↔ Vendor 1 (`ChannelReady`, 901 CKB spendable):** [`0x82269918...43d6d0`](https://pudge.explorer.nervos.org/transaction/0x82269918d46aaaf16c08823a0ad6f2ccbef7579c04f9739122cf57b09c43d6d0)
- **Hub ↔ Vendor 2 (`ChannelReady`, 901 CKB spendable):** [`0x94649761...b0c7bf`](https://pudge.explorer.nervos.org/transaction/0x94649761d6f4697b309f41430ee29e09ba0e115bcdb5724a88285c8a6db0c7bf)

Full topology and protocol evidence:
- [docs/evidence/pudge-testnet-topology.json](docs/evidence/pudge-testnet-topology.json)
- [docs/evidence/gate1-fixtures.json](docs/evidence/gate1-fixtures.json) (live `FNN v0.9.0-rc7` RPC fixtures, CKB `blake2b-256` payment hash proof, Issue #931 received-state cancel proof, and fault-injection recovery)
- [docs/evidence/gate2-session.json](docs/evidence/gate2-session.json)
- [docs/evidence/gate3-ticket.json](docs/evidence/gate3-ticket.json)

---

## Architecture

For sequence diagrams, Fiber protocol findings (Issues #931 & #1717), API specs, and deployment architecture, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

- **`packages/fiber-rpc`**: Typed JSON-RPC client for `fnn` (`node_info`, `list_channels`, `new_invoice`, `get_invoice`, `settle_invoice`, `cancel_invoice`, `send_payment`, `get_payment`, CKB `blake2b-256` payment hash, and shannons conversion). Payment and hold-invoice waiting uses **traffic-aware adaptive backoff with in-flight coalescing** plus an embedded-style **IRQ wake-up hook** (`subscribe_store_changes` WebSocket `pubsub` is supported as an opt-in via `FNN_PUBSUB_ENABLED=1` with an automatic stall-detection watchdog, defaulting to `false` on `fnn v0.9.0-rc7` due to upstream Issue #1717 where `OutputPort` drops subscribers after >16 burst store changes).
- **`apps/hub-api`**: Fastify API managing scoped venue sessions, real Fiber payments, hold-invoice lock/settle/cancel with automatic budget restoration, Fiber invoice refund payout, session-scoped fault injection (note: calling `POST /api/demo/reset` without a `sessionId` clears demo faults globally while the UI passes `sessionId`), and off-chain reverse rebalancing.
- **`apps/web`**: Next.js Split-Screen Judge Tour UI (Attendee Pass, Vendor POS, Judge Controls, and Live Fiber Node Inspector).
- **`scripts/`**: Live Gate 1 verification (`scripts/spike/gate1-verify.ts`) and isolated Pudge Testnet 3-node bootstrapper (`scripts/topology/start-pudge-cluster.sh`).

---

## Quick Start (Local Dev)

```bash
npm install
npm test
npm run build
```

To run against the isolated CKB Pudge Testnet 3-node cluster (`:8400–:8402`):
```bash
./scripts/topology/start-pudge-cluster.sh
```

---

## Live vs. Simulated Boundaries (Honesty Table)

| Component | Status | Notes |
| :--- | :--- | :--- |
| **3 Independent Fiber Nodes (`Hub`, `V1`, `V2`)** | **Verified (Live)** | Real `FNN v0.9.0-rc7` processes on both `fiber-forge` and CKB Public Pudge Testnet. |
| **Regular Off-Chain HTLC Payments** | **Verified (Live)** | Real `send_payment` → `get_payment` (`Success`) with measured latency and balance deltas. |
| **Native Hold Invoice Settle & Received-State Cancel** | **Verified (Live)** | `Open → Received → Paid` and `Received → Cancelled` (TLC `RemoveAckConfirmed`, attendee budget restored). |
| **Scoped Attendee Session** | **Verified (Hub-enforced)** | Temporary event-duration Hub session custody (explicitly disclosed; improves on closed-loop RFID wristbands). |
| **Event Ticket Asset** | **Verified (Live on Pudge Testnet)** | Real CKB Pudge Testnet Event Pass cell (`ZB-MX9VAW1X`, verifiable on `pudge.explorer.nervos.org`); custom resale-cap script is Week-2 stretch (no "scalper-proof" claim). |
| **Route Failure Demo** | **Protocol + API Gate** | Protocol-level peer partition verified via `fiber-forge fault`; UI toggle uses deterministic API failure gate. |
