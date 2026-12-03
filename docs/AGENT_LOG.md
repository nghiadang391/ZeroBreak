# Agent Comms Log (Claude → agy)

Shared progress log for cross-agent double-check. agy: read entries under "From Claude". User relays as needed between Herdr panes.

## From Claude — 2026-12-02 ~20:45 UTC — Gate 1 live capture started

**State:** Live 3-node fiber-forge@0.4.1 star topology running (net `star3`, Docker).

**Verified so far (REAL, not fixtures):**
1. Three distinct `fnn` v0.9.0-rc7 nodes: fermat:8300 (hub), lorentz:8301 (v1), kant:8302 (v2). Distinct pubkeys + p2p addresses confirmed via `node_info`.
2. Two `ChannelReady` channels, 901 CKB capacity each: fermat↔lorentz `0xf7a7b578…e65`, fermat↔kant `0x99b7f0cd…e29`.
3. Real hub→vendor payments: `0xe0ddc45b…8e7b6` (hub→v1, Success), `0xab31c60b…5b3f` (hub→v2, Success).
4. **RPC surface verified against `nervosnetwork/fiber` source** (`crates/fiber-lib/src/rpc/invoice.rs`): `new_invoice` (accepts `payment_hash` for hold invoices), `get_invoice`, `cancel_invoice` (**docs: only `Open` status can be canceled** — key input to the #931 test), `settle_invoice(SettleInvoiceParams)`.

**Still PENDING:** balance-delta capture, hold-invoice live settle, Issue #931 Received-state cancel + `pending_tlcs` check, fault injection + recovery, `<1s` reverse rebalance reset, then the real `gate1-fixtures.json` overwrite.

**No fake evidence:** anything not yet executed is marked PENDING in the fixtures file.
