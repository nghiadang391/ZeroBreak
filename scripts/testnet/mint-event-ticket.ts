import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(new URL('../..', import.meta.url).pathname)
const output = path.join(root, 'docs/evidence/pudge-ticket.json')
const result = {
  status: 'NOT_RUN',
  environment: 'pudge-testnet',
  explorer_base: 'https://pudge.explorer.nervos.org',
  reason: process.env.TESTNET_PRIVATE_KEY ? 'SDK transaction integration is pending explicit CCC/Spore API verification.' : 'TESTNET_PRIVATE_KEY is not set; no transaction was attempted.',
  tx_hash: null,
  explorer_url: null,
  claims: ['No fabricated transaction hash', 'Standard Spore/CKB testnet ticket remains the MVP fallback until a real mint succeeds.'],
}
await mkdir(path.dirname(output), { recursive: true })
await writeFile(output, JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result, null, 2))
