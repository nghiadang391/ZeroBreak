# ZeroBreak — Execution & Implementation Plan

## Goal Description

Build and ship **ZeroBreak** (*"Programmable Event Pass & Zero-Breakage Fiber Venue Tab"*), formerly codenamed `GateFiber`, to win **at least 3rd prize ($3,000+)** in the **Show Me the Use Case: Fiber Network Product Hackathon** (Build sprint: **Dec 4 – Dec 18, 2026, 23:59 UTC**).

ZeroBreak eliminates the **10–20% trapped wristband balance ("breakage")**, **$3–$5 refund fees**, and **T+14 vendor payout delays** at festivals, conferences, and night markets by combining:
1. A **CKB Testnet Event Pass** (Spore DOB, with optional programmable resale price cap & organizer royalty).
2. A **bounded venue spending session** (authorize e.g. `$40 for 6h` once — zero wallet pop-ups at the bar).
3. **Real off-chain Fiber HTLC routing** from the `Venue Hub` `fnn` node to **independent `Vendor 1` and `Vendor 2` `fnn` nodes** for sub-second vendor settlement.
4. **Native Fiber Hold Invoices** (`new_invoice` with `payment_hash` → `settle_invoice` / `cancel_invoice`) for **skip-the-line pickup pre-orders & refundable cup/equipment deposits**.
5. **Deliberate failure & recovery demo** + **1-tap zero-fee unspent balance refund** at exit.

---

## User Review Required

> [!IMPORTANT]
> **No further agent debate with Claude is needed** — the product concept, technical gates, fallback ladder, and honesty rules are locked. Before we start executing **Gate 1** and scaffolding code, only the **4 operational decisions** in **Open Questions** below need your confirmation.

> [!WARNING]
> **Local Toolchain Findings (Verified on Machine):**
> - Available: `node v24.22.3`, `npm`, `docker`, `git`, `15 GiB RAM` (`11 GiB free`), `408 GiB free disk`.
> - Missing: `fnn` binary and `rustc`/`cargo`.
> - **Plan impact:** In Gate 1 we will download and pin the official Linux `fnn` release binary from `nervosnetwork/fiber` (and optionally test `@truthixify/fiber-forge` via `npx`). We will delay installing `rustup` until Gate 3 (or use `@spore-sdk/core` / `ckb-js-vm` TypeScript scripts so Rust never blocks Week 1).

---

## Locked Operational Decisions

- **Network Strategy (Best of Both Worlds, Zero Mixing):**
  - **Live Judge Deployment = 100% Official CKB Public Testnet (`Pudge`, `https://testnet.ckb.dev` — verified reachable):** All 3 live `fnn` nodes (`Venue Hub`, `Vendor 1`, `Vendor 2`) and the Spore/CKB Event Ticket live on **CKB Public Testnet** (lightweight RPC mode, zero 100GB chain sync needed). Judges get clickable `pudge.explorer.nervos.org` verification for both tickets and Fiber channel funding cells, plus optional real **JoyID Passkey** login alongside 1-click Demo Tour Mode. Demo resets run in `<1s` via off-chain reverse rebalancing (`Vendor → Hub`).
  - **Local Dev & Chaos Testing = `fiber-forge v0.4.1`:** Used strictly for disposable `<60s` local test suites and risky edge-case tests (like Issue #931 `cancel_invoice` in `Received` state) so we never brick our live Public Testnet channels. Switching between `local-forge` and `pudge-testnet` is a single `.env` RPC toggle.
- **Hosting:** Run the 3 Public Testnet `fnn` nodes + `hub-api` 24/7 on **this Ubuntu homeserver** (`15 GiB RAM / 408 GiB free`), exposed securely over HTTPS via **Cloudflare Tunnel (`cloudflared`)**, paired with Vercel (or the same tunnel) for the Next.js UI.
- **Workspace & Repo:** Create a brand-new standalone repository at `/home/nghiadang/zerobreak` published as a **public GitHub repo**. **Do NOT touch, move, or modify anything inside `/home/nghiadang/dan_gian_quy_van_3/`.**
- **Team Structure:** **Solo builder** — keep architecture tight, automated, and self-healing so one person finishes with days to spare for video & GTM polish.

---

## Ready for Approval

> [!IMPORTANT]
> All 4 setup decisions are now resolved. Once you reply to approve this plan, we will immediately create `/home/nghiadang/zerobreak` and execute **Gate 1**.

---

## Proposed Architecture & File Structure

```mermaid
flowchart TD
    subgraph UI["Hosted Next.js Web App (Judge Tour + Mobile Pass)"]
        Pass["Attendee Pass Tab (Budget Meter + 1-Tap Refund)"]
        Stalls["Live Vendor 1 & Vendor 2 POS Views"]
        Org["Organizer Console & Live Node Inspector"]
    end

    subgraph Backend["ZeroBreak Hub Backend (TypeScript / Fastify)"]
        Policy["Scoped Session Policy Engine (or Clasp SDK)"]
        Coord["Hold-Invoice Pickup/Deposit Coordinator"]
        Reset["<1s Off-Chain Rebalance & Fault Injector"]
    end

    subgraph Fiber["3 Independent Fiber Nodes (fnn JSON-RPC)"]
        HubNode["fnn #1: Venue Hub"]
        V1Node["fnn #2: Vendor 1 (Coffee Stall)"]
        V2Node["fnn #3: Vendor 2 (Merch / Cup Deposit)"]
    end

    subgraph L1["CKB Pudge Testnet (L1)"]
        Ticket["Event Ticket Cell (Spore DOB / Price-Cap Script)"]
        RefundAddr["Attendee External CKB / Fiber Refund Endpoint"]
    end

    UI --> Backend
    Backend --> HubNode
    Backend -. "Vendor POS Read/Settle/Cancel" .-> V1Node
    Backend -. "Vendor POS Read/Settle/Cancel" .-> V2Node
    HubNode == "Real Fiber HTLCs (CKB / Demo UDT)" ==> V1Node
    HubNode == "Real Fiber HTLCs (Hold Invoices)" ==> V2Node
    UI --> Ticket
    HubNode --> RefundAddr
```

---

## Proposed Changes

### Component 1: Workspace Bootstrap & Rebrand (`GateFiber` → `ZeroBreak`)

Create a clean standalone project root at `/home/nghiadang/zerobreak` so novel files in `/home/nghiadang/dan_gian_quy_van_3` remain untouched.

#### [NEW] [package.json](file:///home/nghiadang/zerobreak/package.json)
Initialize TypeScript monorepo (`npm workspaces`: `packages/fiber-rpc`, `apps/hub-api`, `apps/web`) pinned to Node `v24`.

#### [NEW] [FINAL_PLAN.md](file:///home/nghiadang/zerobreak/docs/FINAL_PLAN.md)
Consolidate and rebrand [gatefiber_final_plan.md](file:///home/nghiadang/dan_gian_quy_van_3/gatefiber_final_plan.md) and [gatefiber_joint_review_plan.md](file:///home/nghiadang/dan_gian_quy_van_3/gatefiber_joint_review_plan.md) under the **ZeroBreak** name, preserving the Honesty Table, Fallback Ladder, and Gate 1–3 checklists.

---

### Component 2: Pre-Dec-4 Technical Spike (`Gate 1 → Gate 2 → Gate 3`)

Execute and record raw JSON-RPC fixtures before writing UI code.

#### [NEW] [setup-nodes.sh](file:///home/nghiadang/zerobreak/scripts/topology/setup-nodes.sh)
Downloads and pins a specific `nervosnetwork/fiber` Linux `fnn` binary into `/home/nghiadang/zerobreak/.bin/fnn`, generates isolated configs/ports for `hub` (`8227`), `vendor1` (`8228`), and `vendor2` (`8229`), connects peers, and opens pre-funded channels.

#### [NEW] [gate1-verify.ts](file:///home/nghiadang/zerobreak/scripts/spike/gate1-verify.ts)
Automated Gate 1 verification script that executes and logs exact JSON-RPC payloads to `docs/evidence/gate1-fixtures.json`:
1. Regular off-chain payments (`Hub → Vendor 1`, `Hub → Vendor 2`) verifying independent node balance deltas.
2. Hold-invoice creation (`new_invoice` with SHA-256 `payment_hash`, omitting `payment_preimage`).
3. Payer HTLC lock (`get_invoice` status `Open → Received`) followed by `settle_invoice(payment_hash, payment_preimage)` → status `Paid`.
4. **Upstream Issue #931 check:** Lock a second hold invoice into `Received` state, call `cancel_invoice(payment_hash)`, and assert `list_channels` shows `pending_tlcs.length === 0` (activating the short-expiry or settle-plus-reverse-refund fallback if non-zero).
5. Deterministic route-failure test (peer disconnect / over-capacity payment) + `<1s` off-chain rebalance reset (`Vendor 1 → Hub`, `Vendor 2 → Hub`).

#### [NEW] [gate2-session-check.ts](file:///home/nghiadang/zerobreak/scripts/spike/gate2-session-check.ts)
2-hour time-boxed evaluation of Clasp (`@useclasp/react` / gateway if publicly installable and stable) vs. our clean signed Hub-enforced scoped session token (`max_budget`, `expires_at`, `revoked`, per-tx cap).

#### [NEW] [gate3-ticket-check.ts](file:///home/nghiadang/zerobreak/scripts/spike/gate3-ticket-check.ts)
3-hour time-boxed CKB Testnet ticket verification using `@ckb-ccc/core` + `@spore-sdk/core` (testing custom resale-cap script feasibility vs. locking standard Spore DOB for Week 1 MVP).

---

### Component 3: Typed Fiber Client & Hub Backend (`Week 1 Core: Dec 4–10`)

#### [NEW] [client.ts](file:///home/nghiadang/zerobreak/packages/fiber-rpc/src/client.ts)
Zero-dependency typed JSON-RPC wrapper around `fnn` methods (`node_info`, `list_channels`, `new_invoice`, `parse_invoice`, `get_invoice`, `settle_invoice`, `cancel_invoice`, `send_payment`, `disconnect_peer`, `connect_peer`).

#### [NEW] [server.ts](file:///home/nghiadang/zerobreak/apps/hub-api/src/server.ts)
Backend service coordinating:
- **Scoped Venue Tab Sessions:** Issue, meter, cap-enforce, and 1-click revoke attendee spending budgets.
- **Instant Stall Payments:** Route real Fiber HTLCs from `Hub` to `Vendor 1` or `Vendor 2`, returning real payment hashes, node pubkeys, and measured ms latency.
- **Hold-Invoice Pre-Order / Deposit State Machine:** Generate `preimage` at pickup QR scan (`settle_invoice`) or cancel out-of-stock/returned-cup holds (`cancel_invoice` or safe fallback).
- **1-Tap Exit Refund:** Sweep exact remaining unspent balance to an external CKB address or standard Fiber invoice.
- **Judge Reset & Fault Injection Endpoints:** Deterministic `<1s` channel rebalance + toggleable Vendor 2 offline/route-failure mode for judges.

---

### Component 4: Consumer-Grade Web App + "Judge Tour Mode" (`Dec 7–14`)

#### [NEW] [page.tsx](file:///home/nghiadang/zerobreak/apps/web/src/app/page.tsx)
Mobile-first consumer pass + **Split-Screen Judge Tour Mode** (no hex/shannons in consumer view, collapsible **"Live Fiber Node Proof Drawer"** showing real `fnn` channel balances, payment hashes, and TLC counts moving in real time across `Hub`, `Vendor 1`, and `Vendor 2`):
1. **Attendee Mobile Pass:** Event ticket badge (with CKB Explorer link), `$40` session budget bar, 1-tap stall checkout, active pickup QR / cup deposit status (`Pending Hold` → `Settled` / `Cancelled`), and **1-Tap Instant Refund** button.
2. **Vendor 1 & Vendor 2 Live POS:** Create instant charge or hold-invoice deposit, scan pickup QR to settle, or tap "Sold Out / Cancel Hold" to unlock attendee funds.
3. **Judge Control Bar:** 1-click *"Inject Route Failure"*, *"Reset Demo Balances (<1s)"*, and *"Live vs. Simulated Boundary"* modal.

---

### Component 5: Non-Code Hackathon & VC Deliverables (`Parallel Track: Dec 2–18`)

> [!TIP]
> Because **BRI Ventures** and **MDI Ventures** advise/judge alongside Fiber engineers, non-code deliverables carry major weight in CKBoost scoring.

#### [NEW] [MARKET_AND_GTM.md](file:///home/nghiadang/zerobreak/docs/MARKET_AND_GTM.md)
- **User Interview Log (Dec 2–10):** Template + real quotes/fee numbers from 5–10 event attendees, booth vendors, or indie organizers (documenting 10–20% RFID breakage, $3–$5 refund fees, and T+14 vendor settlement).
- **SEA GTM & Unit Economics:** Beachhead strategy starting with **CKB Off-Chain meetups, university night markets, and indie Web3/tech side-events (Vietnam / Indonesia)** → charging **0.5% venue settlement fee + $0.25/pass** vs. **8–15% closed-loop RFID incumbents**.
- **Honesty & Trust-Boundary Matrix:** Explicit `Verified / Observed / Assumed / Mocked` table ready to paste directly into the CKBoost submission and README.

---

## Timeline Overview (Dec 2 – Dec 18, 2026)

| Window | Milestone | Key Deliverable |
| :--- | :--- | :--- |
| **Dec 2–3 (Prep)** | **Gates 1–3 Spike + CKBoost Reg** | Register on CKBoost; lock `fnn` binary, 3-node channels, hold-invoice settle/cancel fixtures, and Spore ticket cell. |
| **Dec 4–6 (Days 1–3)** | **Backend & Fiber Loop** | Ship `packages/fiber-rpc` + `apps/hub-api` with automated integration tests and `<1s` rebalance reset. |
| **Dec 7–11 (Days 4–8)** | **Frontend + Parallel Interviews** | Ship Attendee Pass, Vendor POS, Judge Split-Screen Tour, failure/cancel flows; complete 5–10 micro-interviews. |
| **Dec 12–14 (Days 9–11)** | **Hosted Deploy + Stretch Polish** | Deploy public HTTPS demo; add Week-2 stretch item *only* if zero risk to core loop. |
| **Dec 15–18 (Days 12–14)** | **3-Time Repeat Test + Video + Submit** | Run 3 consecutive clean judge-tour resets, record tight 3.5-min live Fiber walkthrough video, submit on CKBoost ≥12h before **Dec 18, 23:59 UTC**. |

---

## Verification Plan

### Automated Tests
1. **Gate 1 Protocol Suite (`npm run verify:gate1`):**
   - Asserts `Hub`, `Vendor 1`, and `Vendor 2` report distinct `node_id`s and active pre-funded channels.
   - Executes regular HTLC payment + hold-invoice `settle_invoice` + received-state `cancel_invoice` (verifying `pending_tlcs === 0`), failing fast if channel balances drift.
   - Executes `<1s` rebalance reset and verifies exact starting balances are restored across 3 consecutive runs.
2. **Backend Policy & API Tests (`npm run test -w apps/hub-api`):**
   - Verifies session cap enforcement (rejects spend exceeding authorized budget), session revocation, hold cancellation recovery, and 1-tap unspent refund calculation.
3. **Production Build Check (`npm run build`):**
   - Ensures strict TypeScript compilation and clean Next.js production bundle before deployment.

### Manual Verification
1. **30-Second Judge Tour Test:** Open the hosted HTTPS URL in an incognito browser (no wallet extension or Docker installed) → authorize demo pass → pay Vendor 1 → create & settle a pickup hold invoice at Vendor 2 → create & cancel a second hold invoice → inject route failure → tap **1-Tap Refund** → tap **Reset Demo** and confirm balances return to baseline.
2. **Public Explorer Cross-Check:** Click the Event Pass ticket badge link and channel funding links to confirm they resolve cleanly on CKB Explorer (matching the declared environment rule).
