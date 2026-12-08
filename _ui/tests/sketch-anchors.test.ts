// Where sketch dimensions sit in the world: lengths off the outline on its
// outside, horizontal / vertical distances along their axis, radii from
// the center, on a fixed plane or a face frame.
import { describe, expect, it } from 'vitest'

import type { Sketch } from '../src/engine/doc'
import type { SolvedSketch } from '../src/engine/sketch'
import { sketchDimensionAnchors, sketchToWorld } from '../src/engine/sketch-anchors'

const sketch = (constraints: Sketch['constraints'], entities: Sketch['entities'] = []): Sketch => ({ name: 's', plane: 'XY', points: [], entities, constraints })
const solved = (points: Record<string, [number, number]>, entities: SolvedSketch['entities'] = []): SolvedSketch => ({ name: 's', ok: true, dof: 0, status: 'solved', points, entities, loops: [] })

describe('sketch anchors', () => {
  // A 40 × 20 rectangle around the origin and a point inside it.
  const pts: Record<string, [number, number]> = { p1: [-20, -10], p2: [20, -10], p3: [20, 10], p4: [-20, 10], h: [5, 2] }
  const xy = sketchToWorld('XY', 3)

  it('puts a length off the outline, on its outside', () => {
    const s = sketch([{ kind: 'length', line: 'bottom', value: 40 }])
    const a = sketchDimensionAnchors(s, solved(pts, [{ id: 'bottom', kind: 'line', a: pts.p1, b: pts.p2 }]), xy)['constraints.0.value']
    expect(a).toMatchObject({ kind: 'linear', a: [-20, -10, 3], b: [20, -10, 3], dir: [0, -1, 0] })
  })

  it('measures a horizontal or vertical distance along its axis, outside both points', () => {
    const s = sketch([
      { kind: 'distance_x', a: 'p1', b: 'h', value: 25 },
      { kind: 'distance_y', a: 'h', b: 'p3', value: 8 },
    ])
    const out = sketchDimensionAnchors(s, solved(pts), xy)
    // x from -20 to 5, at the corner's y (-10, farther from the center than the hole's 2).
    expect(out['constraints.0.value']).toMatchObject({ a: [-20, -10, 3], b: [5, -10, 3] })
    // y from 2 to 10, at the corner's x (20).
    expect(out['constraints.1.value']).toMatchObject({ a: [20, 2, 3], b: [20, 10, 3] })
    for (const k of ['constraints.0.value', 'constraints.1.value']) {
      const { a, b } = out[k]
      expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(k.includes('0') ? 25 : 8)
    }
  })

  it('draws a radius from the center, and follows a face frame', () => {
    const s = sketch([{ kind: 'radius', of: 'c', value: 3 }], [{ id: 'c', kind: 'circle', center: 'h', r: 3 }])
    const ent: SolvedSketch['entities'] = [{ id: 'c', kind: 'circle', c: [5, 2], r: 3 }]
    const r = sketchDimensionAnchors(s, solved(pts, ent), xy)
    expect(r['constraints.0.value']).toMatchObject({ kind: 'radius', a: [5, 2, 3], dir: [0, 0, 1] })
    expect(r['entities.0.r'].kind).toBe('radius')
    // On a face looking along +X at x = 7: u is world Y, v is world Z.
    const face = sketchToWorld('YZ', 0, { origin: [7, 0, 0], normal: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] })
    const f = sketchDimensionAnchors(s, solved(pts, ent), face)['constraints.0.value']
    expect(f.a).toEqual([7, 5, 2])
    expect(f.dir.map((v) => Math.abs(v))).toEqual([1, 0, 0])
  })
})
