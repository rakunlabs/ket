import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { ACTUATORS, actuatorSpec, peakTorqueAt, noloadRadS } from '../src/engine/actuators'
import { armPlan } from '../src/engine/arm'
import { batteryPlan } from '../src/engine/batteries'
import { Kernel } from '../src/engine/kernel'
import { stdCatalog } from '../src/engine/stdparts'
import './setup'

function run(doc: Doc, cmd: string, args: unknown): Doc {
  return applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
}

async function query(doc: Doc, cmd: string, args: unknown = {}, k = new Kernel()): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)
}

describe('QDD actuators', () => {
  it('has sane datasheet data', () => {
    for (const [k, a] of Object.entries(ACTUATORS)) {
      expect(a.peak_nm, k).toBeGreaterThan(a.rated_nm)
      expect(a.peak_a, k).toBeGreaterThan(a.rated_a)
      expect(a.mass, k).toBeGreaterThan(100)
      expect(a.D, k).toBeGreaterThan(a.output.pcd)
      expect(a.volts_range[0], k).toBeLessThanOrEqual(a.volts)
      expect(a.volts_range[1], k).toBeGreaterThanOrEqual(a.volts)
      // Torque density of real single-stage QDD actuators: 10-60 N·m/kg peak.
      const dens = a.peak_nm / (a.mass / 1000)
      expect(dens, k).toBeGreaterThan(10)
      if (a.ratio <= 10) expect(dens, k).toBeLessThan(60)
    }
    const ak = ACTUATORS['AK70-10']
    expect(ak).toMatchObject({ ratio: 10, rated_nm: 8.3, peak_nm: 24.8, mass: 621 })
    expect(ak.output).toMatchObject({ pcd: 25, n: 6, screw: 'M3' })
    // Torque-speed: full peak at low speed, nothing at no-load, half the voltage halves the speed.
    expect(peakTorqueAt(ak, 1)).toBe(24.8)
    expect(peakTorqueAt(ak, noloadRadS(ak))).toBe(0)
    expect(noloadRadS(ak, 24)).toBeCloseTo(noloadRadS(ak) / 2, 6)
  })

  it('is a std_part with connectors, catalogue mass and a solid', async () => {
    const s = actuatorSpec('gim8108-8')
    expect(s.size).toBe('GIM8108-8')
    expect(s.mass_g).toBe(396)
    expect(s.connectors.map((c) => c.name)).toEqual(expect.arrayContaining(['output', 'mount', 'axis', 'side', 'output_hole', 'mount_hole']))
    expect(s.connectors.find((c) => c.name === 'output')!.origin).toEqual([0, 0, 55])
    expect(stdCatalog('actuator').length).toBe(Object.keys(ACTUATORS).length)
    let doc = emptyDoc()
    doc = run(doc, 'std_part', { name: 'j1', kind: 'actuator', size: 'AK70-10' })
    const k = new Kernel()
    const b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    const bb = b.features.find((f) => f.name === 'j1')!.bbox!
    expect(bb[1][2]).toBeCloseTo(50.25, 2)
    expect(bb[1][1] - bb[0][1]).toBeCloseTo(89, 1)
    const m = await query(doc, 'mass_properties', { names: ['j1'] }, k).catch(() => undefined)
    if (m?.bodies) expect(JSON.stringify(m)).toMatch(/621/)
    const f = await query(doc, 'find_std_parts', { kind: 'actuator', min_torque: 20, volts: 24 })
    expect(f.parts.length).toBeGreaterThan(2)
    expect(f.parts.every((p: { actuator: { peak_nm: number } }) => p.actuator.peak_nm >= 20)).toBe(true)
    const masses = f.parts.map((p: { actuator: { mass_g: number } }) => p.actuator.mass_g)
    expect([...masses].sort((x, y) => x - y)).toEqual(masses)
    const r = await query(doc, 'find_std_parts', { kind: 'actuator', min_rated: 15 })
    expect(r.parts.map((p: { size: string }) => p.size)).toContain('AK10-9')
  })
})

describe('arm_plan', () => {
  it('sizes a 6-DOF 0.6 m arm for 1 kg: shoulder biggest, wrist light', () => {
    const r = armPlan({ reach: 0.6, payload_kg: 1 }) as any
    expect(r.ok).toBe(true)
    const j = Object.fromEntries(r.joints.map((x: any) => [x.joint, x]))
    // Shoulder static by hand: (1 + 0.3) kg × 9.81 × 0.6 m + links 0.15 kg at 0.125 and 0.375 m + outboard actuators.
    const outboard = ['elbow', 'wrist_roll_1', 'wrist_pitch', 'wrist_roll_2'].reduce((s, n) => s + (j[n].mass_g / 1000) * 9.81 * j[n].axis_m, 0)
    expect(j.shoulder.static_nm).toBeCloseTo(1.3 * 9.81 * 0.6 + 0.15 * 9.81 * 0.5 + outboard, 1)
    expect(j.shoulder.static_nm).toBeGreaterThan(j.elbow.static_nm)
    expect(j.elbow.static_nm).toBeGreaterThan(j.wrist_pitch.static_nm)
    expect(j.shoulder.rated_nm).toBeGreaterThanOrEqual(j.shoulder.need_rated_nm)
    const peak = (n: string) => ACTUATORS[j[n].actuator].peak_nm
    for (const n of ['base_yaw', 'elbow', 'wrist_roll_1', 'wrist_pitch', 'wrist_roll_2']) expect(peak('shoulder')).toBeGreaterThanOrEqual(peak(n))
    expect(j.wrist_pitch.mass_g).toBeLessThan(j.shoulder.mass_g)
    expect(r.mass_kg.total).toBeGreaterThan(1.5)
    expect(r.mass_kg.total).toBeLessThan(6)
    expect(r.actuator_cost_usd).toBeGreaterThan(500)
    expect(r.power.peak_bus_a).toBeGreaterThan(0)
  })

  it('a counterbalance lets a smaller shoulder do; a too-heavy payload warns', () => {
    const plain = armPlan({ reach: 0.6, payload_kg: 1 }) as any
    const cb = armPlan({ reach: 0.6, payload_kg: 1, counterbalance: 0.6 }) as any
    const sh = (r: any) => r.joints.find((x: any) => x.joint === 'shoulder')
    expect(sh(cb).static_nm).toBeLessThan(sh(plain).static_nm * 0.5)
    expect(ACTUATORS[sh(cb).actuator].mass).toBeLessThanOrEqual(ACTUATORS[sh(plain).actuator].mass)
    const heavy = armPlan({ reach: 0.6, payload_kg: 8 }) as any
    expect(heavy.ok).toBe(false)
    expect(heavy.warnings.join(' ')).toMatch(/shoulder: no actuator .*counterbalance/)
    // A given actuator that is too small is reported, not replaced.
    const forced = armPlan({ reach: 0.6, payload_kg: 1, actuators: { shoulder: 'AK60-6' } }) as any
    expect(sh(forced).actuator).toBe('AK60-6')
    expect(sh(forced).ok).toBe(false)
    expect(sh(forced).why).toMatch(/rated 3 N·m/)
    expect(() => armPlan({ payload_kg: 1 })).toThrow(/reach/)
    expect(() => armPlan({ reach: 0.6, payload_kg: 1, actuators: { knee: 'AK70-10' } })).toThrow(/no joint "knee"/)
  })

  it('a belt stage after a cheap actuator: torque × ratio × efficiency, speed ÷ ratio', () => {
    const gim = { base_yaw: 'GIM6010-8', shoulder: 'GIM8108-8', elbow: 'GIM8108-8', wrist_roll_1: 'GIM6010-8', wrist_pitch: 'GIM6010-8', wrist_roll_2: 'GIM6010-8' }
    const bare = armPlan({ reach: 0.6, payload_kg: 1, actuators: gim }) as any
    expect(bare.joints.find((j: any) => j.joint === 'shoulder').ok).toBe(false)
    const belt = armPlan({ reach: 0.6, payload_kg: 1, actuators: gim, reduction: { shoulder: 3, elbow: 2 } }) as any
    const sh = belt.joints.find((j: any) => j.joint === 'shoulder')
    expect(sh.ok).toBe(true)
    expect(sh.reduction).toBe(3)
    expect(sh.rated_nm).toBeCloseTo(ACTUATORS['GIM8108-8'].rated_nm * 3 * 0.9, 6)
    expect(belt.ok).toBe(true)
    expect(() => armPlan({ reach: 0.6, payload_kg: 1, reduction: { hip: 2 } })).toThrow(/no joint "hip"/)
  })

  it('battery_plan ranks 6S packs for a 24 V arm with high peaks', () => {
    const r = batteryPlan({ load: { avg_a: 15, peak_a: 120, volts_min: 20, volts_max: 26 }, chemistry: ['lipo'] }) as { options: { std_part?: { size: string } }[] }
    const sizes = r.options.map((o) => o.std_part?.size)
    expect(sizes).toContain('LiPo-6S-5000')
    expect(sizes).not.toContain('LiPo-3S-5000')
  })
})

describe('arm_torques', () => {
  it('reads the gravity torque of a modelled arm from its mates', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'q1', expr: 0 }, { name: 'q2', expr: 0 }] })
    doc = run(doc, 'box', { name: 'base', size: [120, 120, 20] })
    // Shoulder actuator with its axis along Y, standing on the base.
    doc = run(doc, 'std_part', { name: 'sh', kind: 'actuator', size: 'AK70-10', axis: '-Y', translate: [0, 25, 100] })
    doc = run(doc, 'box', { name: 'upper', size: [300, 20, 20], translate: [150, 0, -10] })
    doc = run(doc, 'transform', { name: 'upper_j', target: 'upper', mate: { to: 'sh', to_connector: { name: 'output' }, connector: { point: [0, 0, 0], axis: [0, -1, 0] }, kind: 'revolute', angle: 'q1', limits: [-90, 90] } })
    const k = new Kernel()
    const b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    const r = await query(doc, 'arm_torques', { joints: ['upper_j'], payload_kg: 1, steps: 13 }, k)
    const j = r.joints[0]
    expect(j.actuator).toBe('AK70-10')
    // 1 kg at ≈ 0.3 m plus the PLA bar (0.3 × 0.02 × 0.02 m³ × 1240 kg/m³ ≈ 0.149 kg at 0.15 m): ≈ 3.16 N·m stretched out.
    expect(j.worst_nm).toBeGreaterThan(3)
    expect(j.worst_nm).toBeLessThan(3.4)
    expect(Math.abs(j.as_built_nm)).toBeLessThanOrEqual(j.worst_nm + 1e-9)
    expect(j.ok).toBe(true)
    // Driven by belt from another actuator (a GIM8108-8 at 2:1): its torque × 2 × 0.9.
    doc = run(doc, 'std_part', { name: 'far', kind: 'actuator', size: 'GIM8108-8', translate: [0, 200, 0] })
    k.build(doc)
    const r2 = await query(doc, 'arm_torques', { joints: ['upper_j'], payload_kg: 1, steps: 5, drives: { upper_j: { actuator: 'far', reduction: 2 } } }, k)
    expect(r2.joints[0].actuator).toBe('GIM8108-8')
    expect(r2.joints[0].reduction).toBe(2)
    expect(r2.joints[0].rated_nm).toBeCloseTo(7.5 * 2 * 0.9, 6)
    // A catalogue size works as well; unknown names say what to give.
    const r3 = await query(doc, 'arm_torques', { joints: ['upper_j'], payload_kg: 1, steps: 5, drives: { upper_j: { actuator: 'AK80-9', reduction: 1 } } }, k)
    expect(r3.joints[0].actuator).toBe('AK80-9')
    await expect(query(doc, 'arm_torques', { joints: ['upper_j'], steps: 5, drives: { upper_j: { actuator: 'nope' } } }, k)).rejects.toThrow(/neither an actuator std_part/)
    // A spring carrying 60 % leaves 40 % for the actuator.
    const r4 = await query(doc, 'arm_torques', { joints: ['upper_j'], payload_kg: 1, steps: 5, counterbalance: { upper_j: 0.6 } }, k)
    expect(r4.joints[0].unbalanced_worst_nm).toBeCloseTo(j.worst_nm, 2)
    expect(r4.joints[0].worst_nm).toBeCloseTo(j.worst_nm * 0.4, 2)
    await expect(query(doc, 'arm_torques', { joints: ['upper_j'], steps: 5, counterbalance: { elbow: 0.5 } }, k)).rejects.toThrow(/not one of the joints/)
  }, 60000)
})
