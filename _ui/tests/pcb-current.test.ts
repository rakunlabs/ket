import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { ipcSpacing, minTraceWidth, traceCurrent, traceResistance } from '../src/engine/pcb/current'
import './setup'

async function run(doc: Doc, k: Kernel, cmd: string, args: unknown): Promise<Doc> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc) }, a as never)
  return applyOp(doc, { cmd, args: a }).doc
}

async function query(doc: Doc, k: Kernel, cmd: string, args: unknown = {}): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)
}

describe('IPC-2221 current and spacing', () => {
  it('trace width follows I = k·ΔT^0.44·A^0.725', () => {
    // 1 A, 10 °C, 1 oz outer: about 16.3 mil² → 11.8 mil ≈ 0.30 mm.
    const w = minTraceWidth(1, 10, 35, true)
    expect(w).toBeCloseTo(0.3005, 3)
    // Inner layers need about 2.6× the width (k halves).
    expect(minTraceWidth(1, 10, 35, false) / w).toBeCloseTo(2 ** (1 / 0.725), 3)
    expect(traceCurrent(w, 10, 35, true)).toBeCloseTo(1, 6)
    // 2 oz copper halves the width.
    expect(minTraceWidth(1, 10, 70, true)).toBeCloseTo(w / 2, 6)
  })

  it('resistance from copper resistivity', () => {
    // 1 mm × 35 µm × 100 mm: 1.72e-8 · 0.1 / 3.5e-8 = 49.1 mΩ.
    expect(traceResistance(1, 100, 35)).toBeCloseTo(0.04914, 4)
  })

  it('spacing from Table 6-1', () => {
    expect(ipcSpacing(230, 'B2')).toBe(1.25)
    expect(ipcSpacing(230, 'B1')).toBe(0.2)
    expect(ipcSpacing(12, 'B2')).toBe(0.1)
    expect(ipcSpacing(50, 'A6')).toBe(0.4)
    expect(ipcSpacing(400, 'B4')).toBe(0.8)
    expect(ipcSpacing(600, 'B2')).toBeCloseTo(3.0, 6)
    expect(ipcSpacing(600, 'B1')).toBeCloseTo(0.5, 6)
  })
})

async function board(k: Kernel) {
  let doc = emptyDoc()
  doc = await run(doc, k, 'set_board', { outline: { rect: { w: 40, h: 30 } } })
  doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R1', at: [-12, -8], pin_names: { 1: 'A', 2: 'B' } })
  doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R2', at: [12, -8], pin_names: { 1: 'A', 2: 'B' } })
  doc = await run(doc, k, 'connect', { nets: [{ name: 'L', pins: ['R1.1'] }, { name: 'N', pins: ['R2.1'] }, { name: 'VIN', pins: ['R1.2', 'R2.2'] }] })
  return doc
}

describe('DRC for current and voltage', () => {
  it('flags a power track narrower than its current needs, once per net and layer', async () => {
    const k = new Kernel()
    let doc = await board(k)
    doc = await run(doc, k, 'set_net_class', { name: 'power', track: 0.25, current: 2 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'VIN', pins: ['R1.2'], class: 'power' }] })
    doc = await run(doc, k, 'add_track', { net: 'VIN', layer: 'F.Cu', width: 0.25, points: [[-10, 5], [0, 5]] })
    doc = await run(doc, k, 'add_track', { net: 'VIN', layer: 'F.Cu', width: 0.3, points: [[0, 5], [10, 5]] })
    k.build(doc)
    let drc = await query(doc, k, 'run_drc', { rules: ['current_capacity'] })
    expect(drc.violations).toHaveLength(1)
    const v = drc.violations[0]
    expect(v.measured).toBe(0.25)
    expect(v.required).toBeCloseTo(minTraceWidth(2, 10, 35, true), 6)
    expect(v.fix).toMatch(/tidy_tracks/)

    const problems = await query(doc, k, 'get_problems')
    expect(JSON.stringify(problems)).toMatch(/current_capacity/)

    for (const i of [0, 1]) doc.pcb!.tracks[i].width = 0.8
    k.build(doc)
    drc = await query(doc, k, 'run_drc', { rules: ['current_capacity'] })
    expect(drc.violations).toEqual([])
  })

  it('accepts a short neck beside another net pad, still flags a long thin run', async () => {
    const k = new Kernel()
    let doc = await board(k)
    doc = await run(doc, k, 'set_net_class', { name: 'power', track: 0.8, current: 2 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'VIN', pins: ['R1.2'], class: 'power' }] })
    // Beside R2.1 (net N): a 0.8 mm track 0.4 mm from its edge would break clearance, so it necks to 0.25.
    k.build(doc)
    const pad = k.boardState(doc)!.board.pads.find((p) => p.ref === 'R2' && p.pin === '1')!
    const x = Math.max(...pad.outline.map((q) => q.x)) + 0.4
    doc = await run(doc, k, 'add_track', { net: 'VIN', layer: 'F.Cu', width: 0.25, points: [[x, -9.5], [x, -8]] })
    k.build(doc)
    let drc = await query(doc, k, 'run_drc', { rules: ['current_capacity'] })
    expect(drc.violations).toEqual([])
    doc = await run(doc, k, 'add_track', { net: 'VIN', layer: 'F.Cu', width: 0.25, points: [[x, -8], [x, 6]] })
    k.build(doc)
    drc = await query(doc, k, 'run_drc', { rules: ['current_capacity'] })
    expect(drc.violations).toHaveLength(1)
  })

  it('stackup copper and inner layers change the requirement', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } }, layers: 4 })
    doc = await run(doc, k, 'set_stackup', { preset: 'jlcpcb-4l-7628' })
    const outer = await query(doc, k, 'trace_width', { current: 1, layer: 'F.Cu', length: 100 })
    const inner = await query(doc, k, 'trace_width', { current: 1, layer: 'In1.Cu' })
    expect(outer.copper_um).toBe(35)
    expect(outer.min_width).toBeCloseTo(0.3, 2)
    expect(inner.copper_um).toBe(15.2)
    expect(inner.min_width).toBeGreaterThan(outer.min_width * 4)
    expect(outer.resistance_mohm).toBeGreaterThan(150)
    expect(outer.voltage_drop_mv).toBeCloseTo(outer.resistance_mohm, 0)
    const cap = await query(doc, k, 'trace_width', { width: 1, layer: 'F.Cu' })
    expect(cap.max_current).toBeGreaterThan(2)
    const hv = await query(doc, k, 'trace_width', { voltage: 325 })
    expect(hv.spacing.B2.mm).toBe(2.5)
    expect(hv.notes.join(' ')).toMatch(/IEC 62368-1/)
    await expect(query(doc, k, 'trace_width', {})).rejects.toThrow(/give current/)
    await expect(query(doc, k, 'trace_width', { current: 1, layer: 'In3.Cu' })).rejects.toThrow(/layers are/)
  })

  it('flags mains copper too close to another net and passes when far', async () => {
    const k = new Kernel()
    let doc = await board(k)
    doc = await run(doc, k, 'set_net_class', { name: 'mains', voltage: 325 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'L', pins: ['R1.1'], class: 'mains' }] })
    // 0.25 mm tracks 0.8 mm apart centre to centre: a 0.55 mm gap, fine for 0.2 mm, not for 325 V (2.5 mm, B2).
    doc = await run(doc, k, 'add_track', { net: 'L', layer: 'F.Cu', width: 0.25, points: [[-10, 5], [10, 5]] })
    doc = await run(doc, k, 'add_track', { net: 'N', layer: 'F.Cu', width: 0.25, points: [[-10, 5.8], [10, 5.8]] })
    k.build(doc)
    let drc = await query(doc, k, 'run_drc', { rules: ['hv_clearance', 'clearance'] })
    expect(drc.violations).toHaveLength(1)
    expect(drc.violations[0].rule).toBe('hv_clearance')
    expect(drc.violations[0].required).toBe(2.5)
    expect(drc.violations[0].message).toMatch(/IPC-2221.*IEC 62368-1/)

    // Conformal coating: column A6 (1.5 mm) applies.
    doc = await run(doc, k, 'set_board', { conformal_coating: true })
    k.build(doc)
    drc = await query(doc, k, 'run_drc', { rules: ['hv_clearance'] })
    expect(drc.violations[0].required).toBe(1.5)

    // Far apart: clean.
    doc.pcb!.tracks[1].points = [[-10, 9], [10, 9]]
    k.build(doc)
    drc = await query(doc, k, 'run_drc', { rules: ['hv_clearance', 'clearance'] })
    expect(drc.violations).toEqual([])
  })

  it('keeps existing behaviour without current or voltage', async () => {
    const k = new Kernel()
    let doc = await board(k)
    doc = await run(doc, k, 'add_track', { net: 'L', layer: 'F.Cu', width: 0.25, points: [[-10, 5], [10, 5]] })
    doc = await run(doc, k, 'add_track', { net: 'N', layer: 'F.Cu', width: 0.25, points: [[-10, 5.8], [10, 5.8]] })
    k.build(doc)
    const drc = await query(doc, k, 'run_drc', { rules: ['hv_clearance', 'clearance', 'current_capacity'] })
    expect(drc.violations).toEqual([])
  })
})
