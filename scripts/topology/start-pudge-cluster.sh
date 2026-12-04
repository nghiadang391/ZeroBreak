#!/usr/bin/env bash
set -euo pipefail

# ZeroBreak: Start 3 isolated CKB Pudge Testnet fnn nodes (:8400-:8402),
# connect Hub -> Vendor1/Vendor2, open two 1,000 CKB channels, and record
# clickable pudge.explorer.nervos.org funding tx links.
# Does NOT touch local-forge star3 (:8300-:8302), :8787, or :3000.

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FNN="$ROOT/.bin/fnn"
CLI="$ROOT/.bin/fnn-cli"
DATA="$ROOT/.testnet-data"
PASS="${FIBER_SECRET_KEY_PASSWORD:-zerobreak-testnet}"
FUND_SHANNONS="${CHANNEL_FUND_SHANNONS:-100000000000}" # 1,000 CKB

declare -A RPC_PORTS=( [hub]=8400 [vendor1]=8401 [vendor2]=8402 )
declare -A P2P_PORTS=( [hub]=8410 [vendor1]=8411 [vendor2]=8412 )

start_node() {
  local name="$1"
  local port="${RPC_PORTS[$name]}"
  if [[ "${1:-}" != "" && -f "$DATA/$name/fnn.pid" ]]; then
    local oldpid
    oldpid="$(cat "$DATA/$name/fnn.pid" 2>/dev/null || true)"
    if [[ "${RESTART:-0}" == "1" && -n "$oldpid" ]]; then
      kill "$oldpid" 2>/dev/null || true
      sleep 1
    fi
  fi
  if curl -sS -m 2 -X POST "http://127.0.0.1:$port" -H 'content-type: application/json' \
       -d '{"jsonrpc":"2.0","id":1,"method":"node_info"}' >/dev/null 2>&1; then
    echo "[$name] already running on :$port"
    return
  fi
  echo "[$name] starting fnn on RPC :$port (P2P :${P2P_PORTS[$name]})..."
  RUST_LOG="${RUST_LOG:-info}" FIBER_SECRET_KEY_PASSWORD="$PASS" nohup "$FNN" \
    -d "$DATA/$name" -c "$DATA/$name/config.yml" \
    > "$DATA/$name/fnn.log" 2>&1 </dev/null &
  echo $! > "$DATA/$name/fnn.pid"
}

wait_node() {
  local name="$1"
  local port="${RPC_PORTS[$name]}"
  for _ in $(seq 1 30); do
    if curl -sS -m 2 -X POST "http://127.0.0.1:$port" -H 'content-type: application/json' \
         -d '{"jsonrpc":"2.0","id":1,"method":"node_info"}' >/dev/null 2>&1; then
      echo "[$name] RPC :$port ready"
      return
    fi
    sleep 1
  done
  echo "[$name] failed to start — check $DATA/$name/fnn.log" >&2
  exit 1
}

for n in hub vendor1 vendor2; do
  start_node "$n"
done
for n in hub vendor1 vendor2; do
  wait_node "$n"
done

# Give P2P listeners a moment to populate local multiaddrs
sleep 3

node --input-type=module - "$ROOT" "$FUND_SHANNONS" <<'EOF'
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const [root, fundShannons] = process.argv.slice(2);
const cli = path.join(root, '.bin', 'fnn-cli');
const topoPath = path.join(root, 'docs', 'evidence', 'pudge-testnet-topology.json');

async function rpc(port, method, params = null) {
  const body = { jsonrpc: '2.0', id: 1, method };
  if (params !== null) body.params = params;
  const r = await fetch(`http://127.0.0.1:${port}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}@:${port}: ${JSON.stringify(j.error)}`);
  return j.result;
}

const info = {
  hub: await rpc(8400, 'node_info'),
  vendor1: await rpc(8401, 'node_info'),
  vendor2: await rpc(8402, 'node_info'),
};

function peerIdFromInfo(nodeInfo, name) {
  for (const addr of nodeInfo.addresses ?? []) {
    const m = addr.match(/\/p2p\/([^/]+)$/);
    if (m) return m[1];
  }
  const log = readFileSync(path.join(root, '.testnet-data', name, 'fnn.log'), 'utf8');
  const m = log.match(/\/p2p\/(Qm[A-Za-z0-9]+|12D3Koo[A-Za-z0-9]+)/);
  if (m) return m[1];
  throw new Error(`Could not find p2p peer id for ${name}`);
}

const vendors = [
  { name: 'vendor1', port: 8401, p2p: 8411, pubkey: info.vendor1.pubkey, peerId: peerIdFromInfo(info.vendor1, 'vendor1') },
  { name: 'vendor2', port: 8402, p2p: 8412, pubkey: info.vendor2.pubkey, peerId: peerIdFromInfo(info.vendor2, 'vendor2') },
];

for (const v of vendors) {
  const multiaddr = `/ip4/127.0.0.1/tcp/${v.p2p}/p2p/${v.peerId}`;
  console.log(`Connecting hub -> ${v.name} (${multiaddr})...`);
  try {
    execFileSync(cli, ['-u', 'http://127.0.0.1:8400', 'peer', 'connect_peer', '--address', multiaddr, '--save'], { stdio: 'inherit' });
  } catch (e) {
    console.log(`  (connect_peer note: ${e.message})`);
  }
}

console.log('Waiting 4s for P2P Init handshake to complete...');
await new Promise((r) => setTimeout(r, 4000));

// Open channels SEQUENTIALLY so each L1 funding tx confirms its change UTXO
// before opening the next channel (avoids single-UTXO "capacity not enough").
for (const v of vendors) {
  let chs = (await rpc(8400, 'list_channels', [{}])).channels ?? [];
  let found = chs.find((c) => c.pubkey === v.pubkey);
  if (!found) {
    console.log(`Opening ${Number(fundShannons) / 1e8} CKB channel: hub -> ${v.name}...`);
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        execFileSync(cli, [
          '-u', 'http://127.0.0.1:8400',
          'channel', 'open_channel',
          '--pubkey', v.pubkey,
          '--funding-amount', fundShannons,
        ], { stdio: 'inherit' });
        break;
      } catch (e) {
        if (attempt === 5) throw e;
        console.log(`  Waiting for peer Init handshake / UTXO (retry ${attempt}/5 in 3s)...`);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  } else {
    console.log(`Channel hub <-> ${v.name} already exists (${found.channel_id}, state=${found.state?.state_name})`);
  }

  console.log(`Waiting for hub <-> ${v.name} to reach ChannelReady...`);
  let ready = false;
  for (let attempt = 1; attempt <= 60; attempt++) {
    chs = (await rpc(8400, 'list_channels', [{}])).channels ?? [];
    found = chs.find((c) => c.pubkey === v.pubkey);
    const state = found?.state?.state_name ?? 'missing';
    console.log(`  [${v.name} ${attempt}/60] ${state}`);
    if (state === 'ChannelReady') {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  if (!ready) throw new Error(`Channel hub <-> ${v.name} did not reach ChannelReady within timeout`);
}

const readyChannels = ((await rpc(8400, 'list_channels', [{}])).channels ?? [])
  .filter((c) => c.state?.state_name === 'ChannelReady');

const topo = JSON.parse(readFileSync(topoPath, 'utf8'));
topo.status = readyChannels.length >= 2 ? 'CHANNELS_READY' : 'CHANNELS_PENDING';
topo.updated_at = new Date().toISOString();
topo.channels = readyChannels.map((c) => {
  const fundingTxHash = c.channel_outpoint ? c.channel_outpoint.slice(0, 66) : null;
  const peerName = c.pubkey === info.vendor1.pubkey ? 'vendor1' : c.pubkey === info.vendor2.pubkey ? 'vendor2' : 'unknown';
  return {
    peer: peerName,
    peer_pubkey: c.pubkey,
    channel_id: c.channel_id,
    state: c.state?.state_name,
    local_balance_ckb: Number(BigInt(c.local_balance ?? '0x0')) / 1e8,
    remote_balance_ckb: Number(BigInt(c.remote_balance ?? '0x0')) / 1e8,
    channel_outpoint: c.channel_outpoint,
    funding_tx_hash: fundingTxHash,
    explorer_url: fundingTxHash ? `https://pudge.explorer.nervos.org/transaction/${fundingTxHash}` : null,
  };
});
writeFileSync(topoPath, JSON.stringify(topo, null, 2) + '\n');
console.log('\nSaved Pudge Testnet topology to:', topoPath);
console.log(JSON.stringify(topo.channels, null, 2));
EOF
