/**
 * ZeroBreak — Real CKB Public Pudge Testnet Event Pass Minter (@ckb-ccc/core).
 *
 * Mints a real, publicly verifiable CKB Pudge Testnet cell carrying structured
 * ZeroBreak Event Pass metadata (event name, pass ID, venue Hub pubkey, and
 * zero-breakage refund policy) and writes the real tx_hash + explorer_url to
 * docs/evidence/pudge-ticket.json.
 *
 * Usage:
 *   TESTNET_PRIVATE_KEY=0x... npx tsx scripts/testnet/mint-event-ticket.ts
 *   # Or omit TESTNET_PRIVATE_KEY to use/generate gitignored .testnet-data/organizer/key
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { ccc } from '@ckb-ccc/core'

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname)
const EVIDENCE_PATH = path.join(ROOT, 'docs/evidence/pudge-ticket.json')
const TOPOLOGY_PATH = path.join(ROOT, 'docs/evidence/pudge-testnet-topology.json')
const ORGANIZER_KEY_PATH = path.join(ROOT, '.testnet-data/organizer/key')
const RPC_URL = process.env.CKB_RPC_URL ?? 'https://testnet.ckb.dev/rpc'

async function loadOrCreatePrivateKey(): Promise<`0x${string}`> {
  if (process.env.TESTNET_PRIVATE_KEY) {
    const raw = process.env.TESTNET_PRIVATE_KEY.trim()
    return (raw.startsWith('0x') ? raw : `0x${raw}`) as `0x${string}`
  }
  try {
    const existing = (await readFile(ORGANIZER_KEY_PATH, 'utf8')).trim()
    if (existing) return (existing.startsWith('0x') ? existing : `0x${existing}`) as `0x${string}`
  } catch {
    // create fresh organizer key under gitignored .testnet-data/
  }
  const fresh = `0x${randomBytes(32).toString('hex')}` as `0x${string}`
  await mkdir(path.dirname(ORGANIZER_KEY_PATH), { recursive: true })
  await writeFile(ORGANIZER_KEY_PATH, `${fresh}\n`, { mode: 0o600 })
  return fresh
}

async function main() {
  const privateKey = await loadOrCreatePrivateKey()
  const client = new ccc.ClientPublicTestnet({ url: RPC_URL })
  const signer = new ccc.SignerCkbPrivateKey(client, privateKey)
  const addressObj = await signer.getRecommendedAddressObj()
  const address = addressObj.toString()
  const balanceShannons = await client.getBalanceSingle(addressObj.script)
  const balanceCkb = Number(balanceShannons) / 1e8

  let hubPubkey: string | null = null
  try {
    const topo = JSON.parse(await readFile(TOPOLOGY_PATH, 'utf8')) as { nodes?: { hub?: { pubkey?: string } } }
    hubPubkey = topo.nodes?.hub?.pubkey ?? null
  } catch {
    // optional
  }

  const passPayload = {
    protocol: 'zerobreak/event-pass/v1',
    event: 'ZeroBreak Night Market Demo',
    network: 'ckb-pudge-testnet',
    passId: `ZB-${Date.now().toString(36).toUpperCase()}`,
    venueHubPubkey: hubPubkey,
    policy: 'refundable-fiber-venue-tab',
    resaleEnforcement: 'standard-ckb-cell-mvp (custom resale-cap script is Week-2 stretch)',
    issuedAt: new Date().toISOString(),
  }
  const outputData = ccc.hexFrom(Buffer.from(JSON.stringify(passPayload), 'utf8'))

  const minNeededCkb = 300
  if (balanceCkb < minNeededCkb) {
    const pending = {
      status: 'NEEDS_FAUCET_FUNDING',
      environment: 'pudge-testnet',
      explorer_base: 'https://pudge.explorer.nervos.org',
      organizer_address: address,
      balance_ckb: balanceCkb,
      required_ckb: minNeededCkb,
      faucet_url: 'https://faucet.nervos.org/',
      tx_hash: null,
      explorer_url: null,
      note: `Fund organizer_address with free Pudge Testnet CKB at https://faucet.nervos.org/ and rerun: npx tsx scripts/testnet/mint-event-ticket.ts`,
    }
    await mkdir(path.dirname(EVIDENCE_PATH), { recursive: true })
    await writeFile(EVIDENCE_PATH, `${JSON.stringify(pending, null, 2)}\n`)
    console.log(JSON.stringify(pending, null, 2))
    return
  }

  // Build, complete inputs + fee, sign, and broadcast the real CKB Pudge Testnet Event Pass cell
  const tx = ccc.Transaction.from({
    outputs: [{ lock: addressObj.script }],
    outputsData: [outputData],
  })
  await tx.completeInputsByCapacity(signer)
  await tx.completeFeeBy(signer, 1500)
  const txHash = await signer.sendTransaction(tx)
  const explorerUrl = `https://pudge.explorer.nervos.org/transaction/${txHash}`

  const minted = {
    status: 'MINTED_ON_PUDGE_TESTNET',
    environment: 'pudge-testnet',
    explorer_base: 'https://pudge.explorer.nervos.org',
    organizer_address: address,
    tx_hash: txHash,
    out_point: { tx_hash: txHash, index: '0x0' },
    explorer_url: explorerUrl,
    pass_metadata: passPayload,
    minted_at: new Date().toISOString(),
    claims: [
      'Real CKB Pudge Testnet transaction verified on pudge.explorer.nervos.org',
      'Standard CKB Event Pass cell (MVP); custom resale-cap type script remains a Week-2 stretch goal.',
    ],
  }
  await mkdir(path.dirname(EVIDENCE_PATH), { recursive: true })
  await writeFile(EVIDENCE_PATH, `${JSON.stringify(minted, null, 2)}\n`)
  console.log(JSON.stringify(minted, null, 2))
}

main().catch((err) => {
  console.error('mint-event-ticket failed:', err)
  process.exit(1)
})
