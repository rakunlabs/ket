import { describe, expect, it } from 'vitest'

import { area, inRegion, offset, polygons, stroke } from '../src/engine/pcb/poly'

describe('poly', () => {
  it('offsets like a Minkowski sum with a disk', () => {
    const sq = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]
    const g = offset([sq], 0.2)
    expect(g).toHaveLength(1)
    // 1 + perimeter·r + πr² (circumscribed disks are a hair larger).
    expect(area(g[0])).toBeGreaterThanOrEqual(1 + 4 * 0.2 + Math.PI * 0.04 - 1e-6)
    expect(area(g[0])).toBeLessThan(1 + 4 * 0.2 + Math.PI * 0.04 + 0.01)
    const s = offset([sq], -0.2)
    expect(area(s[0])).toBeCloseTo(0.36, 6)
  })

  it('strokes a polyline with round ends', () => {
    const t = stroke([{ x: 0, y: 0 }, { x: 10, y: 0 }], 0.5)
    expect(area(t[0])).toBeGreaterThanOrEqual(10 * 0.5 + Math.PI * 0.0625 - 1e-6)
    expect(area(t[0])).toBeLessThan(10 * 0.5 + Math.PI * 0.0625 + 0.01)
  })

  it('gives a hole to the innermost outer around it (an island with a hole, inside a hole)', () => {
    const sq = (c: number, h: number, cw = false) => {
      const r = [{ x: c - h, y: c - h }, { x: c + h, y: c - h }, { x: c + h, y: c + h }, { x: c - h, y: c + h }]
      return cw ? r.reverse() : r
    }
    // Big fill with a hole; in that hole an island that has a hole of its own. The big fill first.
    const groups = polygons([sq(0, 10), sq(0, 6, true), sq(0, 4), sq(0, 2, true)])
    expect(groups.map((g) => g.length)).toEqual([2, 2])
    expect(Math.abs(area(groups[1][1]))).toBeCloseTo(16, 6)
    // The middle of the island's hole is copper of neither region.
    expect(groups.some((g) => inRegion({ x: 0, y: 0 }, g))).toBe(false)
    expect(inRegion({ x: 3, y: 0 }, groups[1])).toBe(true)
    expect(inRegion({ x: 5, y: 0 }, groups[0])).toBe(false)
  })
})
