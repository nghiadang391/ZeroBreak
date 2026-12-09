import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'ZeroBreak — Programmable Event Pass & Zero-Breakage Fiber Venue Tab',
  description:
    'Eliminate trapped wristband breakage and T+14 vendor payouts using CKB Event Passes, bounded venue sessions, independent Fiber vendor nodes, and Hold Invoices.',
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
