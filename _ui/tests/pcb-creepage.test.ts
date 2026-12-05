import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { creepageNeed, iecCreepage } from '../src/engine/pcb/creepage'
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

// Two 0603 resistors in a row: R1.2 (L) and R2.1 (VCC) face each other `gap` mm apart.
async function board(k: Kernel, gap: number) {
  let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 40, h: 30 } } })
  doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R1', at: [-5, 0] })
  doc = await run(doc, k, 'add_component', { footprint_name: '0603', ref: 'R2', at: [5, 0] })
  doc = await run(doc, k, 'connect', { nets: [{ name: 'L', pins: ['R1.2'] }, { name: 'VCC', pins: ['R2.1'] }, { name: 'N', pins: ['R1.1'] }, { name: 'GND', pins: ['R2.2'] }] })
  k.build(doc)
  const pads = (await localKernel(k, doc).board())!.board.pads
  const p1 = pads.find((p) => p.ref === 'R1' && p.pin === '2')!
  const p2 = pads.find((p) => p.ref === 'R2' && p.pin === '1')!
  const right1 = Math.max(...p1.outline.map((q) => q.x))
  const left2 = Math.min(...p2.outline.map((q) => q.x))
  // Move R2 so the gap is exact.
  doc = await run(doc, k, 'move_component', { moves: [{ ref: 'R2', at: [5 - (left2 - right1 - gap), 0] }] })
  k.build(doc)
  const halfH = Math.max(...p1.outline.map((q) => q.y))
  return { doc, halfH, x1: right1 }
}

describe('creepage', () => {
  it('IEC 62368-1 table and how voltages map to it', () => {
    expect(iecCreepage(230)).toBe(2.5)
    expect(iecCreepage(250)).toBe(2.5)
    expect(iecCreepage(251)).toBe(3.2)
    expect(iecCreepage(2000)).toBeUndefined()
    const mains = { name: 'mains', track: 0.25, clearance: 0.2, via_drill: 0.3, via_diameter: 0.6, voltage: 325, creepage: 'ac' as const }
    // 325 V peak / √2 = 229.8 V rms → 250 V row: 2.5 mm.
    expect(creepageNeed(mains, undefined)?.mm).toBe(2.5)
    expect(creepageNeed({ ...mains, creepage: 'dc' }, undefined)?.mm).toBe(4)
    expect(creepageNeed({ ...mains, creepage: 6.4 }, undefined)?.mm).toBe(6.4)
    expect(creepageNeed(mains, { ...mains, name: 'other' })).toBeUndefined()
    expect(creepageNeed({ ...mains, voltage: 3000, creepage: 'dc' }, undefined)?.error).toMatch(/give creepage in mm/)
  })

  it('measures the straight gap, and the way around a slot', async () => {
    const k = new Kernel()
    let { doc, halfH, x1 } = await board(k, 3)
    const q = await query(doc, k, 'creepage', { a: 'L', b: 'VCC' })
    expect(q.clearance).toBeCloseTo(3, 3)
    expect(q.creepage).toBeCloseTo(3, 3)
    expect(q.required).toBeNull()
    expect(q.layers[0].between).toEqual(['R1.2', 'R2.1'])

    // A 1 mm slot across the line, 6 mm long (y from -3 to 3), centred in the gap.
    const mid = x1 + 1.5
    doc = await run(doc, k, 'add_isolation_slot', { name: 'iso', from: [mid, -3], to: [mid, 3] })
    k.build(doc)
    const s = await query(doc, k, 'creepage', { a: 'L', b: 'VCC' })
    expect(s.clearance).toBeCloseTo(3, 3)
    // The path has to cross x = mid above the slot's round end (y ≥ 3.5) or below it: at least
    // twice the distance from the pad corner (1.5 mm away, at height halfH) to that point; the
    // shortest path wraps around the round end, a little longer than through its top point.
    const lower = 2 * Math.hypot(1.5, 3.5 - halfH)
    expect(s.creepage).toBeGreaterThanOrEqual(lower - 1e-6)
    expect(s.creepage).toBeLessThan(lower + 0.3)
    const path: [number, number][] = s.layers[0].path
    expect(Math.max(...path.map((p) => Math.abs(p[1])))).toBeGreaterThanOrEqual(3.5 - 1e-6)

    // try_slot measures a slot that is not on the board.
    const t = await query(doc, k, 'creepage', { a: 'L', b: 'VCC', try_slot: { from: [mid, -5], to: [mid, 5] } })
    expect(t.creepage).toBeGreaterThan(s.creepage + 2)
  })

  it('DRC creepage fails without a slot and passes with one', async () => {
    const k = new Kernel()
    let { doc, x1 } = await board(k, 3)
    // 325 V peak mains, AC: 2.5 mm creepage. Ask for 5 mm (reinforced) explicitly.
    doc = await run(doc, k, 'set_net_class', { name: 'mains', voltage: 325, creepage: 5, clearance: 0.2 })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'L', pins: ['R1.2'], class: 'mains' }] })
    k.build(doc)
    let drc = await query(doc, k, 'run_drc', { rules: ['creepage'] })
    const v = drc.violations.filter((x: any) => x.objects.includes('R2.1'))
    expect(v).toHaveLength(1)
    expect(v[0].measured).toBeCloseTo(3, 3)
    expect(v[0].required).toBe(5)
    expect(v[0].message).toMatch(/human must verify/)
    expect(v[0].fix).toMatch(/add_isolation_slot \{ name: "iso_L_VCC", from: \[/)

    const problems = await query(doc, k, 'get_problems')
    expect(JSON.stringify(problems)).toMatch(/creepage/)

    // Mill the suggested slot: the path now goes around it.
    const m = v[0].fix.match(/from: \[([^\]]+)\], to: \[([^\]]+)\]/)
    const from = m[1].split(',').map(Number)
    const to = m[2].split(',').map(Number)
    expect(from[0]).toBeCloseTo(x1 + 1.5, 1)
    doc = await run(doc, k, 'add_isolation_slot', { name: 'iso', from, to })
    k.build(doc)
    drc = await query(doc, k, 'run_drc', { rules: ['creepage'] })
    expect(drc.violations.filter((x: any) => x.objects.includes('R2.1'))).toEqual([])
    const q = await query(doc, k, 'creepage', { a: 'L', b: 'VCC' })
    expect(q.required).toBe(5)
    expect(q.ok).toBe(true)
    expect(q.creepage).toBeGreaterThanOrEqual(5)
  })

  it('uses the IEC table from the class voltage', async () => {
    const k = new Kernel()
    let { doc } = await board(k, 2)
    doc = await run(doc, k, 'set_net_class', { name: 'mains', voltage: 325, creepage: 'ac' })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'L', pins: ['R1.2'], class: 'mains' }] })
    k.build(doc)
    const q = await query(doc, k, 'creepage', { a: 'L', b: 'VCC' })
    expect(q.required).toBe(2.5)
    expect(q.basis).toMatch(/IEC 62368-1.*229\.8 V rms/)
    expect(q.ok).toBe(false)
    expect(q.layers[0].suggest_slot.from).toHaveLength(2)
  })
})
