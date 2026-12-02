import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { FiberClient, JsonRpcTransport } from '@zerobreak/fiber-rpc'

export type Session = { id:string; maxBudget:number; spent:number; expiresAt:number; revoked:boolean }
export type Hold = { id:string; paymentHash:string; preimage?:string; amount:number; status:'pending'|'settled'|'cancelled'; vendor:'vendor1'|'vendor2' }
const sessions = new Map<string,Session>()
const holds = new Map<string,Hold>()
const payments: Array<Record<string,unknown>> = []
let faultInjected = false

const rpc = (key:string) => new FiberClient(new JsonRpcTransport(process.env[key] ?? ''))
const hub = () => rpc('FNN_HUB_RPC')
const vendor = (name:'vendor1'|'vendor2') => rpc(name === 'vendor1' ? 'FNN_VENDOR1_RPC' : 'FNN_VENDOR2_RPC')
export function createSession(maxBudget:number, ttlMs=21600000): Session { if (!Number.isFinite(maxBudget)||maxBudget<=0) throw new Error('invalid budget'); const session={id:randomUUID(),maxBudget,spent:0,expiresAt:Date.now()+ttlMs,revoked:false}; sessions.set(session.id,session); return session }
export function authorizeSpend(id:string, amount:number): Session { const s=sessions.get(id); if(!s||s.revoked||s.expiresAt<Date.now()) throw new Error('session unavailable'); if(amount<=0||s.spent+amount>s.maxBudget) throw new Error('spend exceeds session budget'); s.spent+=amount; return s }
export function revokeSession(id:string){ const s=sessions.get(id); if(s) s.revoked=true }
export function remainingBalance(id:string){ const s=sessions.get(id); return s ? Math.max(0,s.maxBudget-s.spent) : 0 }
async function body(req:IncomingMessage){let raw=''; for await(const chunk of req) raw+=chunk; return raw?JSON.parse(raw):{}}
function send(res:ServerResponse,status:number,data:unknown){res.statusCode=status;res.setHeader('content-type','application/json');res.end(JSON.stringify(data))}
async function route(req:IncomingMessage,res:ServerResponse){
  try { const url=new URL(req.url??'/',`http://${req.headers.host??'localhost'}`); const data=await body(req); const parts=url.pathname.split('/').filter(Boolean)
    if(req.method==='GET'&&url.pathname==='/api/nodes/live'){ const nodes=await Promise.all(['FNN_HUB_RPC','FNN_VENDOR1_RPC','FNN_VENDOR2_RPC'].map(async key=>({key,node:await rpc(key).nodeInfo(),channels:await rpc(key).listChannels()}))); return send(res,200,{nodes,payments:faultInjected?payments.slice(-10):payments.slice(-20),faultInjected}) }
    if(req.method==='POST'&&url.pathname==='/api/sessions'){return send(res,201,createSession(Number(data.maxBudget??40)))}
    if(req.method==='POST'&&parts[0]==='api'&&parts[1]==='sessions'&&parts[3]==='revoke'){revokeSession(parts[2]);return send(res,200,{ok:true})}
    if(req.method==='POST'&&url.pathname==='/api/pay'){if(faultInjected)throw new Error('deliberate route failure'); const session=authorizeSpend(data.sessionId,Number(data.amount)); const target=data.vendor==='vendor2'?'vendor2':'vendor1'; const result=await hub().sendPayment({invoice:data.invoice}); payments.push({at:new Date().toISOString(),target,result}); return send(res,200,{session,result})}
    if(req.method==='POST'&&url.pathname==='/api/holds'){const target=data.vendor==='vendor2'?'vendor2':'vendor1'; const result=await vendor(target).newInvoice({amount:Number(data.amount),payment_hash:data.paymentHash}); const h: Hold={id:randomUUID(),paymentHash:String(result.payment_hash??data.paymentHash),amount:Number(data.amount),status:'pending',vendor:target};holds.set(h.id,h);return send(res,201,{hold:h,invoice:result})}
    if(req.method==='POST'&&parts[0]==='api'&&parts[1]==='holds'&&parts[3]==='settle'){const h=holds.get(parts[2]);if(!h)throw new Error('hold not found');const result=await vendor(h.vendor).settleInvoice({payment_hash:h.paymentHash,payment_preimage:data.preimage});h.status='settled';h.preimage=data.preimage;return send(res,200,{hold:h,result})}
    if(req.method==='POST'&&parts[0]==='api'&&parts[1]==='holds'&&parts[3]==='cancel'){const h=holds.get(parts[2]);if(!h)throw new Error('hold not found');const result=await vendor(h.vendor).cancelInvoice({payment_hash:h.paymentHash});h.status='cancelled';return send(res,200,{hold:h,result})}
    if(req.method==='POST'&&url.pathname==='/api/refund'){return send(res,200,{ok:true,amount:remainingBalance(data.sessionId),destination:data.destination??'invoice-required'})}
    if(req.method==='POST'&&url.pathname==='/api/demo/fault'){faultInjected=Boolean(data.enabled??true);return send(res,200,{faultInjected})}
    if(req.method==='POST'&&url.pathname==='/api/demo/reset'){faultInjected=false;return send(res,200,{ok:true,note:'Reset requires configured reverse Fiber payments; no fake balance reset is claimed.'})}
    send(res,404,{error:'not found'})
  } catch(error){send(res,400,{error:error instanceof Error?error.message:String(error)})}
}
export function startServer(port=Number(process.env.HUB_API_PORT??8787)){return createServer(route).listen(port)}
if(process.env.START_SERVER==='1')startServer()
