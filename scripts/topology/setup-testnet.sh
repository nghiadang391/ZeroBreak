#!/usr/bin/env bash
set -euo pipefail

# ZeroBreak isolated public CKB Pudge Testnet topology.
# Does not stop or modify the local-forge star3 cluster on :8300-:8302.
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FNN="${FNN_BIN:-$ROOT/.bin/fnn}"
DATA_ROOT="${TESTNET_DATA_ROOT:-$ROOT/.testnet-data}"
RPC_BASE="${FNN_RPC_BASE:-8400}"
CKB_RPC="${CKB_RPC_URL:-https://testnet.ckb.dev/rpc}"

if [[ ! -x "$FNN" ]]; then
  echo "FNN binary missing or not executable: $FNN" >&2
  echo "Download the pinned v0.9.0-rc7 Linux release, then rerun." >&2
  exit 1
fi
mkdir -p "$DATA_ROOT" "$ROOT/docs/evidence"
cat > "$DATA_ROOT/README" <<EOF
Pudge Testnet data for ZeroBreak. Keep private keys out of git.
RPC: $CKB_RPC
Node RPC ports: $RPC_BASE, $((RPC_BASE+1)), $((RPC_BASE+2))
Currency: Fibt
EOF
cat <<EOF
Prepared isolated Pudge configuration paths:
  Hub:     RPC :$RPC_BASE, data $DATA_ROOT/hub
  Vendor1: RPC :$((RPC_BASE+1)), data $DATA_ROOT/vendor1
  Vendor2: RPC :$((RPC_BASE+2)), data $DATA_ROOT/vendor2
  CKB RPC: $CKB_RPC

This script intentionally does not start nodes until configs and faucet funding are confirmed.
Use the official FNN config schema for the pinned release to populate each node config.
EOF
