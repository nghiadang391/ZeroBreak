import { appendFile, mkdir } from 'node:fs/promises'
const root = new URL('../..', import.meta.url).pathname
const env = process.env.ENV ?? 'local-forge'
const fixture = { generated_at: new Date().toISOString(), environment: env, status: 'NOT_RUN', checks: [{name:'three-distinct-nodes',status:'PENDING'},{name:'regular-payments',status:'PENDING'},{name:'hold-settle',status:'PENDING'},{name:'received-cancel-pending-tlcs-zero',status:'PENDING'},{name:'fault-recovery-reset',status:'PENDING'}], note:'Run only against an explicitly selected local-forge or pudge-testnet environment; no claims are made until RPC evidence is captured.' }
await mkdir(`${root}docs/evidence`, {recursive:true}); await appendFile(`${root}docs/evidence/gate1-fixtures.json`, JSON.stringify(fixture,null,2)+'\n'); console.log(JSON.stringify(fixture,null,2))
