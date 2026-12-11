import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { deform, embed, meshVolume, softPlan, tetMesh } from '../src/engine/soft'

import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args }).doc
const q = async (doc: Doc, k: Kernel, cmd: string, args: unknown = {}) => {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never) as Promise<any>
}

/** A closed axis-aligned box as a triangle mesh, outward winding. */
function boxMesh(lo: number[], hi: number[]) {
  const v: number[] = []
  for (let a = 0; a < 8; a++) v.push(a & 1 ? hi[0] : lo[0], a & 2 ? hi[1] : lo[1], a & 4 ? hi[2] : lo[2])
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ]
  const t: number[] = []
  for (const [a, b, c, d] of quads) t.push(a, b, c, a, c, d)
  return { vertices: new Float32Array(v), triangles: new Uint32Array(t) }
}

describe('soft bodies', () => {
  it('builds a tetrahedral cage that fills the body', () => {
    const m = boxMesh([0, 0, 0], [20, 10, 6])
    expect(meshVolume(m.vertices, m.triangles)).toBeCloseTo(1200, 6)
    const cage = tetMesh(m, { resolution: 2 })
    expect(cage.cells).toBe(10 * 5 * 3)
    expect(cage.tets.length / 4).toBe(6 * cage.cells)
    expect(cage.volume).toBeCloseTo(1200, 3)
    // Every tet has positive volume.
    const p = cage.positions
    for (let i = 0; i < cage.tets.length; i += 4) {
      const [a, b, c, d] = [...cage.tets.subarray(i, i + 4)].map((n) => [p[n * 3], p[n * 3 + 1], p[n * 3 + 2]])
      const u = b.map((x, k) => x - a[k])
      const v = c.map((x, k) => x - a[k])
      const w = d.map((x, k) => x - a[k])
      expect(u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0])).toBeGreaterThan(0)
    }
  })

  it('embeds the display mesh so an unmoved cage gives it back', () => {
    const m = boxMesh([0, 0, 0], [20, 10, 6])
    const cage = tetMesh(m, { resolution: 2, inset: 0.3 })
    const e = embed(cage, m.vertices)
    const out = deform(e, cage.tets, cage.positions, new Float32Array(m.vertices.length))
    for (let i = 0; i < out.length; i++) expect(out[i]).toBeCloseTo(m.vertices[i], 3)
    // A stretched cage stretches the mesh.
    const moved = cage.positions.map((x, i) => (i % 3 === 0 ? x * 2 : x))
    deform(e, cage.tets, moved, out)
    expect(Math.max(...out.filter((_, i) => i % 3 === 0))).toBeCloseTo(40, 3)
  })

  it('says what to do for a body thinner than a cell and for bad materials', () => {
    expect(() => tetMesh(boxMesh([0, 0, 0], [20, 20, 0.5]), { resolution: 2 })).toThrow(/0.5 mm thin, so 2 mm cells come out flat .*give soft.resolution 0.25 mm or less/)
    expect(() => tetMesh(boxMesh([0, 0, 0], [200, 200, 200]), { resolution: 0.5 })).toThrow(/the limit is 6000 cells: use soft.resolution [\d.]+ mm or more/)
    // A wide thin plate has many more cells than its volume suggests: the real count is checked.
    expect(() => tetMesh(boxMesh([0, 0, 0], [200, 200, 1]), { resolution: 1.9 })).toThrow(/cells in .*the limit is 6000/)
    // Without a resolution the cage is made to fit.
    expect(tetMesh(boxMesh([0, 0, 0], [200, 200, 1])).cells).toBeLessThanOrEqual(6000)
    expect(() => softPlan({ material: 'steel' as never }, undefined, 'x')).toThrow(/unknown soft material "steel"; use one of tpu_95a/)
    expect(() => softPlan({ nu: 0.5 }, undefined, 'x')).toThrow(/nu must be in/)
    expect(softPlan({ material: 'tpu_95a' }, undefined, 'x')).toMatchObject({ E: 26, nu: 0.45, density: 1.21, iterations: 10 })
  })

  it('checks soft pins in set_motion and the plan', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'pad', size: [10, 10, 4] })
    expect(() => run(doc, 'set_motion', { physics: { bodies: [{ name: 'pad', soft: { pin: 'nope' } }] } })).toThrow(/soft.pin: no feature "nope"/)
    expect(() => run(doc, 'set_motion', { physics: { bodies: [{ name: 'pad', soft: { pin: 'pad' } }] } })).toThrow(/pin it to another body/)
    // A bad material is refused at once, not dropped from the plan later.
    expect(() => run(doc, 'set_motion', { physics: { bodies: [{ name: 'pad', soft: { E: 1, nu: 0.5 } }] } })).toThrow(/nu/)
    expect(() => run(doc, 'set_motion', { physics: { bodies: [{ name: 'pad', soft: { material: 'steel' } }] } })).toThrow()
    doc = run(doc, 'set_motion', { physics: { bodies: [{ name: 'pad', soft: { material: 'silicone', resolution: 3 } }] } })
    const plan = await q(doc, new Kernel(), 'get_motion')
    expect(plan.physics[0].soft).toMatchObject({ material: 'silicone', E: 0.6, resolution: 3 })
  })

  it('drops a soft rubber block that lands and holds its shape', async () => {
    let doc = emptyDoc()
    // Boxes are centred on X and Y and sit on z = 0: the table top is at z = 0.
    doc = run(doc, 'box', { name: 'table', size: [60, 60, 4], translate: [0, 0, -4] })
    doc = run(doc, 'box', { name: 'pad', size: [20, 20, 20], translate: [0, 0, 6] })
    // A coarse cage (64 nodes) so the CPU solver runs this in the test; no floor, so the table holds it.
    doc = run(doc, 'set_motion', { physics: { floor: false, bodies: [{ name: 'pad', soft: { material: 'silicone', resolution: 7 } }] } })
    const r = await q(doc, new Kernel(), 'simulate', { seconds: 0.5, samples: 2 })
    expect(r.soft.solver).toMatch(/CPU/)
    expect(r.soft.bodies[0].nodes).toBe(64)
    expect(r.soft.problems).toBeUndefined()
    const end = r.samples.at(-1).pad
    // It fell about 6 mm onto the table top (z = 0) and stands on it: centre near 10.
    expect(end.center[2]).toBeGreaterThan(8.5)
    expect(end.center[2]).toBeLessThan(11.5)
    expect(Math.abs(end.squash_pct[2])).toBeLessThan(10)
  }, 240_000)

  it('does not take a cylinder for a ball, and measures moved from the cage at rest', async () => {
    let doc = emptyDoc()
    // A round table under an L-shaped pad: the table must collide as what it is (or not at all), never throw the pad away.
    doc = run(doc, 'cylinder', { name: 'table', r: 30, h: 4, translate: [0, 0, -4] })
    doc = run(doc, 'box', { name: 'a', size: [20, 10, 6], translate: [0, 0, 0] })
    doc = run(doc, 'box', { name: 'b', size: [6, 10, 14], translate: [-7, 0, 6] })
    doc = run(doc, 'boolean', { name: 'pad', op: 'union', target: 'a', tools: ['b'] })
    doc = run(doc, 'set_motion', { physics: { floor: false, bodies: [{ name: 'pad', soft: { material: 'silicone', resolution: 4 } }] } })
    const r = await q(doc, new Kernel(), 'simulate', { seconds: 0.05, samples: 1 })
    const end = r.samples.at(-1).pad
    // 0.05 s of fall is about 12 mm (a solver step more at most); nothing threw it sideways.
    expect(Math.hypot(end.center[0], end.center[1])).toBeLessThan(10)
    expect(end.moved).toBeLessThan(25)
    // Without WebGPU the cylinder is not a collider at all, and the answer says so.
    expect(r.soft.notes.join(' ')).toMatch(/pass through "table"/)
  }, 240_000)

  it('refuses a cage too large for the CPU solver, with what to do', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'box', { name: 'pad', size: [40, 40, 40] })
    doc = run(doc, 'set_motion', { physics: { bodies: [{ name: 'pad', soft: { material: 'rubber', resolution: 4 } }] } })
    await expect(q(doc, new Kernel(), 'simulate', { seconds: 0.1, samples: 1 })).rejects.toThrow(/CPU solver takes at most 400: give soft.resolution a larger cell/)
  }, 60_000)
})
