// The pen: a shaky stroke becomes a few lines and arcs near it, a closed one
// a solid, an open one a tube, and drawings reach the agent as 3D points.
import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { markText } from '../src/engine/marks'
import { GROUND, handSteps, tubeSteps, uprightAt } from '../src/lib/hand-draw'
import { type PenSeg, crossesItself, endsMeet, fitStroke, pathOf, pointsOf, sweepOf } from '../src/lib/pen'
import './setup'

type P2 = [number, number]
const run = (doc: Doc, cmd: string, args: unknown) => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
/** A hand that shakes by amp, the same every run. */
const shaky = (p: P2[], amp: number): P2[] => {
  let s = 7
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * amp
  return p.map(([x, y]) => [x + r(), y + r()])
}
const along = (p: P2[], step = 0.7): P2[] => p.slice(1).flatMap((b, i) => {
  const a = p[i]
  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)
  return Array.from({ length: n }, (_, k): P2 => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n])
})
const circle = (r: number, from = 0, to = 360): P2[] => Array.from({ length: Math.abs(to - from) / 2 + 1 }, (_, i) => {
  const a = ((from + (Math.sign(to - from) * i * 2)) * Math.PI) / 180
  return [r * Math.cos(a), r * Math.sin(a)]
})
const chained = (s: PenSeg[]) => s.slice(1).every((x, i) => Math.hypot(x.a[0] - s[i].b[0], x.a[1] - s[i].b[1]) < 1e-9)
async function built(doc: Doc, name: string) {
  const k = localKernel(new Kernel(), doc)
  const b = await k.build()
  expect(b.features.filter((f) => !f.ok).map((f) => f.error)).toEqual([])
  expect(b.sketches.filter((s) => !s.ok).map((s) => s.message)).toEqual([])
  return { volume: (await k.measure(name)).volume as number, sketches: b.sketches, features: b.features }
}

describe('cleaning a stroke', () => {
  it('keeps a shaky circle round with few arcs', () => {
    const s = fitStroke(shaky(circle(30), 0.4), 1, true)
    expect(chained(s)).toBe(true)
    expect(s.length).toBeLessThan(16)
    expect(Math.hypot(s[0].a[0] - s.at(-1)!.b[0], s[0].a[1] - s.at(-1)!.b[1])).toBeLessThan(1e-9)
    for (const p of pointsOf(s)) expect(Math.abs(Math.hypot(...p) - 30)).toBeLessThan(1.5)
    expect(s.reduce((t, x) => t + sweepOf(x), 0)).toBeGreaterThan(5.5)
  })

  it('keeps the corners and straight sides of a square, from any starting point', () => {
    const s = fitStroke(shaky(along([[10, 0], [40, 0], [40, 40], [0, 40], [0, 0], [10, 0]]), 0.3), 1, true)
    expect(s.map((x) => x.kind)).toEqual(['line', 'line', 'line', 'line'])
    for (const x of s) expect(Math.min(...[[0, 0], [40, 0], [40, 40], [0, 40]].map((c) => Math.hypot(x.a[0] - c[0], x.a[1] - c[1])))).toBeLessThan(1.6)
  })

  it('keeps a small flat ellipse round at its ends, and a small square sharp', () => {
    // 60 x 28 pixels at a tolerance of 4: the size of the drawing is a few times the tolerance.
    for (const n of [30, 60, 120])
      for (const amp of [0, 1]) {
        const raw = shaky(Array.from({ length: n }, (_, i): P2 => [30 * Math.cos((i * 2 * Math.PI) / n), 14 * Math.sin((i * 2 * Math.PI) / n)]), amp)
        const s = fitStroke(raw, 4, true)
        s.forEach((x, i) => {
          const next = s[(i + 1) % s.length]
          const dir = (g: PenSeg, end: boolean): P2 => {
            if (g.kind === 'line') return [g.b[0] - g.a[0], g.b[1] - g.a[1]]
            const q = end ? g.b : g.a
            return g.ccw ? [g.c[1] - q[1], q[0] - g.c[0]] : [q[1] - g.c[1], g.c[0] - q[0]]
          }
          const [a, b] = [dir(x, true), dir(next, false)]
          expect(Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])), `${n} points, shake ${amp}`).toBeLessThan(0.05)
        })
        for (const [x, y] of pointsOf(s)) expect(Math.abs(Math.hypot(x / 30, y / 14) - 1)).toBeLessThan(0.3)
      }
    expect(fitStroke(shaky(along([[30, 0], [60, 0], [60, 60], [0, 60], [0, 0], [30, 0]], 2), 1), 4, true).map((x) => x.kind)).toEqual(['line', 'line', 'line', 'line'])
  })

  it('fits an S and a straight line, both ways around', () => {
    const S: P2[] = Array.from({ length: 121 }, (_, i) => [i, 20 * Math.sin((i * Math.PI) / 60)])
    for (const p of [S, [...S].reverse()]) {
      const s = fitStroke(shaky(p, 0.3), 1, false)
      expect(chained(s)).toBe(true)
      expect(s.length).toBeLessThan(14)
      for (const [x, y] of pointsOf(s)) expect(Math.abs(y - 20 * Math.sin((x * Math.PI) / 60))).toBeLessThan(2.5)
    }
    expect(fitStroke(shaky(along([[0, 0], [50, 20]]), 0.3), 1, false)).toHaveLength(1)
    expect(fitStroke([[0, 0], [0.1, 0]], 1, false)).toEqual([])
  })

  it('knows a loop from an open line, and a crossing', () => {
    expect(endsMeet(circle(30, 0, 350), 3)).toBe(true)
    expect(endsMeet(circle(30, 0, 180), 3)).toBe(false)
    const eight: P2[] = Array.from({ length: 180 }, (_, i) => [40 * Math.sin((i * Math.PI) / 90), 20 * Math.sin((i * Math.PI) / 45)])
    expect(crossesItself(fitStroke(eight, 1, true))).toBe(true)
    expect(crossesItself(fitStroke(circle(30), 1, true))).toBe(false)
  })
})

describe('strokes as geometry', () => {
  it('makes a body of a closed stroke, on the ground and upright', async () => {
    const segs = fitStroke(shaky(circle(30), 0.3), 1, true)
    const doc = run(emptyDoc(), 'batch', { steps: handSteps(GROUND, { kind: 'path', segs, closed: true }, 'body', 5, new Set()) })
    const b = await built(doc, 'drawn')
    expect(Math.abs(b.volume / (Math.PI * 900 * 5) - 1)).toBeLessThan(0.05)
    expect(b.sketches[0].dof).toBe(0)
    for (const look of [[0, 1, 0], [1, 0, 0]] as [number, number, number][]) {
      const up = run(emptyDoc(), 'batch', { steps: handSteps(uprightAt([10, 20, 40], look), { kind: 'path', segs, closed: true }, 'body', 6, new Set()) })
      const box = (await built(up, 'drawn')).features[0].bbox!
      const mid = box[0].map((v, i) => (v + box[1][i]) / 2)
      ;[10, 20, 40].forEach((v, i) => expect(Math.abs(mid[i] - v)).toBeLessThan(1))
      expect(box[1][look[1] ? 1 : 0] - box[0][look[1] ? 1 : 0]).toBeCloseTo(6, 3)
    }
    expect(() => handSteps(GROUND, { kind: 'path', segs, closed: false }, 'body', 5, new Set())).toThrow(/open.*tube/)
  }, 60_000)

  it('makes a handle on a box: joined at both ends, one solid', async () => {
    const doc = run(emptyDoc(), 'box', { name: 'case', size: [100, 40, 20] })
    const f = uprightAt([-30, 0, 20], [0, 1, 0])
    // An arch from the top of the box and back to it.
    const arch = shaky(circle(30, 180, 0).map(([x, y]): P2 => [x + 30, y]), 0.3)
    const segs = fitStroke(arch, 1, false, true)
    const steps = tubeSteps(f, segs, 8, new Set(['case']), '', { body: 'case', ends: [true, true] })
    const b = await built(run(doc, 'batch', { steps }), 'case_add')
    expect(b.features.at(-1)!.solids).toBe(1)
    const bar = Math.PI * 16 * Math.PI * 30
    expect(Math.abs((b.volume - 80_000) / bar - 1)).toBeLessThan(0.08)
    expect(() => tubeSteps(f, segs, 80, new Set())).toThrow(/bends too tightly.*at most/)
  }, 60_000)

  it('sweeps a smooth curve through its points', async () => {
    const path = [[0, 0, 0], [20, 0, 20], [40, 10, 0], [60, 0, 20]]
    const doc = run(emptyDoc(), 'sweep', { name: 'hose', profile: { kind: 'circle', r: 2 }, path, smooth: true })
    const b = await built(doc, 'hose')
    expect(b.volume).toBeGreaterThan(Math.PI * 4 * 85)
    // A circle through 4 points stays a circle.
    const ring = run(emptyDoc(), 'sweep', { name: 'half', profile: { kind: 'circle', r: 2 }, path: pathOf(fitStroke(circle(30, 0, 180), 0.5, false)).map(([x, y]) => [x, y, 0]), smooth: true })
    expect(Math.abs((await built(ring, 'half')).volume / (Math.PI * 4 * Math.PI * 30) - 1)).toBeLessThan(0.02)
    const both = run(emptyDoc(), 'sweep', { name: 'x', profile: { kind: 'circle', r: 2 }, path, smooth: true, bend: 3 })
    expect(new Kernel().build(both).features[0].error).toMatch(/either smooth.*or bend/)
  }, 60_000)
})

it('tells the agent what was drawn, with the points', () => {
  const t = markText({ id: 1, kind: 'drawing', text: 'a handle like this', hits: [], direction: [0, 1, 0], revision: 2, at: '', strokes: [{ points: [[0, 0, 20], [30, 0, 50], [60, 0, 20]], closed: false, on: 'on an upright XZ plane from case' }] })
  expect(t).toMatch(/drew by hand/)
  expect(t).toMatch(/stroke 1, an open line, start to end, on an upright XZ plane from case: \[0, 0, 20\] \[30, 0, 50\] \[60, 0, 20\]/)
})
