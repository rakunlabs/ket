import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { servoSpec, servoTorque } from '../src/engine/servos'
import './setup'

function run(doc: Doc, cmd: string, args: unknown): Doc {
  return applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
}

async function exec(doc: Doc, cmd: string, args: unknown, k = new Kernel()): Promise<Doc> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc) }, a as never)
  return applyOp(doc, { cmd, args: a }).doc
}

async function query(doc: Doc, cmd: string, args: unknown = {}, k = new Kernel()): Promise<any> {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)
}

describe('servo std parts', () => {
  it('has datasheet specs and connectors', () => {
    const s = servoSpec('mg996r')
    expect(s.size).toBe('MG996R')
    expect(s.dims).toMatchObject({ L: 40.7, W: 19.7, top: 42.9, hole_x: 49.5, hole_y: 10 })
    expect(s.connectors.map((c) => c.name)).toEqual(expect.arrayContaining(['output', 'idler', 'mount', 'tab_output', 'tab_back', 'end_output']))
    expect(s.connectors.find((c) => c.name === 'output')!.origin).toEqual([0, 0, 42.9])
    expect(servoTorque('MG996R', 6).stall_kgcm).toBe(11)
    expect(servoTorque('MG996R', 4.8).stall_nm).toBeCloseTo(0.922, 3)
    expect(servoTorque('SG90').stall_kgcm).toBe(2.2)
    expect(servoSpec('STS3215').servo).toMatchObject({ rated_kgcm: { v: 6, kgcm: 6.5 } })
    expect(servoTorque('XL430-W250', 11.1).stall_nm).toBeCloseTo(1.4, 3)
  })

  it('builds a servo, horn and bracket by mates, with the bracket turning on the output', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'a', expr: 30 }] })
    doc = run(doc, 'std_part', { name: 'sv', kind: 'servo', size: 'MG996R' })
    doc = run(doc, 'std_part', { name: 'horn', kind: 'servo_horn', size: 'round_25T', mate: { to: 'sv', to_connector: { name: 'output' }, connector: { name: 'hub' }, kind: 'revolute', angle: 'a' } })
    doc = run(doc, 'std_part', { name: 'br', kind: 'servo_bracket', size: 'MG996R', length: 30, mate: { to: 'horn', to_connector: { name: 'top' }, connector: { name: 'horn' }, kind: 'fastened' } })
    const k = new Kernel()
    const b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    const bb = b.features.find((f) => f.name === 'sv')!.bbox!
    // Tabs reach 53.6 overall; height to the spline top.
    expect(bb[1][0] - bb[0][0]).toBeCloseTo(53.6, 1)
    expect(bb[1][2]).toBeCloseTo(42.9, 3)
    const c = await query(doc, 'list_connectors', { name: 'br', limit: 1 }, k)
    const end = c.std_part.connectors.find((x: { name: string }) => x.name === 'end')
    // The web sits 30 + 3 mm out from the axis, turned 30° with the horn.
    expect(Math.hypot(end.origin[0], end.origin[1])).toBeCloseTo(33, 3)
    expect((Math.atan2(end.origin[1], end.origin[0]) * 180) / Math.PI).toBeCloseTo(30, 3)
    const f = await query(doc, 'find_std_parts', { kind: 'servo', min_torque: 15, volts: 6 })
    expect(f.parts[0].size).toBe('LX-16A')
    expect(f.parts.map((p: { size: string }) => p.size)).not.toContain('MG996R')
  })
})

/**
 * A body plate and one 3-DOF leg of MG996R servos and U-brackets, out along
 * +X: coxa servo standing on the plate (yaw), its bracket turning on the
 * output, the femur servo on the bracket's end (pitch about -Y), its
 * bracket, the tibia servo and a long tibia bracket whose end is the foot.
 */
function hexLeg(doc: Doc, servo = 'MG996R'): Doc {
  doc = run(doc, 'set_parameters', {
    parameters: [
      { name: 'coxa_a', expr: 0 },
      { name: 'femur_a', expr: 0 },
      { name: 'tibia_a', expr: -90 },
    ],
  })
  doc = run(doc, 'cylinder', { name: 'body', r: 60, h: 10, translate: [0, 0, 100] })
  doc = run(doc, 'std_part', { name: 'coxa_sv', kind: 'servo', size: servo, mate: { to: 'body', to_connector: { point: [75, 0, 110], axis: [0, 0, 1] }, connector: { name: 'bottom' }, kind: 'fastened' } })
  doc = run(doc, 'std_part', { name: 'coxa_br', kind: 'servo_bracket', size: servo, mate: { to: 'coxa_sv', to_connector: { name: 'output' }, connector: { name: 'axis' }, kind: 'revolute', angle: 'coxa_a', limits: [-40, 40] } })
  doc = run(doc, 'std_part', { name: 'femur_sv', kind: 'servo', size: servo, mate: { to: 'coxa_br', to_connector: { name: 'end' }, connector: { name: 'end_back' }, kind: 'fastened', angle: 90 } })
  doc = run(doc, 'std_part', { name: 'femur_br', kind: 'servo_bracket', size: servo, length: 45, mate: { to: 'femur_sv', to_connector: { name: 'output' }, connector: { name: 'axis' }, kind: 'revolute', angle: 'femur_a', limits: [-80, 80] } })
  doc = run(doc, 'std_part', { name: 'tibia_sv', kind: 'servo', size: servo, mate: { to: 'femur_br', to_connector: { name: 'end' }, connector: { name: 'end_back' }, kind: 'fastened', angle: 90 } })
  doc = run(doc, 'std_part', { name: 'tibia_br', kind: 'servo_bracket', size: servo, length: 80, mate: { to: 'tibia_sv', to_connector: { name: 'output' }, connector: { name: 'axis' }, kind: 'revolute', angle: 'tibia_a', limits: [-150, 0] } })
  return doc
}

const LEG = ['coxa_br', 'femur_br', 'tibia_br']
const FOOT = { body: 'tibia_br', connector: 'end' }
const SUFFIXES = ['', '_2', '_3', '_4', '_5', '_6']

async function footAt(doc: Doc, k: Kernel, body = 'tibia_br'): Promise<number[]> {
  const c = await query(doc, 'list_connectors', { name: body, limit: 1 }, k)
  return c.std_part.connectors.find((x: { name: string }) => x.name === 'end').origin
}

describe('legged robots', () => {
  it('table() and interp() expressions', async () => {
    const { evaluate } = await import('../src/engine/expr')
    const ev = (s: string, t = 0) => evaluate(s, (n) => (n === 't' ? t : undefined))
    expect(ev('table(t, 2, 0, 10, 20, 10)', 0)).toBe(0)
    expect(ev('table(t, 2, 0, 10, 20, 10)', 0.25)).toBeCloseTo(5)
    expect(ev('table(t, 2, 0, 10, 20, 10)', 1)).toBeCloseTo(20)
    expect(ev('table(t, 2, 0, 10, 20, 10)', 1.75)).toBeCloseTo(5)
    expect(ev('table(t, 2, 0, 10, 20, 10)', 2.5)).toBeCloseTo(10)
    expect(ev('table(t, 2, 0, 10, 20, 10)', -0.5)).toBeCloseTo(10)
    expect(ev('interp(t, 0, 0, 10, 100, 20, 0)', 5)).toBeCloseTo(50)
    expect(ev('interp(t, 0, 0, 10, 100, 20, 0)', 25)).toBe(0)
    expect(() => ev('interp(t, 0, 0, 0, 1)')).toThrow(/increase/)
  })

  it('solve_ik reaches a reachable target within 0.1 mm and reports an unreachable one', async () => {
    const doc = hexLeg(emptyDoc())
    const k = new Kernel()
    const b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    // A target the leg reaches by construction: the foot with the joints at other angles.
    const posed = run(doc, 'set_parameters', { parameters: [{ name: 'coxa_a', expr: 20 }, { name: 'femur_a', expr: 25 }, { name: 'tibia_a', expr: -70 }] })
    const kp = new Kernel()
    kp.build(posed)
    const target = await footAt(posed, kp)
    const r = await query(doc, 'solve_ik', { joints: LEG, foot: FOOT, target }, k)
    expect(r.reachable).toBe(true)
    expect(r.error).toBeLessThan(0.1)
    // Built at the answer, the foot is at the target.
    const solved = run(doc, 'set_parameters', { parameters: Object.entries(r.set_parameters).map(([name, expr]) => ({ name, expr })) })
    const ks = new Kernel()
    ks.build(solved)
    const got = await footAt(solved, ks)
    expect(Math.hypot(got[0] - target[0], got[1] - target[1], got[2] - target[2])).toBeLessThan(0.1)
    const far = await query(doc, 'solve_ik', { joints: LEG, foot: FOOT, target: [600, 0, 0] }, k)
    expect(far.reachable).toBe(false)
    expect(far.error).toBeGreaterThan(100)
    expect(far.hint).toMatch(/out of reach/)
    await expect(query(doc, 'solve_ik', { joints: ['femur_br', 'coxa_br'], foot: FOOT, target }, k)).rejects.toThrow(/not mated .* onto "femur_br"/)
    const ws = await query(doc, 'leg_workspace', { joints: LEG, foot: FOOT, steps: 9 }, k)
    expect(ws.ground_envelope.touching).toBeGreaterThan(0)
    expect(ws.ground_envelope.stride_max).toBeGreaterThan(20)
  })

  it('repeats a leg six times, walks a tripod gait and sizes the servos', async () => {
    let doc = hexLeg(emptyDoc())
    doc = run(doc, 'repeat_assembly', { features: ['coxa_sv', 'coxa_br', 'femur_sv', 'femur_br', 'tibia_sv', 'tibia_br'], params: ['coxa_a', 'femur_a', 'tibia_a'], polar: { count: 6 } })
    expect(doc.parameters.map((p) => p.name)).toContain('femur_a_4')
    let k = new Kernel()
    let b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    // The fourth leg points along -X, posed like the first.
    const f1 = await footAt(doc, k)
    const f4 = await footAt(doc, k, 'tibia_br_4')
    expect(f4[0]).toBeCloseTo(-f1[0], 3)
    expect(f4[1]).toBeCloseTo(-f1[1], 3)
    expect(f4[2]).toBeCloseTo(f1[2], 3)
    doc = await exec(doc, 'set_gait', { legs: [{ name: 'L', joints: LEG, foot: FOOT, copies: SUFFIXES }], gait: 'tripod', stride: 30, step_height: 20, samples: 16 }, k)
    const g = doc.robot!.gait!
    const rep = g.report as any
    expect(rep.duty_factor).toBe(0.5)
    expect(rep.min_feet_down).toBe(3)
    expect(rep.unreachable).toBeUndefined()
    expect(rep.min_stability_margin).toBeGreaterThan(0)
    expect(rep.foot_slip).toBeLessThan(1)
    // Neighbouring legs are out of phase: a tripod.
    expect(new Set([rep.phases.L, rep.phases.L_3, rep.phases.L_5]).size).toBe(1)
    expect(rep.phases.L_2).not.toBe(rep.phases.L)
    const femur = doc.features.find((f) => f.name === 'femur_br')!
    expect(String((femur as any).mate.angle)).toMatch(/^table\(gait_t, 1\.2, /)
    expect(doc.motion?.drive).toMatchObject({ param: 'gait_t', mode: 'loop', range: [0, 1.2] })
    // Built at gait_t = 0 every leg holds together and Play moves the joints.
    k = new Kernel()
    b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    const plan = await query(doc, 'get_motion', {}, k)
    expect(plan.param).toBe('gait_t')
    expect(plan.moves.some((m: { body: string }) => m.body === 'tibia_br_6')).toBe(true)

    // Servo sizing: MG996R is enough for a 0.6 kg hexapod at these levers, SG90 is not; at 1 kg the femur is past 50 % of stall.
    const ok = await query(doc, 'joint_torques', { mass: 600 }, k)
    expect(ok.cases.join(' ')).toMatch(/gait tripod.*m·g·0.5/)
    expect(ok.cases.join(' ')).toMatch(/crouch/)
    const femurRow = ok.joints.find((r: { joint: string }) => r.joint === 'femur_br')
    expect(femurRow.servo.name).toBe('MG996R')
    expect(femurRow.foot_force_n).toBeCloseTo(0.6 * 9.81 / 2, 2)
    // The coxa yaws about a vertical axis: no gravity torque.
    expect(ok.joints.find((r: { joint: string }) => r.joint === 'coxa_br').static_nm).toBeLessThan(1e-6)
    expect(ok.ok).toBe(true)
    const servos = Object.fromEntries(SUFFIXES.flatMap((s) => LEG.map((j) => [j + s, 'SG90'])))
    const weak = await query(doc, 'joint_torques', { mass: 600, servos }, k)
    expect(weak.ok).toBe(false)
    expect(weak.too_weak.join(' ')).toMatch(/femur_br: SG90/)
    expect(weak.joints.find((r: { joint: string }) => r.joint === 'femur_br').enough).not.toBe('SG90')
    const heavy = await query(doc, 'joint_torques', { mass: 1000 }, k)
    expect(heavy.ok).toBe(false)
    expect(heavy.too_weak.join(' ')).toMatch(/femur_br.*MG996R/)
  }, 120000)
})
