import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { counterbalancePlan } from '../src/engine/counterbalance'
import { Kernel } from '../src/engine/kernel'
import { catalogueMass } from '../src/engine/std-mass'
import { BEARINGS, BEARING_ALIASES, CROSSED_ROLLER, TUBES, gasSpring, stdCatalog, stdSpec } from '../src/engine/stdparts'
import './setup'

function run(doc: Doc, cmd: string, args: unknown): Doc {
  return applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
}

async function query(doc: Doc, cmd: string, args: unknown = {}, k = new Kernel()): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)
}

describe('arm bearings', () => {
  it('has the thin, 60xx and 69xx sizes with their aliases', () => {
    expect(BEARINGS['6806']).toEqual({ d: 30, D: 42, B: 7 })
    expect(BEARINGS['6812']).toEqual({ d: 60, D: 78, B: 10 })
    expect(BEARINGS['6905']).toEqual({ d: 25, D: 42, B: 9 })
    expect(BEARINGS['6006']).toEqual({ d: 30, D: 55, B: 13 })
    expect(BEARING_ALIASES['61808']).toBe('6808')
    const s = stdSpec('bearing', '61808')
    expect(s.dims).toMatchObject({ d: 40, D: 52, B: 7 })
    expect(s.designation).toContain('= 6808')
    expect(s.fit?.housing).toBe('H7')
    for (const [k, b] of Object.entries(BEARINGS)) expect(b.D, k).toBeGreaterThan(b.d)
  })

  it('has crossed roller bearings with load ratings and mass', () => {
    const s = stdSpec('bearing', 'CRBH 5013')
    expect(s.size).toBe('CRBH5013')
    expect(s.dims).toMatchObject({ d: 50, D: 80, B: 13, C_kN: 17.3 })
    expect(s.mass_g).toBe(290)
    expect(s.connectors.map((c) => c.name)).toEqual(['bore', 'top', 'bottom', 'outer'])
    for (const [k, c] of Object.entries(CROSSED_ROLLER)) expect(c.C0, k).toBeGreaterThan(0)
    expect(() => stdSpec('bearing', '6899')).toThrow(/CRBH5013/)
  })

  it('find_std_parts finds them by bore', async () => {
    const r = await query(emptyDoc(), 'find_std_parts', { kind: 'bearing', shaft: 30 })
    expect(r.parts.map((p: { size: string }) => p.size).sort()).toEqual(['6006', '6806', '6906', 'CRBH3010'])
  })
})

describe('tubes', () => {
  it('weighs by density and gives a beam section', () => {
    const al = stdSpec('tube', 'AL-30x2', 400)
    // π/4 (30² - 26²) = 175.9 mm² × 400 mm × 2.7 g/cm³ ≈ 190 g.
    expect(al.dims.area).toBeCloseTo(175.9, 1)
    expect(al.mass_g).toBeCloseTo(190, 0)
    expect(al.connectors.map((c) => c.name)).toEqual(['axis', 'end_a', 'end_b', 'bore'])
    const cf = stdSpec('tube', 'cf-25x23', 400)
    expect(cf.dims.d).toBe(23)
    expect(cf.mass_g!).toBeLessThan(al.mass_g! / 2)
    expect(stdSpec('tube', 'AL-SQ20x2', 100).beam?.section).toEqual({ shape: 'rect_tube', w: 20, h: 20, t: 2 })
    expect(() => stdSpec('tube', 'AL-30x2')).toThrow(/needs length/)
    expect(() => stdSpec('tube', 'AL-99x2', 10)).toThrow(/AL-30x2/)
    expect(Object.keys(TUBES).length).toBeGreaterThan(8)
  })

  it('builds, weighs by catalogue and checks as a beam', async () => {
    let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'L', expr: 300 }] })
    doc = run(doc, 'std_part', { name: 'upper', kind: 'tube', size: 'CF-25x23', length: 'L', axis: 'X' })
    doc = run(doc, 'std_part', { name: 'sq', kind: 'tube', size: 'AL-SQ25x2', length: 100, translate: [0, 50, 0] })
    const k = new Kernel()
    const b = k.build(doc)
    expect(b.features.every((f) => f.ok)).toBe(true)
    // Volume of the solid matches the section × length.
    expect(k.cache.get('upper')!.status.volume).toBeCloseTo((Math.PI / 4) * (25 ** 2 - 23 ** 2) * 300, -1)
    expect(catalogueMass(doc, 'upper')!.mass).toBeCloseTo((Math.PI / 4) * (25 ** 2 - 23 ** 2) * 300 * 1.55e-3, 0)
    const spec = stdSpec('tube', 'CF-25x23', 300)
    const beam = await query(doc, 'beam_check', { support: 'cantilever', length: 300, load: 30, section: spec.beam!.section, material: spec.beam!.material }, k)
    expect(beam.material.E_GPa).toBe(70)
    expect(beam.section.A_mm2).toBeCloseTo(75.4, 0)
    expect(beam.max_deflection_mm).toBeGreaterThan(0)
    const bom = await query(doc, 'get_bom', {}, k)
    expect(bom.standard_parts.map((p: { designation: string }) => p.designation)).toContain('Round tube carbon fibre roll-wrapped Ø25 × 1 × 300 mm')
  })
})

describe('gas springs', () => {
  it('parses designations into catalogue lengths and forces', () => {
    const g = gasSpring('GS-8-18-100-300N')
    expect(g.ext).toBe(241)
    const s = stdSpec('gas_spring', 'GS-8-18-100-300N')
    expect(s.dims).toMatchObject({ stroke: 100, extended: 241, compressed: 141, length: 241, F1: 300, F2: 399, thread: 8 })
    expect(s.connectors.map((c) => c.name)).toEqual(['end_a', 'end_b', 'axis'])
    expect(s.connectors[1].origin[2]).toBe(241)
    expect(stdSpec('gas_spring', 'GS-8-18-100-300N', 180).connectors[1].origin[2]).toBe(180)
    expect(s.mass_g!).toBeGreaterThan(50)
    expect(s.mass_g!).toBeLessThan(250)
    expect(() => stdSpec('gas_spring', 'GS-8-18-100-300N', 100)).toThrow(/141\.\.241/)
    expect(() => stdSpec('gas_spring', 'GS-8-18-400-300N')).toThrow(/stroke/)
    expect(() => stdSpec('gas_spring', 'GS-6-15-50-900N')).toThrow(/larger series/)
    expect(() => stdSpec('gas_spring', 'strut')).toThrow(/GS-8-18-100-300N/)
    expect(stdCatalog('gas_spring').length).toBeGreaterThan(5)
  })

  it('builds at the installed length from a parameter', () => {
    let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'Ls', expr: 200 }] })
    doc = run(doc, 'std_part', { name: 'strut', kind: 'gas_spring', size: 'GS-8-18-100-300N', length: 'Ls' })
    const k = new Kernel()
    const b = k.build(doc)
    expect(b.features[0].ok).toBe(true)
    const bb = k.cache.get('strut')!.status.bbox!
    // Studs 12 mm out of both ends.
    expect(bb[0][2]).toBeCloseTo(-12, 1)
    expect(bb[1][2]).toBeCloseTo(212, 1)
    expect(bb[1][0]).toBeCloseTo(9, 1)
  })
})

describe('counterbalance_plan', () => {
  it('balances exactly with a zero-length spring', () => {
    const r = counterbalancePlan({ kind: 'zero_length', mass_kg: 2, com_mm: 200, range: [-60, 120], attach_mm: 100, anchor: [0, 100] }) as any
    const M = (2 * 9.81 * 200) / 1000
    // k a b = M: k = 3.924 N·m / (0.1 m × 100 mm) = 0.3924 N/mm.
    expect(r.zero_length.k_N_per_mm).toBeCloseTo(M / 10, 3)
    expect(r.zero_length.max_residual_nm).toBeLessThan(0.01)
    // Default anchor (searched above the pivot) is just as good, also with the CoM off the link line.
    const r2 = counterbalancePlan({ kind: 'zero_length', torque_nm: 5, com_offset_deg: 20 }) as any
    expect(r2.zero_length.residual_pct).toBeLessThan(0.5)
  })

  it('picks a stock gas spring with a reasonable residual', () => {
    const r = counterbalancePlan({ kind: 'gas_spring', mass_kg: 2.5, com_mm: 180, payload_kg: 0.5, payload_mm: 400, range: [0, 90] }) as any
    const M = (2.5 * 9.81 * 180 + 0.5 * 9.81 * 400) / 1000
    expect(r.gravity.torque_horizontal_nm).toBeCloseTo(M, 2)
    const g = r.gas_spring
    expect(g.size).toMatch(/^GS-\d+-\d+-\d+-\d+N$/)
    // Its lengths stay within the stroke.
    expect(g.installed_mm[0]).toBeGreaterThanOrEqual(g.compressed_mm)
    expect(g.installed_mm[1]).toBeLessThanOrEqual(g.extended_mm)
    expect(g.residual_pct).toBeLessThan(25)
    expect(g.dead_point).toBeUndefined()
    // The size it names is a real std_part.
    expect(stdSpec('gas_spring', g.size).dims.F1).toBe(g.F1_N)
  })

  it('keeps a given anchor and searches only the attach point', () => {
    const r = counterbalancePlan({ kind: 'gas_spring', torque_nm: 19.5, range: [-10, 115], share: 0.6, anchor: [0, -60], max_radius: 220 }) as any
    expect(r.gas_spring.anchor).toEqual([0, -60])
    expect(r.gas_spring.installed_mm[0]).toBeGreaterThanOrEqual(r.gas_spring.compressed_mm)
  })

  it('reports a mount no gas spring can take', () => {
    const r = counterbalancePlan({ kind: 'gas_spring', torque_nm: 5, anchor: [0, 10], attach_mm: 200, range: [-90, 90] }) as any
    expect(r.gas_spring).toBeUndefined()
    expect(r.warnings[0]).toMatch(/no stock gas spring fits/)
    expect(() => counterbalancePlan({})).toThrow(/torque_nm/)
  })

  it('runs as a query', async () => {
    const r = await query(emptyDoc(), 'counterbalance_plan', { torque_nm: 10, range: [-30, 90] })
    expect(r.zero_length.k_N_per_mm).toBeGreaterThan(0)
    expect(r.gas_spring.size).toBeTruthy()
  })
})
