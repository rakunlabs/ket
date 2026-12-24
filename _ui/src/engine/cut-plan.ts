// Cutting flat parts out of bought boards and sheets: which piece comes from
// which board, in strips a saw can cut (rip a strip, then crosscut it).

export interface CutPart {
  name: string
  length: number
  width: number
  thickness: number
  count: number
}

export interface Stock {
  name: string
  length: number
  width: number
  thickness: number
}

export interface CutBoard {
  stock: string
  strips: { width: number; pieces: { name: string; length: number; width: number }[]; left: number }[]
  /** Share of the board that ends up in parts. */
  used: number
}

export interface CutPlan {
  boards: CutBoard[]
  buy: { stock: string; count: number }[]
  no_stock: { name: string; reason: string }[]
}

/** Thickness that counts as the same stock, mm. */
const SAME = 0.3

export function cutPlan(parts: CutPart[], stock: Stock[], opts: { kerf?: number; rotate?: boolean } = {}): CutPlan {
  const kerf = opts.kerf ?? 3
  const no_stock: CutPlan['no_stock'] = []
  const boards: (CutBoard & { s: Stock; y: number })[] = []
  const pieces = parts.flatMap((p) => Array.from({ length: p.count }, () => p)).sort((a, b) => b.width - a.width || b.length - a.length)
  const refused = new Set<string>()
  for (const p of pieces) {
    const turns = [[p.length, p.width], ...(opts.rotate ? [[p.width, p.length]] : [])] as [number, number][]
    const fits = stock.filter((s) => Math.abs(s.thickness - p.thickness) <= SAME)
    const usable = fits.flatMap((s) => turns.filter(([l, w]) => l <= s.length + 1e-6 && w <= s.width + 1e-6).map(([l, w]) => ({ s, l, w })))
    if (!usable.length) {
      if (!refused.has(p.name)) no_stock.push({ name: p.name, reason: fits.length ? `${r1(p.length)} × ${r1(p.width)} mm is larger than the ${r1(p.thickness)} mm stock` : `no stock is ${r1(p.thickness)} mm thick` })
      refused.add(p.name)
      continue
    }
    const put = (): boolean => {
      for (const b of boards)
        for (const { s, l, w } of usable) {
          if (b.s !== s) continue
          const strip = b.strips.find((x) => w <= x.width + 1e-6 && l <= x.left + 1e-6)
          if (strip) {
            strip.pieces.push({ name: p.name, length: l, width: w })
            strip.left = Math.max(0, strip.left - l - kerf)
            return true
          }
          if (b.y + w <= s.width + 1e-6) {
            b.strips.push({ width: w, pieces: [{ name: p.name, length: l, width: w }], left: Math.max(0, s.length - l - kerf) })
            b.y += w + kerf
            return true
          }
        }
      return false
    }
    if (put()) continue
    // A new board: the smallest that takes the piece.
    const { s } = [...usable].sort((a, b) => a.s.length * a.s.width - b.s.length * b.s.width)[0]
    boards.push({ stock: s.name, s, strips: [], used: 0, y: 0 })
    put()
  }
  const buy = new Map<string, number>()
  for (const b of boards) buy.set(b.stock, (buy.get(b.stock) ?? 0) + 1)
  return {
    boards: boards.map(({ s, y: _y, ...b }) => ({
      ...b,
      strips: b.strips.map((x) => ({ ...x, width: r1(x.width), left: r1(x.left), pieces: x.pieces.map((q) => ({ ...q, length: r1(q.length), width: r1(q.width) })) })),
      used: Math.round((100 * b.strips.reduce((t, x) => t + x.pieces.reduce((u, q) => u + q.length * q.width, 0), 0)) / (s.length * s.width)) / 100,
    })),
    buy: [...buy].map(([stock, count]) => ({ stock, count })),
    no_stock,
  }
}

const r1 = (v: number) => Math.round(v * 10) / 10
