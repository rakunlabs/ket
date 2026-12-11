import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { blobSdf } from '../src/engine/blob'
import { Kernel } from '../src/engine/kernel'

import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args }).doc
const q = async (doc: Doc, k: Kernel, cmd: string, args: unknown = {}) => {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never) as Promise<any>
}

describe('blob (organic shapes)', () => {
  it('meshes a sphere to its true volume, outside facing out', async () => {
    const doc = run(emptyDoc(), 'blob', { name: 'ball', parts: [{ shape: 'sphere', at: [0, 0, 100], r: 100 }] })
    const m = await q(doc, new Kernel(), 'measure', { name: 'ball' })
    expect(m.volume / ((4 / 3) * Math.PI * 1e6)).toBeCloseTo(1, 2)
    expect(m.bbox[0][2]).toBeCloseTo(0, 0)
  }, 60_000)

  it('blends parts smoothly: the blend adds material at the joint', () => {
    const parts = (blend: number) => [
      { prim: { shape: 'sphere' as const, at: [0, 0, 0] as [number, number, number], r: 10 }, op: 'union' as const, blend: 0 },
      { prim: { shape: 'sphere' as const, at: [18, 0, 0] as [number, number, number], r: 10 }, op: 'union' as const, blend },
    ]
    // Between the two spheres, off the axis: outside with a sharp join, inside with a blend.
    const p: [number, number, number] = [9, 6, 0]
    expect(blobSdf(parts(0))(p)).toBeGreaterThan(0)
    expect(blobSdf(parts(8))(p)).toBeLessThan(0)
  })

  it('keeps a wide blend whole (the bulge is not clipped by the grid)', async () => {
    const doc = run(emptyDoc(), 'blob', { name: 'peanut', parts: [{ shape: 'sphere', at: [0, 0, 0], r: 10 }, { shape: 'sphere', at: [10, 0, 0], r: 10, blend: 20 }] })
    const m = await q(doc, new Kernel(), 'measure', { name: 'peanut' })
    // The neck bulges past the spheres' own 20 mm width.
    expect(m.size[1]).toBeGreaterThan(24)
  }, 60_000)

  it('mirrors parts and carves with cut', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'blob', {
      name: 'head',
      parts: [
        { shape: 'sphere', at: [0, 0, 100], r: 100 },
        { shape: 'capsule', a: [60, 0, 170], b: [80, 0, 260], r: 25, r2: 5, blend: 15, mirror: 'X' },
        { shape: 'sphere', at: [40, -95, 120], r: 18, op: 'cut', mirror: 'X' },
      ],
    })
    const m = await q(doc, new Kernel(), 'measure', { name: 'head' })
    // Both ears: symmetric box, taller than the head alone.
    expect(m.bbox[0][0]).toBeCloseTo(-m.bbox[1][0], 0)
    expect(m.bbox[1][2]).toBeGreaterThan(240)
    // The eye sockets take material away from the front.
    const solid = run(emptyDoc(), 'blob', { name: 'h', parts: [{ shape: 'sphere', at: [0, 0, 100], r: 100 }] })
    const s = await q(solid, new Kernel(), 'measure', { name: 'h' })
    const k = new Kernel()
    const front = run(emptyDoc(), 'blob', { name: 'h', parts: [{ shape: 'sphere', at: [0, 0, 100], r: 100 }, { shape: 'sphere', at: [40, -95, 120], r: 18, op: 'cut', mirror: 'X' }] })
    const f = await q(front, k, 'measure', { name: 'h' })
    expect(f.volume).toBeLessThan(s.volume)
  }, 120_000)

  it('roughens with noise, and exports as a game asset', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'blob', { name: 'rock', parts: [{ shape: 'ellipsoid', at: [0, 0, 120], radii: [220, 170, 140] }], noise: { amp: 20, scale: 90 } })
    const r = await q(doc, new Kernel(), 'export_game', { max_triangles: 800, lods: [0.4] })
    expect(r.bodies[0].triangles[0]).toBeLessThanOrEqual(800)
    expect(r.bodies[0].collision.kind).toBe('hull')
  }, 120_000)

  it('says what is wrong', () => {
    expect(() => applyOp(emptyDoc(), { cmd: 'blob', args: { name: 'x', parts: [] } })).toThrow()
    const cutFirst = run(emptyDoc(), 'blob', { name: 'x', parts: [{ shape: 'sphere', at: [0, 0, 0], r: 5, op: 'cut' }] })
    const b = new Kernel().build(cutFirst)
    expect(b.features[0].error).toMatch(/first part has to add material/)
    const fine = run(emptyDoc(), 'blob', { name: 'y', resolution: 0.01, parts: [{ shape: 'sphere', at: [0, 0, 0], r: 500 }] })
    expect(new Kernel().build(fine).features[0].error).toMatch(/limit is 8 million: use resolution/)
  }, 60_000)
})
