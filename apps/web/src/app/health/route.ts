import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  const base = process.env.HUB_API_BASE ?? 'http://127.0.0.1:8787'
  const upstream = await fetch(`${base}/health`, { cache: 'no-store' })
  const text = await upstream.text()
  return new NextResponse(text, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json' },
  })
}
