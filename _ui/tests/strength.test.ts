import { describe, expect, it } from 'vitest'

import { type Ctx, type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { analyzeBeam, beamCase, polygonSection, standardSection } from '../src/engine/strength'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown) => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc

async function query(doc: Doc, cmd: string, args: unknown, extra: Partial<Ctx> = {}): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(new Kernel(), doc), ...extra }, parseArgs(def, args) as never)
}

const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
]

describe('section properties', () => {
  it('computes area and I of a rectangle with a hole from polygons, either winding', () => {
    // 40 × 20 outside, 20 × 10 hole, centered: I about the horizontal axis = (40·20³ − 20·10³) / 12.
    const s = polygonSection([rect(-20, -10, 20, 10), rect(-10, -5, 10, 5)], 1)
    expect(s.A).toBeCloseTo(800 - 200, 9)
    expect(s.I).toBeCloseTo((40 * 20 ** 3 - 20 * 10 ** 3) / 12, 6)
    expect(s.Iv).toBeCloseTo((20 * 40 ** 3 - 10 * 20 ** 3) / 12, 6)
    expect(s.c).toBeCloseTo(10, 9)
    expect(s.I_min).toBeCloseTo(s.I, 6)
    // Off the origin, and with the hole wound the same way as the outline: the same numbers about the centroid.
    const moved = polygonSection([rect(80, 40, 120, 60), rect(90, 45, 110, 55).reverse().reverse()], 1)
    expect(moved.A).toBeCloseTo(600, 9)
    expect(moved.I).toBeCloseTo(s.I, 6)
    expect(moved.centroid).toEqual([100, 50])
  })

  it('finds the centroid of an L and its smaller principal I', () => {
    const L: [number, number][] = [
      [0, 0],
      [30, 0],
      [30, 5],
      [5, 5],
      [5, 30],
      [0, 30],
    ]
    const s = polygonSection([L], 1)
    expect(s.A).toBeCloseTo(30 * 5 + 25 * 5, 9)
    // Centroid of the L: (150·2.5 + 125·(5 + 12.5)) / 275 along y (and x by symmetry).
    const cy = (150 * 2.5 + 125 * 17.5) / 275
    expect(s.centroid[1]).toBeCloseTo(cy, 9)
    expect(s.I_min).toBeLessThan(s.I)
  })

  it('has the textbook standard shapes', () => {
    const p = new Map<string, number>()
    expect(standardSection({ shape: 'rect', w: 20, h: 4 }, p).I).toBeCloseTo((20 * 64) / 12, 9)
    expect(standardSection({ shape: 'round', d: 10 }, p).I).toBeCloseTo((Math.PI * 1e4) / 64, 9)
    expect(standardSection({ shape: 'tube', d: 20, t: 2 }, p).I).toBeCloseTo((Math.PI * (20 ** 4 - 16 ** 4)) / 64, 9)
    expect(standardSection({ shape: 'rect_tube', w: 20, h: 40, t: 2 }, p).I).toBeCloseTo((20 * 40 ** 3 - 16 * 36 ** 3) / 12, 9)
    expect(standardSection({ shape: 'extrusion', size: '2040' }, p).I).toBeGreaterThan(standardSection({ shape: 'extrusion', size: '2040', orientation: 'weak' }, p).I)
    expect(() => standardSection({ shape: 'tube', d: 10, t: 6 }, p)).toThrow(/under half/)
  })
})

describe('beam formulas', () => {
  it('cantilever with a tip load: δ = FL³/3EI, σ = FL·c/I', () => {
    // Steel 10 × 10 bar, 100 mm, 100 N.
    const I = (10 * 10 ** 3) / 12
    const r = analyzeBeam({
      support: 'cantilever',
      length: 100,
      load: 100,
      load_type: 'point',
      section: { A: 100, I, c: 5, I_min: I, what: 'rect' },
      material: { name: 'steel', E: 210, yield: 235 },
      min_safety: 2,
    })
    const E = 210_000
    expect(r.max_deflection_mm).toBeCloseTo((100 * 100 ** 3) / (3 * E * I), 4)
    expect(r.max_stress_MPa).toBeCloseTo((100 * 100 * 5) / I, 2)
    expect(r.max_stress_MPa).toBeCloseTo(60, 6)
    expect(r.safety_factor).toBeCloseTo(235 / 60, 2)
    expect(r.ok).toBe(true)
  })

  it('has the other supports and distributed loads', () => {
    const [W, L, E, I] = [1000, 1000, 70_000, 1e5]
    expect(beamCase('simply_supported', 'point', W, L, E, I)).toEqual({ M: (W * L) / 4, d: (W * L ** 3) / (48 * E * I) })
    expect(beamCase('simply_supported', 'distributed', W, L, E, I).d).toBeCloseTo((5 * W * L ** 3) / (384 * E * I), 12)
    expect(beamCase('fixed_fixed', 'point', W, L, E, I).M).toBe((W * L) / 8)
    expect(beamCase('cantilever', 'distributed', W, L, E, I).M).toBe((W * L) / 2)
  })

  it('halves the strength of a printed part across the layers and fails the safety factor', () => {
    const I = (20 * 4 ** 3) / 12
    const base = { support: 'cantilever' as const, length: 80, load: 20, load_type: 'point' as const, section: { A: 80, I, c: 2, I_min: I, what: 'rect' }, material: { name: 'pla', E: 3.5, yield: 50, printed: true }, min_safety: 2 }
    const across = analyzeBeam(base)
    expect(across.material.yield_used_MPa).toBe(25)
    // σ = 20·80·2 / 106.67 = 30 MPa > 25: safety 0.83.
    expect(across.max_stress_MPa).toBeCloseTo(30, 6)
    expect(across.ok).toBe(false)
    expect(across.failures[0]).toMatch(/safety factor/)
    expect(analyzeBeam({ ...base, layers: 'along' }).safety_factor).toBeCloseTo(50 / 30, 2)
  })

  it('checks Euler buckling under an axial load and adds self weight', () => {
    const p = new Map<string, number>()
    const sec = standardSection({ shape: 'round', d: 8 }, p)
    const r = analyzeBeam({ support: 'simply_supported', length: 500, load: 0, load_type: 'point', axial: 1000, section: sec, material: { name: 'steel', E: 210, yield: 235, density: 7.85 }, min_safety: 2, self_weight: true })
    const Pcr = (Math.PI ** 2 * 210_000 * sec.I_min) / 500 ** 2
    expect(r.buckling!.critical_N).toBeCloseTo(Pcr, -1)
    expect(r.ok).toBe(false)
    expect(r.failures.join(' ')).toMatch(/buckling/)
    expect(r.self_weight_N).toBeCloseTo(7.85e-6 * sec.A * 500 * 9.81, 2)
  })
})

describe('beam_check and the beam check kind', () => {
  it('answers with a standard section and a catalogue material', async () => {
    const r = await query(emptyDoc(), 'beam_check', { support: 'simply_supported', length: 600, load: 200, section: { shape: 'extrusion', size: '2020' }, material: 'aluminium_6061', max_deflection: 0.5 })
    // δ = WL³/48EI = 200·600³ / (48·69000·7420)
    expect(r.max_deflection_mm).toBeCloseTo((200 * 600 ** 3) / (48 * 69_000 * 7420), 3)
    expect(r.ok).toBe(false)
    expect(r.failures.join(' ')).toMatch(/deflection/)
    expect(r.notes.join(' ')).toMatch(/not FEA/)
    await expect(query(emptyDoc(), 'beam_check', { support: 'cantilever', length: 10, load: 1, section: { shape: 'round', d: 3 }, material: 'unobtainium' })).rejects.toThrow(/unknown material/)
  })

  it('reads the section from a modelled body with a hole', async () => {
    // A 200 mm arm along X: 20 wide (Y), 10 high (Z), with a 10 × 4 slot through its length.
    let doc = run(emptyDoc(), 'box', { name: 'bar', size: [200, 20, 10], center: [false, true, false] })
    doc = run(doc, 'box', { name: 'slot', size: [210, 10, 4], center: [false, true, false], translate: [-5, 0, 3] })
    doc = run(doc, 'boolean', { name: 'arm', op: 'cut', target: 'bar', tools: ['slot'] })
    const r = await query(doc, 'beam_check', { support: 'cantilever', load: 50, target: 'arm', axis: 'X', load_dir: 'Z', material: 'steel_s235' })
    const I = (20 * 10 ** 3 - 10 * 4 ** 3) / 12
    expect(r.length_mm).toBeCloseTo(200, 6)
    expect(r.section.A_mm2).toBeCloseTo(200 - 40, 1)
    expect(r.section.I_mm4).toBeCloseTo(I, 0)
    expect(r.max_stress_MPa).toBeCloseTo((50 * 200 * 5) / I, 1)
    // Sideways (load along Y) it is stiffer: I = (10·20³ − 4·10³) / 12.
    const side = await query(doc, 'beam_check', { support: 'cantilever', load: 50, target: 'arm', axis: 'X', load_dir: 'Y', material: 'steel_s235' })
    expect(side.section.I_mm4).toBeCloseTo((10 * 20 ** 3 - 4 * 10 ** 3) / 12, 0)
    await expect(query(doc, 'beam_check', { support: 'cantilever', load: 50, target: 'arm', axis: 'X', load_dir: 'X', material: 'pla' })).rejects.toThrow(/runs along the beam axis/)
  })

  it('re-runs as a check when a parameter changes', async () => {
    let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'h', expr: 4 }] })
    doc = run(doc, 'set_checks', { checks: [{ name: 'shelf', kind: 'beam', support: 'cantilever', length: 80, load: 20, section: { shape: 'rect', w: 20, h: 'h' }, material: 'petg', min_safety: 2 }] })
    const fail = (await query(doc, 'run_checks', {})).checks[0]
    expect(fail.ok).toBe(false)
    expect(fail.detail).toMatch(/safety/)
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'h', expr: 8 }] })
    const pass = (await query(doc, 'run_checks', {})).checks[0]
    expect(pass.ok).toBe(true)
    expect(pass.detail).toMatch(/stress 7\.5 MPa/)
  })
})
