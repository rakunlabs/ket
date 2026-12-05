import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { drivenPose, rotate } from '../src/engine/physics'
import type { MotionPlan } from '../src/engine/motion'
import './setup'

function run(doc: Doc, cmd: string, args: unknown): Doc {
  return applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
}

async function query(doc: Doc, cmd: string, args: unknown = {}, k = new Kernel()): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)
}

function at(plan: MotionPlan, body: string, p: [number, number, number], v: number) {
  const mv = plan.moves.find((m) => m.body === body)!
  const pose = drivenPose(mv, v - plan.base)
  const r = rotate(pose.q, p)
  return [r[0] + pose.t[0], r[1] + pose.t[1], r[2] + pose.t[2]]
}

const Z = [0, 0, 1]
/** A flat link along +X from its pin at the origin to x = len. */
function link(doc: Doc, name: string, len: number): Doc {
  return run(doc, 'box', { name, size: [len, 6, 3], translate: [len / 2, 0, 0] })
}

/** Ground pins at A = (0, 0) and D = (d, 0); crank a, coupler b, rocker c (Grashof crank-rocker for 20, 60, 45, 50). */
function fourBar(a = 20, b = 60, c = 45, d = 50, crank = 0): Doc {
  let doc = emptyDoc()
  doc = run(doc, 'set_parameters', { parameters: [{ name: 'crank', expr: crank }] })
  doc = run(doc, 'box', { name: 'ground', size: [d + 20, 10, 4], translate: [d / 2, -20, 0] })
  doc = link(doc, 'crank_raw', a)
  doc = link(doc, 'rocker_raw', c)
  doc = link(doc, 'coupler_raw', b)
  doc = run(doc, 'transform', { name: 'crank_l', target: 'crank_raw', mate: { to: 'ground', to_connector: { point: [0, 0, 0], axis: Z }, connector: { point: [0, 0, 0], axis: Z }, kind: 'revolute', angle: 'crank' } })
  doc = run(doc, 'transform', { name: 'rocker', target: 'rocker_raw', mate: { to: 'ground', to_connector: { point: [d, 0, 0], axis: Z }, connector: { point: [0, 0, 0], axis: Z }, kind: 'revolute', angle: 90, solve: true } })
  doc = run(doc, 'transform', {
    name: 'coupler',
    target: 'coupler_raw',
    mate: {
      to: 'crank_l',
      to_connector: { point: [a, 0, 0], axis: Z, local: true },
      connector: { point: [0, 0, 0], axis: Z },
      kind: 'revolute',
      angle: 50,
      solve: true,
      close: { to: 'rocker', to_connector: { point: [c, 0, 0], axis: Z, local: true }, connector: { point: [b, 0, 0], axis: Z } },
    },
  })
  return doc
}

/** Rocker angle (degrees) of the open (upper) branch, by circle intersection. */
function rockerAngle(theta: number, a = 20, b = 60, c = 45, d = 50): number {
  const t = (theta * Math.PI) / 180
  const B = [a * Math.cos(t), a * Math.sin(t)]
  const D = [d, 0]
  const e = Math.hypot(D[0] - B[0], D[1] - B[1])
  // C is c from D and b from B; take the intersection on the right of D→B (the upper, open branch for this layout).
  const x = (c * c - b * b + e * e) / (2 * e)
  const h = Math.sqrt(c * c - x * x)
  const u = [(B[0] - D[0]) / e, (B[1] - D[1]) / e]
  const C = [D[0] + u[0] * x + u[1] * h, D[1] + u[1] * x - u[0] * h]
  return (Math.atan2(C[1] - D[1], C[0] - D[0]) * 180) / Math.PI
}

describe('closed-loop linkages', () => {
  it('a Grashof crank-rocker four-bar solves the rocker angle as the analytic one', async () => {
    for (const crank of [0, 75]) {
      const doc = fourBar(20, 60, 45, 50, crank)
      const k = new Kernel()
      const b = k.build(doc)
      for (const n of ['crank_l', 'rocker', 'coupler']) expect(b.features.find((f) => f.name === n)!.error).toBeUndefined()
      const g = await query(doc, 'get_mates', {}, k)
      const rocker = g.mates.find((m: { body: string }) => m.body === 'rocker')
      expect(rocker).toMatchObject({ solved: true, driven: true })
      expect(rocker.angle).toBeCloseTo(rockerAngle(crank), 4)
      expect(g.mates.find((m: { body: string }) => m.body === 'coupler')).toMatchObject({ closes_on: 'rocker' })
      // The built rocker reaches up to its tip at the angle.
      const bb = b.features.find((f) => f.name === 'rocker')!.bbox!
      const ra = (rockerAngle(crank) * Math.PI) / 180
      expect(bb[1][1]).toBeGreaterThan(45 * Math.sin(ra) - 0.5)
    }
    const r = await query(fourBar(), 'solve_linkage', { steps: 36 }, new Kernel())
    expect(r.ok).toBe(true)
    expect(r.closes).toEqual([-180, 180])
    for (const s of r.samples) expect(s.rocker).toBeCloseTo(rockerAngle(s.crank), 3)
    // A crank-rocker swings its rocker between two limits and has no dead points for the crank.
    expect(r.values.rocker.range).toBeGreaterThan(20)
    expect(r.dead_points).toBeUndefined()
    expect(r.transmission['coupler→rocker'].min).toBeGreaterThan(0)
  })

  it('a slider-crank strokes twice the crank', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'crank', expr: 0 }] })
    doc = run(doc, 'box', { name: 'ground', size: [120, 10, 4], translate: [40, -20, 0] })
    doc = link(doc, 'crank_raw', 15)
    doc = link(doc, 'rod_raw', 50)
    doc = run(doc, 'box', { name: 'piston_raw', size: [10, 10, 10] })
    doc = run(doc, 'transform', { name: 'crank_l', target: 'crank_raw', mate: { to: 'ground', to_connector: { point: [0, 0, 0], axis: Z }, connector: { point: [0, 0, 0], axis: Z }, kind: 'revolute', angle: 'crank' } })
    doc = run(doc, 'transform', { name: 'piston', target: 'piston_raw', mate: { to: 'ground', to_connector: { point: [0, 0, 0], axis: [1, 0, 0] }, connector: { point: [0, 0, 0], axis: [1, 0, 0] }, kind: 'slider', offset: 60, solve: true } })
    doc = run(doc, 'transform', {
      name: 'rod',
      target: 'rod_raw',
      mate: { to: 'crank_l', to_connector: { point: [15, 0, 0], axis: Z, local: true }, connector: { point: [0, 0, 0], axis: Z }, kind: 'revolute', angle: 0, solve: true, close: { to: 'piston', to_connector: { point: [0, 0, 0], axis: Z, local: true }, connector: { point: [50, 0, 0], axis: Z } } },
    })
    const k = new Kernel()
    const b = k.build(doc)
    for (const n of ['crank_l', 'piston', 'rod']) expect(b.features.find((f) => f.name === n)!.error).toBeUndefined()
    const r = await query(doc, 'solve_linkage', { steps: 72, samples: false }, k)
    expect(r.ok).toBe(true)
    expect(r.values.piston.max).toBeCloseTo(65, 3)
    expect(r.values.piston.min).toBeCloseTo(35, 3)
    expect(r.values.piston.range).toBeCloseTo(30, 3)
    const plan: MotionPlan = await query(doc, 'get_motion', {}, k)
    // The piston pin, built at crank 0 at x = 65, is at sqrt(50² − 15²) at crank 90.
    expect(b.features.find((f) => f.name === 'piston')!.bbox![0][0]).toBeCloseTo(60, 3)
    const p = at(plan, 'piston', [65, 0, 0], 90)
    expect(p[0]).toBeCloseTo(Math.sqrt(50 * 50 - 15 * 15), 1)
    expect(p[1]).toBeCloseTo(0, 6)
  })

  it('a loop that cannot close fails with a clear message', async () => {
    const doc = fourBar(20, 20, 10, 100)
    const b = new Kernel().build(doc)
    const f = b.features.find((x) => x.name === 'coupler')!
    expect(f.ok).toBe(false)
    expect(f.error).toMatch(/cannot close.*too short or too long/)
  })

  it('a non-Grashof loop reports where it cannot close and Play bounces in the range that closes', async () => {
    // Crank 40 with a short coupler (a double rocker): the crank cannot go all the way round.
    const doc = fourBar(40, 30, 45, 50, 90)
    const k = new Kernel()
    expect(k.build(doc).ok).toBe(true)
    const r = await query(doc, 'solve_linkage', { steps: 72, samples: false }, k)
    expect(r.ok).toBe(false)
    expect(r.can_not_close.length).toBeGreaterThan(0)
    expect(r.problems.join(' ')).toMatch(/cannot close/)
    const plan: MotionPlan = await query(doc, 'get_motion', {}, k)
    expect(plan.mode).toBe('bounce')
    expect(plan.range![0]).toBeLessThan(90)
    expect(plan.range![1]).toBeGreaterThan(90)
    expect(plan.range![1] - plan.range![0]).toBeLessThan(300)
  })

  it('the motion plan animates the rocker and the coupler meets it', async () => {
    const doc = fourBar()
    const k = new Kernel()
    k.build(doc)
    const plan: MotionPlan = await query(doc, 'get_motion', {}, k)
    expect(plan.problems).toEqual([])
    expect(plan.param).toBe('crank')
    const ra0 = (rockerAngle(0) * Math.PI) / 180
    for (const v of [30, 120, 250]) {
      const tip = at(plan, 'rocker', [50 + 45 * Math.cos(ra0), 45 * Math.sin(ra0), 0], v)
      const ra = (rockerAngle(v) * Math.PI) / 180
      // Table interpolation: within a few hundredths of a mm.
      expect(tip[0]).toBeCloseTo(50 + 45 * Math.cos(ra), 1)
      expect(tip[1]).toBeCloseTo(45 * Math.sin(ra), 1)
      // The coupler's far pin rides with the crank and its own solved turn onto the rocker tip.
      const C0 = [50 + 45 * Math.cos(ra0), 45 * Math.sin(ra0), 0]
      const c = at(plan, 'coupler', C0 as [number, number, number], v)
      expect(Math.hypot(c[0] - tip[0], c[1] - tip[1])).toBeLessThan(0.1)
    }
    // sweep_motion finds the moving bodies.
    const g = await query(doc, 'get_mates', {}, k)
    expect(g.mates.find((m: { body: string }) => m.body === 'coupler')).toMatchObject({ moves: true, rides_on: 'crank_l' })
  })

  it('solve_linkage tracks a coupler point', async () => {
    const doc = fourBar()
    const r = await query(doc, 'solve_linkage', { steps: 36, samples: false, track: [{ body: 'coupler', point: [30, 0, 0] }] }, new Kernel())
    expect(r.paths[0].length).toBeGreaterThan(50)
    expect(r.paths[0].size[2]).toBeCloseTo(0, 6)
  })
})
