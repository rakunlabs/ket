// The outline a person draws on the view to mark an area.

export interface P2 {
  x: number
  y: number
}

export function insideOutline(p: P2, o: P2[]): boolean {
  let inside = false
  for (let i = 0, j = o.length - 1; i < o.length; j = i++) {
    const a = o[i]
    const b = o[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/** About n points spread evenly over the inside of an outline (at least one). */
export function samplesIn(o: P2[], n = 90): P2[] {
  const x0 = Math.min(...o.map((p) => p.x))
  const x1 = Math.max(...o.map((p) => p.x))
  const y0 = Math.min(...o.map((p) => p.y))
  const y1 = Math.max(...o.map((p) => p.y))
  const step = Math.max(1, Math.sqrt(((x1 - x0) * (y1 - y0)) / n))
  const out: P2[] = []
  for (let y = y0 + step / 2; y < y1; y += step) for (let x = x0 + step / 2; x < x1; x += step) if (insideOutline({ x, y }, o)) out.push({ x, y })
  return out.length ? out : [{ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }]
}
