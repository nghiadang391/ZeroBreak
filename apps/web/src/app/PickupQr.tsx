'use client'

import QRCode from 'qrcode'
import { useMemo } from 'react'

type PickupQrProps = {
  value: string
  label?: string
  size?: number
}

export function PickupQr({ value, label = 'Pickup Hold QR', size = 84 }: PickupQrProps) {
  const { grid, cells } = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' })
    const count = qr.modules.size
    const active: Array<{ r: number; c: number }> = []
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.modules.get(r, c)) active.push({ r, c })
      }
    }
    return { grid: count, cells: active }
  }, [value])

  const quiet = 2
  const viewSize = grid + quiet * 2

  return (
    <div className="qr-badge" title={`Scannable QR encoding hold payment hash ${value}`}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${viewSize} ${viewSize}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label={label}
      >
        <rect x="0" y="0" width={viewSize} height={viewSize} rx="1" fill="#f8fafc" />
        {cells.map(({ r, c }) => (
          <rect
            key={`${r}-${c}`}
            x={c + quiet}
            y={r + quiet}
            width="1"
            height="1"
            fill="#070b16"
          />
        ))}
      </svg>
      <span className="qr-caption">{label}</span>
    </div>
  )
}
