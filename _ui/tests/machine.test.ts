import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, parseArgs } from '../src/engine'
import { fit, limits } from '../src/engine/fits'
import { Kernel } from '../src/engine/kernel'
import { localKernel } from '../src/engine/registry'
import './setup'

function run(doc: Doc, cmd: string, args: unknown): Doc {
  return applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
}

function build(doc: Doc) {
  const k = new Kernel()
  const b = k.build(doc)
  return { k, b, f: (n: string) => b.features.find((x) => x.name === n)! }
}

async function query(doc: Doc, cmd: string, args: unknown) {
  const k = new Kernel()
  return command(cmd)!.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(command(cmd)!, args) as never)
}

describe('ISO 286 fits', () => {
  it('gives the table limits', () => {
    expect(limits('H7', 8)).toMatchObject({ upper: 0.015, lower: 0, min: 8, max: 8.015 })
    expect(limits('g6', 8)).toMatchObject({ upper: -0.005, lower: -0.014 })
    expect(limits('k6', 20)).toMatchObject({ upper: 0.015, lower: 0.002 })
    expect(limits('p6', 50)).toMatchObject({ upper: 0.042, lower: 0.026 })
    expect(limits('f7', 25)).toMatchObject({ upper: -0.02, lower: -0.041 })
    // N7 at 20: ES = -ei(n) + Δ = -15 + 8 = -7 µm, EI = -28.
    expect(limits('N7', 20)).toMatchObject({ upper: -0.007, lower: -0.028 })
    expect(limits('js6', 10)).toMatchObject({ upper: 0.0045, lower: -0.0045 })
  })

  it('classifies fits', () => {
    expect(fit(8, 'H7', 'g6')).toMatchObject({ kind: 'clearance', clearance: { min: 0.005, max: 0.029 } })
    expect(fit(20, 'H7', 'k6').kind).toBe('transition')
    expect(fit(30, 'H7', 's6').kind).toBe('interference')
  })

  it('explains bad input', () => {
    expect(() => limits('H7', 600)).toThrow(/0..500/)
    expect(() => limits('Z7', 10)).toThrow(/not supported/)
    expect(() => limits('P9', 10)).toThrow(/IT7/)
  })
})

const shaft = () => run(emptyDoc(), 'cylinder', { name: 'shaft', r: 10, h: 60 })

describe('shaft_feature', () => {
  it('cuts a DIN 6885 keyway with the shaft depth', async () => {
    const doc = run(shaft(), 'shaft_feature', { name: 'key', target: 'shaft', kind: 'keyway', face: { type: 'cylinder' }, at: 10, length: 30 })
    const { f } = build(doc)
    expect(f('key').ok).toBe(true)
    // Ø20: key 6 × 6, shaft depth 3.5. The slot is round-ended (30 long) and its floor flat at r - 3.5.
    const sec = (await query(doc, 'section', { names: ['key'], axis: 'Z', at: 25, image: false })) as { bodies: { area: number }[] }
    const full = Math.PI * 100
    // Removed: the segment beyond the chord at 6.5 from the axis, within the 6 mm slot width.
    const removed = full - sec.bodies[0].area
    expect(removed).toBeGreaterThan(6 * 3.5 - 1)
    expect(removed).toBeLessThan(6 * 3.5 + 1)
    const end = (await query(doc, 'section', { names: ['key'], axis: 'Z', at: 5, image: false })) as { bodies: { area: number }[] }
    expect(end.bodies[0].area).toBeCloseTo(full, 0)
  })

  it('cuts a DIN 471 groove and a DIN 472 groove in a bore', () => {
    let doc = run(shaft(), 'shaft_feature', { name: 'groove', target: 'shaft', kind: 'circlip_groove', face: { type: 'cylinder' }, at: -5 })
    // Ø20: groove Ø19 × 1.3.
    const g = build(doc).f('groove')
    expect(g.ok).toBe(true)
    expect(g.volume).toBeCloseTo(Math.PI * 100 * 60 - Math.PI * (100 - 9.5 * 9.5) * 1.3, 0)

    doc = run(emptyDoc(), 'cylinder', { name: 'hub', r: 20, h: 20 })
    doc = run(doc, 'cylinder', { name: 'bore', r: 11, h: 30, translate: [0, 0, -5] })
    doc = run(doc, 'boolean', { name: 'housing', op: 'cut', target: 'hub', tools: ['bore'] })
    doc = run(doc, 'shaft_feature', { name: 'clip', target: 'housing', kind: 'circlip_groove', face: { type: 'cylinder', near: [11, 0, 10] }, at: 3 })
    // Ø22 bore: groove Ø23 × 1.1.
    const c = build(doc).f('clip')
    expect(c.ok).toBe(true)
    expect(c.volume).toBeCloseTo(Math.PI * (400 - 121) * 20 - Math.PI * (11.5 * 11.5 - 121) * 1.1, 0)
  })

  it('makes a D-flat and a set screw hole, and says when the face is wrong', () => {
    let doc = run(emptyDoc(), 'cylinder', { name: 'motor_shaft', r: 2.5, h: 15, axis: 'X' })
    doc = run(doc, 'shaft_feature', { name: 'd_flat', target: 'motor_shaft', kind: 'flat', face: { type: 'cylinder' }, depth: 0.5 })
    const f = build(doc).f('d_flat')
    expect(f.ok).toBe(true)
    // Horizontal axis: angle 0 puts the flat on top.
    expect(f.bbox![1][2]).toBeCloseTo(2, 4)

    doc = run(emptyDoc(), 'cylinder', { name: 'hub', r: 8, h: 10 })
    doc = run(doc, 'cylinder', { name: 'bore', r: 2.5, h: 12, translate: [0, 0, -1] })
    doc = run(doc, 'boolean', { name: 'pulley', op: 'cut', target: 'hub', tools: ['bore'] })
    doc = run(doc, 'shaft_feature', { name: 'set_screw', target: 'pulley', kind: 'cross_hole', face: { type: 'cylinder', near: [2.5, 0, 5] }, size: 'M3', at: 5 })
    const s = build(doc).f('set_screw')
    expect(s.ok).toBe(true)
    // Tap drill Ø2.5 from the bore (r 2.5) to the outside (r 8): 5.5 mm long, minus the curved ends (small).
    const removed = Math.PI * (64 - 6.25) * 10 - s.volume!
    expect(removed).toBeGreaterThan(Math.PI * 1.5625 * 5)
    expect(removed).toBeLessThan(Math.PI * 1.5625 * 6)

    const bad = build(run(doc, 'shaft_feature', { name: 'x', target: 'pulley', kind: 'flat', face: { where: '>Z' } })).f('x')
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/exactly one cylinder/)
  })
})

describe('mass and fit checks', () => {
  it('weighs bodies from the material density and checks a budget', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'plate', size: [100, 50, 10] })
    doc = run(doc, 'set_material', { name: 'alu', preset: 'aluminum' })
    doc = run(doc, 'assign_material', { names: ['plate'], material: 'alu' })
    const r = (await query(doc, 'mass_properties', {})) as { bodies: { mass: number; inertia: number[]; center_of_mass: number[] }[]; total_mass: number }
    // 50 cm³ × 2.70 = 135 g; Iz = m (a² + b²) / 12 = 0.135 kg × (100² + 50²) / 12 mm².
    expect(r.total_mass).toBeCloseTo(135, 2)
    expect(r.bodies[0].inertia[2]).toBeCloseTo((0.135 * (100 ** 2 + 50 ** 2)) / 12, 2)
    expect(r.bodies[0].center_of_mass).toEqual([0, 0, 5])

    doc = run(doc, 'set_checks', { checks: [{ name: 'light', kind: 'mass', target: 'plate', max: 120 }] })
    const k = new Kernel()
    k.build(doc)
    const [c] = k.checks(doc)
    expect(c.ok).toBe(false)
    expect(c.detail).toMatch(/135\.0 g/)
  })

  it('checks a modelled shaft against a bore', () => {
    const base = (bore: number, shaftD: number, dx = 0) => {
      let doc = run(emptyDoc(), 'box', { name: 'block', size: [30, 30, 10] })
      doc = run(doc, 'cylinder', { name: 'drill', r: bore / 2, h: 12, translate: [0, 0, -1] })
      doc = run(doc, 'boolean', { name: 'housing', op: 'cut', target: 'block', tools: ['drill'] })
      doc = run(doc, 'cylinder', { name: 'pin', r: shaftD / 2, h: 20, translate: [dx, 0, -5] })
      doc = run(doc, 'set_checks', { checks: [{ name: 'pin_fit', kind: 'fit', fit: 'H7/g6', hole: 'housing', hole_face: { type: 'cylinder' }, shaft: 'pin', shaft_face: { type: 'cylinder' } }] })
      const k = new Kernel()
      k.build(doc)
      return k.checks(doc)[0]
    }
    expect(base(8.0075, 7.9905).ok).toBe(true)
    const tight = base(8.0075, 8.0)
    expect(tight.ok).toBe(false)
    expect(tight.detail).toMatch(/shaft Ø8 is outside g6/)
    const off = base(8.0075, 7.9905, 0.002)
    expect(off.ok).toBe(true)
    expect(base(8.0075, 7.9905, 0.05).detail).toMatch(/off the bore axis/)
  })
})
