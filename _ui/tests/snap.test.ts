import { describe, expect, it } from 'vitest'

import { applyOp, emptyDoc, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { nearestEdge, snapPoints } from '../src/lib/scene'

import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args }).doc
const has = (list: number[][], p: number[]) => list.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-3)

describe('ruler snapping and appearance', () => {
  it('picks the edge under the cursor, not one behind the surface', () => {
    // Two edges: one at the front (y = 0), one straight behind it (y = 10); a top-down orthographic projection, camera at y = -50.
    const m = { edges: Float32Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0]), edgeGroups: Uint32Array.from([0, 2, 2, 2]) }
    // Screen: x → 10 px/mm, z up; both edges project onto the same screen line.
    const project = (p: number[]) => ({ x: 100 + p[0] * 10, y: 100 - p[2] * 10, z: 0 })
    const id = (p: [number, number, number]) => p
    const cam: [number, number, number] = [5, -50, 0]
    // The front edge is 50 away; the surface clicked is there too: edge 0.
    expect(nearestEdge(m, { x: 150, y: 102 }, id, project, cam, 51)).toBe(0)
    // Too far from any edge on screen.
    expect(nearestEdge(m, { x: 150, y: 120 }, id, project, cam, 51)).toBeUndefined()
    // Only the back edge is in front of the depth: none (it is hidden behind the surface).
    expect(nearestEdge({ edges: m.edges.slice(6), edgeGroups: Uint32Array.from([0, 2]) }, { x: 150, y: 100 }, id, project, cam, 51)).toBeUndefined()
    // The body moved (toWorld): the edges follow.
    const up = (p: [number, number, number]): [number, number, number] => [p[0], p[1], p[2] + 3]
    expect(nearestEdge(m, { x: 150, y: 70 }, up, project, cam, 51)).toBe(0)
  })

  it('finds corners, midpoints and hole centers', () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'plate', size: [20, 10, 4] })
    doc = run(doc, 'cylinder', { name: 'hole_tool', r: 2, h: 10, translate: [5, 0, -1], hidden: true })
    doc = run(doc, 'boolean', { name: 'plate_holed', op: 'cut', target: 'plate', tools: ['hole_tool'] })
    const k = new Kernel()
    const r = k.build(doc)
    const m = k.meshes(r).find((x) => x.name === 'plate_holed')!
    expect(m.edgeGroups.length).toBeGreaterThan(0)
    const s = snapPoints(m)
    expect(has(s.vertex, [-10, -5, 0])).toBe(true)
    expect(has(s.vertex, [10, 5, 4])).toBe(true)
    expect(has(s.midpoint, [0, -5, 4])).toBe(true)
    expect(has(s.center, [5, 0, 4])).toBe(true)
    expect(has(s.center, [5, 0, 0])).toBe(true)
  })

  it('sets and resets color and opacity', () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'case_body', size: [10, 10, 10] })
    doc = run(doc, 'set_appearance', { names: ['case_body'], color: '#C4372F', opacity: 0.3 })
    expect(doc.features[0]).toMatchObject({ color: '#c4372f', opacity: 0.3 })
    const k = new Kernel()
    expect(k.meshes(k.build(doc))[0].opacity).toBe(0.3)
    doc = run(doc, 'set_appearance', { names: ['case_body'], color: null, opacity: 1 })
    expect(doc.features[0].color).toBeUndefined()
    expect(doc.features[0].opacity).toBeUndefined()
    expect(() => run(doc, 'set_appearance', { names: ['nope'], opacity: 0.5 })).toThrow(/no feature "nope"/)
    expect(() => run(doc, 'set_appearance', { names: ['case_body'], color: 'red' })).toThrow(/#rrggbb/)
  })
})
