'use client'

import { useMemo } from 'react'

type PickupQrProps = {
  value: string
  label?: string
  size?: number
}

function isFinderCell(row: number, col: number, grid: number): boolean {
  const inTopLeft = row < 7 && col < 7
  const inTopRight = row < 7 && col >= grid - 7
  const inBottomLeft = row >= grid - 7 && col < 7
  if (!inTopLeft && !inTopRight && !inBottomLeft) return false

  const r = row >= grid - 7 ? row - (grid - 7) : row
  const c = col >= grid - 7 ? col - (grid - 7) : col
  if (r === 0 || r === 6 || c === 0 || c === 6) return true
  if (r >= 2 && r <= 4 && c >= 2 && c <= 4) return true
  return false
}

function isSeparator(row: number, col: number, grid: number): boolean {
  if (row === 7 && col <= 7) return true
  if (col === 7 && row <= 7) return true
  if (row === 7 && col >= grid - 8) return true
  if (col === grid - 8 && row <= 7) return true
  if (row === grid - 8 && col <= 7) return true
  if (col === 7 && row >= grid - 8) return true
  return false
}

export function PickupQr({ value, label = 'Pickup Preimage QR', size = 84 }: PickupQrProps) {
  const grid = 21

  const cells = useMemo(() => {
    let h = 2166136261
    for (let i = 0; i < value.length; i++) {
      h ^= value.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }

    const active: Array<{ r: number; c: number }> = []
    for (let r = 0; r < grid; r++) {
      for (let c = 0; c < grid; c++) {
        if (isFinderCell(r, c, grid)) {
          active.push({ r, c })
          continue
        }
        if (isSeparator(r, c, grid)) continue
        if (r === 6 || c === 6) {
          if ((r + c) % 2 === 0) active.push({ r, c })
          continue
        }
        const mix = Math.imul(h ^ (r * 31 + c * 17), 2246822519) >>> 0
        if ((mix & 3) === 0 || ((mix >> 4) & 1) === 1) {
          active.push({ r, c })
        }
      }
    }
    return active
  }, [value])

  return (
    <div className="qr-badge" title={`Deterministic visual pickup token for ${value}`}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${grid + 2} ${grid + 2}`}
        role="img"
        aria-label={label}
      >
        <rect x="0" y="0" width={grid + 2} height={grid + 2} rx="2" fill="#f8fafc" />
        {cells.map(({ r, c }) => (
          <rect
            key={`${r}-${c}`}
            x={c + 1}
            y={r + 1}
            width="0.92"
            height="0.92"
            rx="0.15"
            fill="#070b16"
          />
        ))}
      </svg>
      <span className="qr-caption">{label}</span>
    </div>
  )
}
