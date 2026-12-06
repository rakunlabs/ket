import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { batteryPlan, cellVoltageAt, packFromCells, packVoltage, runtime, sag } from '../src/engine/batteries'
import { Kernel } from '../src/engine/kernel'
import { stdSpec } from '../src/engine/stdparts'
import './setup'

function run(doc: Doc, cmd: string, args: unknown): Doc {
  return applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
}

async function query(doc: Doc, cmd: string, args: unknown = {}, k = new Kernel()): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)
}

type Option = { option: string; config: string; chemistry: string; capacity_mah: number; runtime_h: number; peak_margin: number; std_part?: { size: string }; rails: { device: string; feed: string; out_v?: number; note: string }[]; warnings?: string[]; charge: string; protection: string[] }

describe('battery arithmetic', () => {
  it('pack voltages per chemistry', () => {
    expect(packVoltage('li-ion', 2)).toMatchObject({ nominal: 7.2, full: 8.4, cutoff: 6 })
    expect(packVoltage('lipo', 3)).toMatchObject({ nominal: 11.1, full: 12.6 })
    expect(packVoltage('lihv', 1).full).toBe(4.35)
    expect(packVoltage('lifepo4', 4)).toMatchObject({ nominal: 12.8, full: 14.6, cutoff: 10 })
    expect(packVoltage('nimh', 4).nominal).toBe(4.8)
    expect(packVoltage('alkaline', 4).nominal).toBe(6)
    expect(cellVoltageAt('li-ion', 1)).toBe(4.2)
    expect(cellVoltageAt('li-ion', 0)).toBe(3)
  })

  it('packs from cells, runtime and sag', () => {
    const p = packFromCells('18650-P28A', 2, 2)
    expect(p.capacity_mah).toBe(5600)
    expect(p.max_cont_a).toBe(70)
    expect(p.energy_wh).toBeCloseTo(40.3, 1)
    expect(p.mass_g).toBeGreaterThan(4 * 46)
    expect(p.voltage.full).toBe(8.4)
    expect(runtime(2200, 6)).toBeCloseTo(0.2933, 3)
    expect(runtime(1000, 0.02, 1)).toBe(50)
    expect(sag(20, 0.02)).toBeCloseTo(0.4, 6)
    expect(() => packFromCells('18650', 0)).toThrow(/whole numbers/)
  })
})

describe('battery_plan', () => {
  it('an 18-servo hexapod: 2S LiPo ≥ 2200 mAh or 2S high-drain cells, with UBECs for 6 V servos', () => {
    const r = batteryPlan({
      devices: [
        { name: 'MG996R servos', volts_min: 4.8, volts_max: 6.8, avg_a: 6, peak_a: 20 },
        { name: 'logic 5V', volts_min: 4.75, volts_max: 5.25, avg_a: 0.5, peak_a: 1 },
      ],
      limit: 12,
    }) as { options: Option[]; rejected: string[] }
    const opts = r.options
    const lipo2s = opts.find((o) => o.chemistry === 'lipo' && o.config === '2S1P')
    expect(lipo2s).toBeDefined()
    expect(lipo2s!.capacity_mah).toBeGreaterThanOrEqual(2200)
    expect(lipo2s!.peak_margin).toBeGreaterThanOrEqual(1)
    const servo = lipo2s!.rails.find((x) => x.device === 'MG996R servos')!
    expect(servo.feed).toBe('buck')
    expect(servo.note).toMatch(/UBEC/)
    expect(lipo2s!.warnings!.join(' ')).toMatch(/8\.4 V/)
    expect(lipo2s!.warnings!.join(' ')).toMatch(/balance/)
    const ion2s = opts.find((o) => o.chemistry === 'li-ion' && o.config.startsWith('2S'))
    expect(ion2s).toBeDefined()
    expect(ion2s!.protection.join(' ')).toMatch(/BMS/)
    // The 1300 mAh 20C pack cannot give the peak.
    expect(r.rejected.join(' ')).toMatch(/LiPo-2S-1300.*over its/)
    // A 6 V servo is never fed straight from lithium 2S.
    for (const o of opts) if (o.chemistry === 'lipo' || o.chemistry === 'li-ion') expect(o.rails[0].feed).not.toBe('direct')
  })

  it('a 3.3 V IoT sensor at 20 mA: 1S lithium with an LDO, or AA cells', () => {
    const r = batteryPlan({ load: { avg_a: 0.02, peak_a: 0.25, volts_min: 3.0, volts_max: 3.6 }, limit: 12 }) as { options: Option[] }
    const one = r.options.find((o) => (o.chemistry === 'lipo' || o.chemistry === 'li-ion') && o.config === '1S1P')!
    expect(one).toBeDefined()
    expect(one.rails[0].feed).toBe('ldo')
    expect(one.rails[0].out_v).toBe(3.3)
    expect(one.charge).toMatch(/MCP73831|TP4056/)
    expect(r.options.some((o) => o.option.includes('AA'))).toBe(true)
    // Runtime: 500 mAh at 20 mA ≈ 20 h.
    const pouch = r.options.find((o) => o.std_part?.size === 'LiPo-1S-500')
    if (pouch) expect(pouch.runtime_h).toBeGreaterThan(15)
  })

  it('filters by runtime and mass, and says when nothing fits', () => {
    const r = batteryPlan({ load: { avg_a: 0.5, peak_a: 1, volts_min: 3.3, volts_max: 5.5 }, runtime_h: 4 }) as { options: Option[] }
    for (const o of r.options) expect(o.runtime_h).toBeGreaterThanOrEqual(4)
    const none = batteryPlan({ load: { avg_a: 5, peak_a: 50, volts_min: 11, volts_max: 13 }, max_mass_g: 20 }) as { options: Option[]; hint?: string }
    expect(none.options).toHaveLength(0)
    expect(none.hint).toMatch(/nothing fits/)
    expect(() => batteryPlan({})).toThrow(/give load/)
  })

  it('runs as a query', async () => {
    const r = await query(emptyDoc(), 'battery_plan', { load: { avg_a: 0.003, peak_a: 0.012, volts_min: 2.2, volts_max: 3.6 } })
    expect(r.options.some((o: Option) => o.std_part?.size === 'CR2032')).toBe(true)
  })
})

describe('battery std parts', () => {
  it('cells and packs have real sizes, mass and data', () => {
    const c = stdSpec('battery', '18650-P28A')
    expect(c.dims).toMatchObject({ d: 18.4, h: 65.2 })
    expect(c.mass_g).toBe(46)
    expect(c.battery).toMatchObject({ max_cont_a: 35, capacity_mah: 2800 })
    expect(c.connectors.map((x) => x.name)).toEqual(expect.arrayContaining(['axis', 'positive', 'negative']))
    const p = stdSpec('battery', 'lipo-2s-2200')
    expect(p.size).toBe('LiPo-2S-2200')
    expect(p.dims).toMatchObject({ L: 104, W: 35, T: 17 })
    expect(p.battery).toMatchObject({ config: '2S1P', max_cont_a: 55 })
    expect((p.battery!.volts as { full: number }).full).toBe(8.4)
    expect(stdSpec('battery', 'CR2032').dims).toMatchObject({ d: 20, h: 3.2 })
    expect(stdSpec('battery', 'AA').dims.d).toBe(14.5)
    expect(() => stdSpec('battery', 'nope')).toThrow(/sizes:/)
    const h = stdSpec('battery_holder', '18650x2')
    expect(h.connectors.map((x) => x.name)).toEqual(expect.arrayContaining(['slot_1', 'slot_2', 'bottom']))
  })

  it('builds, mates a cell into a holder and weighs by catalogue', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'std_part', { name: 'holder', kind: 'battery_holder', size: '18650x1' })
    doc = run(doc, 'std_part', { name: 'cell', kind: 'battery', size: '18650-30Q', mate: { to: 'holder', to_connector: { name: 'slot_1' }, connector: { name: 'axis' }, kind: 'concentric' } })
    doc = run(doc, 'std_part', { name: 'pack', kind: 'battery', size: 'LiPo-2S-2200', translate: [0, 60, 0] })
    const k = new Kernel()
    const b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    const cell = b.features.find((f) => f.name === 'cell')!.bbox!
    // Lying along X in the holder, its axis 1 + 9.2 mm above the base.
    expect(cell[1][0] - cell[0][0]).toBeCloseTo(65, 0)
    expect((cell[0][2] + cell[1][2]) / 2).toBeCloseTo(1 + 9.2, 1)
    const pack = b.features.find((f) => f.name === 'pack')!.bbox!
    expect(pack[1][2] - pack[0][2]).toBeCloseTo(17, 3)
    expect(pack[1][1] - pack[0][1]).toBeCloseTo(35, 3)
    const m = await query(doc, 'mass_properties', {}, k)
    const by = Object.fromEntries(m.bodies.map((x: { name: string; mass: number }) => [x.name, x.mass]))
    expect(by.cell).toBe(46)
    expect(by.pack).toBe(130)
    expect(by.holder).toBe(8)
    const f = await query(doc, 'find_std_parts', { kind: 'battery', text: '21700' })
    expect(f.parts.length).toBeGreaterThanOrEqual(5)
    expect(f.parts[0].battery.volts.full).toBe(4.2)
    const bom = await query(doc, 'get_bom', {}, k)
    expect(bom.standard_parts.some((x: { kind: string }) => x.kind === 'battery')).toBe(true)
  })
})

describe('batteries handbook', () => {
  it('reads the book and finds paragraphs', async () => {
    const list = await query(emptyDoc(), 'handbook', { book: 'batteries' })
    expect(list.topics.map((t: { topic: string }) => t.topic)).toEqual(expect.arrayContaining(['rules', 'chemistries', 'sizing', 'safety', 'charging', 'wiring', 'mounting', 'pcb']))
    const hit = await query(emptyDoc(), 'handbook', { book: 'batteries', find: 'BQ25887' })
    expect(hit.count).toBeGreaterThan(0)
  })
})
