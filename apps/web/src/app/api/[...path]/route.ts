import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

async function proxy(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params
  const base = process.env.HUB_API_BASE ?? 'http://127.0.0.1:8787'
  const url = `${base}/api/${path.join('/')}${req.nextUrl.search}`
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text()
  const upstream = await fetch(url, {
    method: req.method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body,
    cache: 'no-store',
  })
  const text = await upstream.text()
  return new NextResponse(text, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json' },
  })
}

export const GET = proxy
export const POST = proxy
