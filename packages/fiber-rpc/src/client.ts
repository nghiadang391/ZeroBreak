export interface RpcTransport { request<T>(method: string, params?: unknown): Promise<T> }
export interface Invoice { payment_hash: string; status?: string; amount?: number; [key: string]: unknown }
export class FiberRpcError extends Error { constructor(public readonly method: string, public readonly detail: unknown) { super(`Fiber RPC ${method} failed`) } }
export class FiberClient {
  constructor(private readonly transport: RpcTransport) {}
  nodeInfo<T = unknown>() { return this.call<T>('node_info') }
  listChannels<T = unknown>(params: unknown = {}) { return this.call<T>('list_channels', params) }
  newInvoice<T = Invoice>(params: unknown) { return this.call<T>('new_invoice', params) }
  getInvoice<T = Invoice>(params: unknown) { return this.call<T>('get_invoice', params) }
  settleInvoice<T = unknown>(params: unknown) { return this.call<T>('settle_invoice', params) }
  cancelInvoice<T = unknown>(params: unknown) { return this.call<T>('cancel_invoice', params) }
  sendPayment<T = unknown>(params: unknown) { return this.call<T>('send_payment', params) }
  disconnectPeer<T = unknown>(params: unknown) { return this.call<T>('disconnect_peer', params) }
  connectPeer<T = unknown>(params: unknown) { return this.call<T>('connect_peer', params) }
  private async call<T>(method: string, params?: unknown): Promise<T> { try { return await this.transport.request<T>(method, params) } catch (error) { throw new FiberRpcError(method, error) } }
}
export class JsonRpcTransport implements RpcTransport {
  private id = 0
  constructor(private readonly endpoint: string, private readonly fetchImpl: typeof fetch = fetch) {}
  async request<T>(method: string, params: unknown = {}): Promise<T> {
    const response = await this.fetchImpl(this.endpoint, { method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc:'2.0', id: ++this.id, method, params}) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const body = await response.json() as { result?: T; error?: unknown }
    if (body.error) throw body.error
    return body.result as T
  }
}
