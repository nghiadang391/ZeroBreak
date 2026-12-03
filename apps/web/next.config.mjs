const HUB = process.env.HUB_API_BASE ?? 'http://127.0.0.1:8787'
export default {
  reactStrictMode: true,
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${HUB}/api/:path*` },
      { source: '/health', destination: `${HUB}/health` },
    ]
  },
}
