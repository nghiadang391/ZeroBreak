# ZeroBreak Final Plan

ZeroBreak is a programmable event pass and refundable venue wallet. The MVP proves a bounded attendee session, real Fiber payments from a Venue Hub to two independent vendor nodes, native hold-invoice settle/cancel behavior, visible failure recovery, and an explicit refund path.

## Environment rule
Choose one environment before Gate 1: pure public CKB Pudge Testnet, or disposable `fiber-forge` local devnet. If a hybrid is used, label the split in the UI, video, and README. Never present local-devnet Fiber state as public-testnet state.

## MVP boundaries
- Three `fnn` nodes: Venue Hub, Vendor 1, Vendor 2.
- Working CKB testnet/demo UDT; RUSD is optional only.
- Hub-enforced bounded session if Clasp is not cleanly integrable.
- Hold invoice pickup/deposit: settle on pickup; cancel/timeout on unavailable item.
- One-tap refund to an external address or standard invoice.
- Custom resale script, Cashu, Fiber-WASM, and atomic resale are stretch goals.

## Honesty labels
**Verified** means directly tested. **Observed** means present in upstream docs/repository. **Assumed** means not yet reproduced. **Mocked** means intentionally simulated. All UI and submission claims use these labels.

## Gates
1. Gate 1: pin `fnn`; prove regular payments, hold settle, Received-state cancel with `pending_tlcs == 0`, fault recovery, and reset.
2. Gate 2: time-box Clasp for two hours; otherwise use signed Hub session policy.
3. Gate 3: time-box custom CKB resale script for three hours; otherwise use standard Spore DOB.

## Scope principle
The repeatable hosted demo is more important than stretch features. Market interviews run in parallel and do not block engineering lock.
