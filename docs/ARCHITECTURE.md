# ZeroBreak System Architecture & Design

> **Programmable Event Pass & Zero-Breakage Fiber Venue Tab**  
> Built on **Nervos CKB (Pudge Public Testnet)** and **Fiber Network (`FNN v0.9.0-rc7`)**.

---

## 1. Overview & Design Goals

Traditional event wristbands trap **10–20% of attendee funds ("breakage")** behind manual refund forms, `$3–$5` fees, minimum withdrawal thresholds, and short claim windows, while independent food and merch stalls wait **T+7 to T+21 days** for payout.

ZeroBreak eliminates closed-loop breakage by combining:
1. **L1 Event Pass Anchoring (CKB Pudge Testnet):** A public event pass cell (`ZB-MX9VAW1X`) deployed via `@ckb-ccc/core` so pass provenance is verifiable on `pudge.explorer.nervos.org`.
2. **Bounded L2 Venue Session (`apps/hub-api`):** Single upfront spending cap (`maxBudget`) and TTL (`expiresAt`, default 6h) so attendees tap once per item without signing a wallet prompt for every drink.
3. **Independent Fiber Vendor Nodes (`FNN v0.9.0-rc7`):** `Venue Hub`, `Vendor 1`, and `Vendor 2` operate independent Fiber nodes over funded `ChannelReady` channels (`Fibt`), settling payments off-chain in sub-second round-trips.
4. **Native Fiber Hold Invoices:** Lock attendee funds in-flight (`Open → Received`) for pickup pre-orders and refundable deposits; settle on scan (`settle_invoice`) or cancel (`cancel_invoice`) to automatically restore attendee budget.
5. **Zero-Breakage Exit Refund:** Sweep exact unspent session balance back to an attendee-supplied external `Fibt` Fiber invoice.

---

## 2. System Architecture & Live Topology

```mermaid
flowchart TD
    Browser["Attendee / Vendor / Judge Browser"]
    subgraph Web["apps/web (Next.js App Router :3001)"]
        UI["Split-Screen Judge Tour UI + PickupQr"]
        Proxy["Runtime Dynamic Proxy (/api/[...path] & /health)"]
    end
    subgraph HubApi["apps/hub-api (Fastify :8788)"]
        Sessions["Scoped Session & Fault Gate Engine"]
        Coord["Hold-Invoice Pickup/Deposit Coordinator"]
        Refund["Refund & Off-Chain Rebalance Engine"]
        RpcPkg["packages/fiber-rpc (Adaptive Backoff + IRQ Hook)"]
    end
    subgraph Fiber["3 Independent FNN v0.9.0-rc7 Nodes (Pudge Testnet / Fibt)"]
        HubNode["Venue Hub (RPC :8400 / P2P :8410)"]
        V1Node["Vendor 1 (RPC :8401 / P2P :8411)"]
        V2Node["Vendor 2 (RPC :8402 / P2P :8412)"]
    end
    subgraph CKB["CKB Public Pudge Testnet (L1)"]
        PassCell["Event Pass Cell (ZB-MX9VAW1X)"]
        ChanCells["Channel Funding Outpoints (901 CKB each)"]
    end

    Browser -->|HTTPS :8443 via Tailscale Funnel| UI
    UI --> Proxy
    Proxy -->|HUB_API_BASE| HubApi
    HubApi --> RpcPkg
    RpcPkg -->|JSON-RPC| HubNode
    RpcPkg -.->|Vendor invoice / get_invoice / settle / cancel| V1Node
    RpcPkg -.->|Vendor invoice / get_invoice / settle / cancel| V2Node
    HubNode <-->|ChannelReady Fiber HTLCs| V1Node
    HubNode <-->|ChannelReady Fiber HTLCs| V2Node
    HubNode --- ChanCells
    Browser -.->|Verify on Explorer| PassCell
```

### Live Pudge Testnet Topology (`docs/evidence/pudge-testnet-topology.json`, `docs/evidence/pudge-ticket.json`)

- **FNN Version:** `0.9.0-rc7` (commit `bc361aa`, `2026-07-02`)
- **CKB Testnet RPC:** `https://testnet.ckb.dev/rpc` (currency `Fibt`)

| Component | Role / Endpoint | Verifiable Identity / On-Chain Proof |
| :--- | :--- | :--- |
| **Venue Hub (`fnn`)** | RPC `127.0.0.1:8400`, P2P `:8410` | Pubkey `0316047f...101cba9`, Addr `ckt1qzda...cdskvu5` |
| **Vendor 1 (`fnn`)** | RPC `127.0.0.1:8401`, P2P `:8411` | Pubkey `034c6311...2186b6ea`, Addr `ckt1qzda...fgdkqhmw` |
| **Vendor 2 (`fnn`)** | RPC `127.0.0.1:8402`, P2P `:8412` | Pubkey `03251d50...d04001ad`, Addr `ckt1qzda...qqhzw8u9` |
| **Channel: Hub ↔ Vendor 1** | `ChannelReady` (`901 CKB` initial local balance) | [`0x82269918...43d6d0`](https://pudge.explorer.nervos.org/transaction/0x82269918d46aaaf16c08823a0ad6f2ccbef7579c04f9739122cf57b09c43d6d0) |
| **Channel: Hub ↔ Vendor 2** | `ChannelReady` (`901 CKB` initial local balance) | [`0x94649761...b0c7bf`](https://pudge.explorer.nervos.org/transaction/0x94649761d6f4697b309f41430ee29e09ba0e115bcdb5724a88285c8a6db0c7bf) |
| **Event Pass (`ZB-MX9VAW1X`)** | Standard CKB Event Pass Cell | [`0x2ca78186...25c5a9`](https://pudge.explorer.nervos.org/transaction/0x2ca78186f6ca51c6b3b551cd69196af44843d183e8236fd1917a108cb825c5a9) |

---

## 3. Repository & Monorepo Layout

```text
zerobreak/
├── packages/fiber-rpc/        # Typed FNN JSON-RPC client, CKB hashing, adaptive waiter + IRQ hook
├── apps/hub-api/              # Fastify API: sessions, holds, refunds, fault gate, node telemetry
├── apps/web/                  # Next.js App Router UI, PickupQr SVG component, dynamic /api proxy
├── scripts/
│   ├── spike/                 # Gate 1–3 verification scripts (gate1-verify.ts, etc.)
│   ├── testnet/               # CKB Pudge Event Pass minter (@ckb-ccc/core)
│   ├── topology/              # Node setup & Pudge 3-node cluster bootstrapper
│   └── deploy/                # Tailscale Funnel public HTTPS exposure helper
└── docs/
    ├── ARCHITECTURE.md        # This document
    ├── MARKET_AND_GTM.md      # Target beachhead & validation log
    └── evidence/              # Recorded live RPC fixtures, Pudge topology & ticket tx proofs
```

---

## 4. Core Protocol Flows

### 4.1 Regular Instant Stall Payment

```mermaid
sequenceDiagram
    participant U as Attendee UI
    participant H as hub-api (:8788)
    participant HN as Hub fnn (:8400)
    participant VN as Vendor fnn (:8401/:8402)

    U->>H: POST /api/vendors/:vendor/invoice {amount}
    H->>VN: new_invoice {amount (shannons hex), currency}
    VN-->>H: invoice_address
    U->>H: POST /api/pay {sessionId, vendor, amount, invoice}
    H->>H: authorizeSpend(sessionId, amount)
    H->>HN: send_payment {invoice}
    HN-->>H: {status: "Created", payment_hash}
    H->>HN: waitForPayment(payment_hash) (adaptive backoff + IRQ)
    HN->>VN: Fiber HTLC settles off-chain
    HN-->>H: {status: "Success"}
    Note over H: Rolls back session.spent on Failed or RPC error
    H-->>U: 200 {session, vendor, payment, latencyMs}
```

### 4.2 Native Fiber Hold Invoice (Skip-the-Line Pickup / Cup Deposit)

```mermaid
sequenceDiagram
    participant U as Attendee / Vendor UI
    participant H as hub-api (:8788)
    participant HN as Hub fnn (:8400)
    participant VN as Vendor fnn (:8401/:8402)

    U->>H: POST /api/holds {sessionId, vendor, amount}
    H->>H: preimage = randomBytes(32), paymentHash = ckbHash256(preimage)
    H->>H: Reserve session.spent += amount
    H->>VN: new_invoice {amount, currency, payment_hash} (no preimage)
    H-->>U: 201 {hold, invoice, session}

    U->>H: POST /api/holds/:id/lock
    H->>VN: get_invoice(paymentHash) == Open
    H->>HN: send_payment {invoice_address}
    H->>VN: waitForInvoiceLock(paymentHash) -> status "Received"
    H-->>U: 200 {hold, payment, invoice, latencyMs}

    alt Order Picked Up
        U->>H: POST /api/holds/:id/settle
        H->>VN: settle_invoice {payment_hash, payment_preimage}
        H-->>U: 200 {hold: settled}
    else Sold Out or Cup Returned
        U->>H: POST /api/holds/:id/cancel
        H->>VN: cancel_invoice {payment_hash}
        H->>H: Restore session.spent -= hold.amount
        H-->>U: 200 {hold: cancelled, session}
    end
```

### 4.3 Zero-Breakage Exit Refund & Off-Chain Demo Reset

- **Exit Refund (`POST /api/refund`):** Validates `sessionId` and calculates `remainingBalance = maxBudget - spent`. When `invoice` is omitted (address-only / preflight check), it returns `{ ok: true, amount, destination, note }` without modifying `session.spent`. When a live `Fibt` Fiber invoice is supplied, it parses it via `parse_invoice`, enforces `BigInt(invoice.amount) <= BigInt(Math.floor(remainingBalance * 100_000_000))` (returning `409 REFUND_EXCEEDS_BALANCE` otherwise), pays via `hub.sendPayment` + `hub.waitForPayment`, and marks the tab fully swept (`session.spent = session.maxBudget`).
- **Demo Reset (`POST /api/demo/reset`):** Clears faults (scoped to `sessionId` if provided, or global if omitted), cancels lingering pending holds (restoring their reserved budgets), and runs best-effort **Vendor → Hub reverse payments** using each vendor's measured `local_balance` minus a `1 CKB` (`100_000_000n` shannons) reserve, capped at `100 CKB` (`10_000_000_000n` shannons) per vendor per reset.

---

## 5. Fiber Protocol Engineering & Empirical Findings (`FNN v0.9.0-rc7`)

1. **CKB `blake2b-256` Payment Hash (`ckbHash256`):**
   - `FNN` validates preimages against CKB's personalized blake2b-256 hash (`'ckb-default-hash'` personalization), not SHA-256. `packages/fiber-rpc/src/client.ts` computes this directly via `blakejs`.
2. **Shannons & Environment Currency Encoding:**
   - All RPC invoice/channel amounts use hex-encoded shannons (`1 CKB = 10^8 shannons = 0x5f5e100`) via `ckbToShannonsHex` / `shannonsToCkb`.
   - `currencyForEnvironment()` selects `Fibt` when `ENV=pudge-testnet` and `Fibd` for `local-forge`.
3. **Upstream Issue #931 (`cancel_invoice` in `Received` State):**
   - Tested live against `FNN v0.9.0-rc7` (`docs/evidence/gate1-fixtures.json`, check `received-cancel-zero-breakage`).
   - Calling `cancel_invoice` while an invoice is in `Received` state transitions the vendor invoice to `Cancelled`, settles Hub `get_payment` to `Failed`, moves the probe TLC to `RemoveAckConfirmed` (excluded from `received_tlc_balance`), and keeps the channel in `ChannelReady`. TLC clearing is handled off-chain over P2P without blocking on L1 confirmations.
4. **Traffic-Aware Adaptive Backoff, Coalescing & Interrupt Hook (Upstream Issue #1717):**
   - Because `send_payment` is asynchronous (`Created` → poll `get_payment`), fixed `1000ms` polling artificially inflated UI round-trip readings to `~1015ms`.
   - `FnnClient.waitUntilResolved` replaces fixed polling with:
     - **Exponential Adaptive Backoff:** Starts at `initialDelayMs = 25ms` (`backoffFactor = 2`, cap `maxDelayMs = 1000ms`, `±15%` jitter) and scales delays dynamically by `loadScale = min(4, 1 + max(0, activeWaiters - 2) * 0.25)` under concurrent load.
     - **In-Flight Request Coalescing:** Concurrent waiters for the same `payment_hash` share a single promise (`pendingPaymentPolls` / `pendingInvoicePolls`) unless an individual `AbortSignal` is supplied.
     - **Embedded-Style Interrupt Wake-Up (`notifyInterrupt(paymentHash)`):** Wakes waiting promises immediately (including a bounded `recentIrqHashes` cache for interrupts that arrive just before awaiting).
     - **Opt-In WebSocket `pubsub` Guard (`FNN_PUBSUB_ENABLED=1`):** Inspection of `.bin/fnn` (`v0.9.0-rc7`, commit `bc361aa`) confirmed upstream `subscribe_store_changes` uses a `16`-slot `ractor::OutputPort<StoreChange>` that drops subscribers permanently on `RecvError::Lagged` under burst concurrency (Issue #1717). Therefore `enablePubSub` defaults to `false`, and when enabled includes a missed-IRQ watchdog that degrades back to adaptive polling cleanly if 2+ settlements resolve without an interrupt event.
   - **Measured Live Public HTTPS Latency Improvement:** Regular pay dropped from `~1015ms` to **`212–223ms`**; hold lock (`Open → Received`) dropped from `~1000ms+` to **`92ms`**.

---

## 6. Hub API Surface & Error Contract (`apps/hub-api`)

### Endpoints

| Method & Path | Purpose |
| :--- | :--- |
| `GET /health` | Service metadata, active `ENV`, currency (`Fibt`/`Fibd`), wait strategy, pubsub opt-in flag |
| `GET /api/topology` | Live node probe summary (`runtimeHealth`), Pudge topology & ticket proof JSON, honesty boundaries |
| `GET /api/nodes/live` | Per-node status (`ok`/`error`), `node_info`, `list_channels`, recent 20 payments, fault state |
| `GET /api/holds` | List active/settled/cancelled holds |
| `POST /api/sessions` | Authorize a new scoped tab (`maxBudget` default `40`, `ttlMs` default `6h`) |
| `POST /api/sessions/:id/revoke` | Immediately revoke an active session |
| `POST /api/vendors/:vendor/invoice` | Generate a real `Fibt`/`Fibd` invoice on `vendor1` or `vendor2` |
| `POST /api/pay` | Authorize spend, route real Fiber payment from Hub, roll back budget on failure |
| `POST /api/holds` | Reserve session budget, compute `ckbHash256` payment hash, create hold invoice |
| `POST /api/holds/:id/lock` | Route Hub HTLC to lock hold invoice (`Open → Received`); release reservation on error/fault |
| `POST /api/holds/:id/settle` | Reveal `preimage` to `settle_invoice` on vendor node |
| `POST /api/holds/:id/cancel` | Call `cancel_invoice` on vendor node and restore `session.spent` |
| `POST /api/refund` | Return preflight remaining balance if `invoice` omitted, or pay external `Fibt` invoice up to `remainingBalance` and zero balance |
| `POST /api/demo/fault` | Toggle deterministic route-failure gate (session-scoped when `sessionId` is supplied) |
| `POST /api/demo/reset` | Clear faults, cancel pending holds, and perform Vendor → Hub off-chain reverse rebalances |

### Resilience & Error Handling

- **Empty-Body Tolerant JSON Parser:** Body-less `POST` routes default to `{}` while malformed JSON returns `400 INVALID_JSON`.
- **Deterministic HTTP Mapping:** `HttpError` maps validation issues (`400`), missing sessions/holds (`404`), budget/state/refund conflicts (`409`), and fault/upstream unreachability (`503`). `FnnRpcError` maps invoice state conflicts to `409` and bad Fiber parameters to `400`, with `502` fallback.
- **Isolated Telemetry:** `probeNodes()` uses `Promise.allSettled` with a `3000ms` timeout per node (`10_000ms` default `FnnClient` RPC timeout) so one offline node degrades telemetry rather than crashing `/api/nodes/live`.
- **Session-Scoped Fault Isolation:** Fault injection tracks `faultedSessions` per `sessionId` so concurrent testers do not break each other's demos.

---

## 7. Security, Custody Model & Honest Boundaries

- **Session Custody Disclosure:** Because attendees authorize a venue tab once at entry rather than signing every tap, the Hub holds temporary, session-bounded payment authority (`maxBudget`, `expiresAt`, `revoked`) during the event. This trade-off is disclosed directly in the UI Honesty Drawer and `/api/topology`, and materially improves on closed-loop RFID wristbands through real-time independent vendor settlement and zero-breakage exit refunds.
- **Event Pass Scope:** The live Pudge Event Pass (`ZB-MX9VAW1X`) uses a standard CKB cell for MVP verification; custom on-chain resale-cap type scripts remain future work (no "scalper-proof" claim is made).
- **Secrets Isolation:** Node keys and the organizer testnet key reside exclusively in gitignored `.testnet-data/`.

---

## 8. Deployment & Operations

- **Persistent Node & App Services (`systemd --user`, lingering enabled):**
  - `zerobreak-fnn-hub.service` (`:8400` RPC / `:8410` P2P)
  - `zerobreak-fnn-vendor1.service` (`:8401` RPC / `:8411` P2P)
  - `zerobreak-fnn-vendor2.service` (`:8402` RPC / `:8412` P2P)
  - `zerobreak-hub-api.service` (`:8788`, `ENV=pudge-testnet`)
  - `zerobreak-web.service` (`:3001`, `HUB_API_BASE=http://127.0.0.1:8788`)
- **Runtime Proxy & UI Persistence (`apps/web`):** Dynamic App Router handlers (`/api/[...path]/route.ts` and `/health/route.ts` with `force-dynamic` and `cache: 'no-store'`) resolve `HUB_API_BASE` at request time rather than baking upstream URLs at build time. Client-side UI (`apps/web/src/app/page.tsx`) persists active tab state and 5-step Judge Tour progress (`session`, `holds`, `paidStall`, `testedHoldFlow`, `testedFault`, `testedRefund`) in browser `sessionStorage` (`zerobreak_demo_state_v1`) so accidental refreshes preserve the active demo tab.
- **Public HTTPS Hosting:** Exposed via Tailscale Funnel (`scripts/deploy/expose-public.sh`, `:8443 → http://127.0.0.1:3001`) at [`https://homeserver.tail361061.ts.net:8443`](https://homeserver.tail361061.ts.net:8443).
