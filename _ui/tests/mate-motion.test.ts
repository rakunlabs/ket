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

/** Where a point of a body goes at parameter value v. */
function at(plan: MotionPlan, body: string, p: [number, number, number], v: number) {
  const mv = plan.moves.find((m) => m.body === body)!
  const pose = drivenPose(mv, v - plan.base)
  const r = rotate(pose.q, p)
  return [r[0] + pose.t[0], r[1] + pose.t[1], r[2] + pose.t[2]]
}

/** A base block with a pin along X at its top back edge, and a lid hinged on it. */
function hinge(limits?: [number, number]): Doc {
  let doc = emptyDoc()
  doc = run(doc, 'set_parameters', { parameters: [{ name: 'lid_angle', expr: 0 }] })
  doc = run(doc, 'box', { name: 'base', size: [40, 30, 10] })
  doc = run(doc, 'cylinder', { name: 'pin', r: 2, h: 40, axis: 'X', translate: [-20, 15, 12] })
  doc = run(doc, 'boolean', { name: 'frame', op: 'union', target: 'base', tools: ['pin'] })
  doc = run(doc, 'box', { name: 'lid_raw', size: [40, 30, 2] })
  doc = run(doc, 'transform', {
    name: 'lid',
    target: 'lid_raw',
    mate: {
      to: 'frame',
      to_connector: { point: [0, 15, 12], axis: [-1, 0, 0] },
      connector: { point: [0, 15, 0], axis: [-1, 0, 0] },
      kind: 'revolute',
      angle: 'lid_angle',
      ...(limits ? { limits } : {}),
    },
  })
  return doc
}

describe('joint mates', () => {
  it('a revolute hinge driven by a parameter turns in get_motion about the hinge axis', async () => {
    const doc = hinge([0, 110])
    const k = new Kernel()
    const b = k.build(doc)
    expect(b.features.find((f) => f.name === 'lid')!.error).toBeUndefined()
    const plan: MotionPlan = await query(doc, 'get_motion', {}, k)
    expect(plan.param).toBe('lid_angle')
    const mv = plan.moves.find((m) => m.body === 'lid')!
    expect(mv).toMatchObject({ kind: 'rotate', from: 'mate', axis: [-1, 0, 0], origin: [0, 15, 12] })
    // The lid's front edge (y = -15 at hinge height) swings up about the pin: at 90° it stands above it.
    const p = at(plan, 'lid', [0, -15, 12], 90)
    expect(p[1]).toBeCloseTo(15, 6)
    expect(p[2]).toBeCloseTo(12 + 30, 6)
    // Limits give Play a range (bounce) and sweep_motion its default.
    expect(plan.joint_range).toEqual([0, 110])
    expect(plan.range).toEqual([0, 110])
    expect(plan.mode).toBe('bounce')
    expect(plan.problems).toEqual([])
  })

  it('the built pose follows the parameter and limits are reported when it leaves them', async () => {
    let doc = hinge([0, 110])
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'lid_angle', expr: 90 }] })
    let k = new Kernel()
    let b = k.build(doc)
    const bb = b.features.find((f) => f.name === 'lid')!.bbox!
    // Standing up: 30 mm tall above the pin, 2 mm thick.
    expect(bb[1][2] - bb[0][2]).toBeCloseTo(30, 4)
    expect(bb[1][1] - bb[0][1]).toBeCloseTo(2, 4)
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'lid_angle', expr: 130 }] })
    k = new Kernel()
    b = k.build(doc)
    expect(b.features.find((f) => f.name === 'lid')!.warnings?.join(' ')).toMatch(/revolute angle 130° is outside its limits \[0, 110\]/)
    const m = await query(doc, 'get_mates', {}, k)
    expect(m.mates[0]).toMatchObject({ body: 'lid', to: 'frame', kind: 'revolute', dof: 1, angle: 130, driven: true, moves: true, limits: { angle: [0, 110] }, param_range: [0, 110] })
    expect(m.problems.join(' ')).toMatch(/outside its limits/)
    expect(m.problems.join(' ')).toMatch(/lid_angle = 130 puts a joint mate outside its limits; within them lid_angle runs 0..110/)
  })

  it('a slider moves along the fixed connector by its offset, with limits in mm', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'travel', expr: 10 }, { name: 'pos', expr: 'travel * 2' }] })
    doc = run(doc, 'box', { name: 'rail', size: [100, 10, 5] })
    doc = run(doc, 'box', { name: 'car_raw', size: [20, 10, 6] })
    doc = run(doc, 'transform', {
      name: 'car',
      target: 'car_raw',
      mate: { to: 'rail', to_connector: { point: [-50, 0, 5], axis: [1, 0, 0] }, connector: { point: [-10, 0, 0], axis: [1, 0, 0] }, kind: 'slider', offset: 'pos', limits: [0, 80] },
    })
    doc = run(doc, 'set_motion', { drive: { param: 'travel', speed: 10 } })
    const k = new Kernel()
    const b = k.build(doc)
    // Built at offset 20: the car's left end 20 mm along the rail from its left end.
    expect(b.features.find((f) => f.name === 'car')!.bbox![0][0]).toBeCloseTo(-30, 4)
    const plan: MotionPlan = await query(doc, 'get_motion', {}, k)
    const mv = plan.moves.find((m) => m.body === 'car')!
    expect(mv).toMatchObject({ kind: 'slide', axis: [1, 0, 0], from: 'mate' })
    // pos = 2·travel follows through the derived parameter.
    expect(at(plan, 'car', [0, 0, 0], 15)[0]).toBeCloseTo(10, 6)
    // offset 0..80 mm ⇔ travel 0..40.
    expect(plan.joint_range).toEqual([0, 40])
    const g = await query(doc, 'get_mates', {}, k)
    expect(g.mates[0]).toMatchObject({ kind: 'slider', dof: 1, offset: 20, limits: { offset: [0, 80] } })
  })

  it('a part fastened to the moving lid rides with it, and a chain composes', async () => {
    let doc = hinge()
    doc = run(doc, 'box', { name: 'knob_raw', size: [6, 6, 4] })
    doc = run(doc, 'transform', {
      name: 'knob',
      target: 'knob_raw',
      mate: { to: 'lid', to_connector: { face: { where: '>Z' } }, connector: { face: { where: '<Z' } }, kind: 'fastened', offset: 0 },
    })
    // A flap hinged on the lid's front edge: its own revolute on top of the lid's.
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'lid_angle', expr: 0 }, { name: 'flap', expr: 'lid_angle / 2' }] })
    doc = run(doc, 'box', { name: 'flap_raw', size: [40, 10, 2] })
    doc = run(doc, 'transform', {
      name: 'flap_on',
      target: 'flap_raw',
      mate: { to: 'lid', to_connector: { point: [0, -15, 12], axis: [-1, 0, 0] }, connector: { point: [0, 5, 0], axis: [-1, 0, 0] }, kind: 'revolute', angle: 'flap' },
    })
    const k = new Kernel()
    const b = k.build(doc)
    for (const n of ['lid', 'knob', 'flap_on']) expect(b.features.find((f) => f.name === n)!.error).toBeUndefined()
    const plan: MotionPlan = await query(doc, 'get_motion', {}, k)
    // The knob sits on the lid top (z = 14) at the lid center; at 90° the top faces back (+Y), so it is at y = 15 + 2, z = 12 + 15.
    const knob = at(plan, 'knob', [0, 0, 14], 90)
    expect(knob[1]).toBeCloseTo(15 + 2, 6)
    expect(knob[2]).toBeCloseTo(12 + 15, 6)
    // The flap's far edge (y = -25 at z = 12) turns 45° about the lid's front edge, then 90° with the lid.
    const lid_edge = at(plan, 'flap_on', [0, -15, 12], 90)
    expect(lid_edge[1]).toBeCloseTo(15, 6)
    expect(lid_edge[2]).toBeCloseTo(42, 6)
    const tip = at(plan, 'flap_on', [0, -25, 12], 90)
    // In the lid's frame the flap points 45° up past the edge; the lid stands vertical, so the tip leans back over the pin.
    expect(Math.hypot(tip[1] - 15, tip[2] - 42)).toBeCloseTo(10, 6)
    expect(tip[2]).toBeCloseTo(42 + 10 * Math.cos(Math.PI / 4), 6)
    const g = await query(doc, 'get_mates', {}, k)
    const byBody = Object.fromEntries(g.mates.map((m: { body: string }) => [m.body, m]))
    expect(byBody.knob).toMatchObject({ kind: 'fastened', dof: 0, driven: false, moves: true, rides_on: 'lid' })
    expect(byBody.flap_on).toMatchObject({ kind: 'revolute', driven: true, moves: true, rides_on: 'lid' })
    expect(byBody.lid).toMatchObject({ driven: true, moves: true })
    expect(byBody.lid.rides_on).toBeUndefined()
  })

  it('a placement mate driven by the parameter is reported, and limits on a placement mate fail', async () => {
    let doc = hinge()
    doc = run(doc, 'transform', {
      name: 'lid',
      target: 'lid_raw',
      replace: true,
      mate: { to: 'frame', to_connector: { point: [0, 15, 12], axis: [-1, 0, 0] }, connector: { point: [0, 15, 0], axis: [-1, 0, 0] }, kind: 'concentric', angle: 'lid_angle' },
    })
    doc = run(doc, 'set_motion', { drive: { param: 'lid_angle', speed: 30 } })
    const k = new Kernel()
    k.build(doc)
    const plan: MotionPlan = await query(doc, 'get_motion', {}, k)
    expect(plan.moves).toEqual([])
    expect(plan.problems.join(' ')).toMatch(/concentric mate is a placement, not a joint.*revolute/)
    doc = run(doc, 'transform', {
      name: 'lid',
      target: 'lid_raw',
      replace: true,
      mate: { to: 'frame', to_connector: { point: [0, 15, 12], axis: [-1, 0, 0] }, connector: { point: [0, 15, 0], axis: [-1, 0, 0] }, kind: 'concentric', limits: [0, 90] },
    })
    expect(new Kernel().build(doc).features.find((f) => f.name === 'lid')!.error).toMatch(/limits are for joint mates/)
  })

  it('sweep_motion stays within the joint limits', async () => {
    const doc = hinge([0, 100])
    const k = new Kernel()
    k.build(doc)
    const r = await query(doc, 'sweep_motion', { steps: 4, to: 300, ignore: [['lid', 'frame']] }, k)
    expect(r.from).toBe(0)
    expect(r.to).toBe(100)
    expect(r.limited).toMatch(/clamped/)
  })
})

describe('motion through later changes', () => {
  it('a hinged link that later gets holes still moves, and parts mated to it ride along', async () => {
    let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'a', expr: 0 }] })
    doc = run(doc, 'box', { name: 'base', size: [40, 40, 10] })
    doc = run(doc, 'box', { name: 'arm_src', size: [60, 10, 4], hidden: true })
    doc = run(doc, 'transform', { name: 'arm', target: 'arm_src', mate: { to: 'base', to_connector: { point: [0, 0, 10], axis: [0, 0, 1] }, connector: { point: [0, 0, 0], axis: [0, 0, 1] }, kind: 'revolute', angle: 'a' } })
    doc = run(doc, 'hole', { name: 'arm_holed', target: 'arm', face: { where: '>Z' }, at: [[20, 0]], d: 3 })
    doc = run(doc, 'box', { name: 'tip_src', size: [8, 8, 8], hidden: true })
    doc = run(doc, 'transform', { name: 'tip', target: 'tip_src', mate: { to: 'arm', to_connector: { point: [25, 0, 14], axis: [0, 0, 1] }, connector: { face: { where: '<Z' } }, kind: 'fastened' } })
    doc = run(doc, 'set_motion', { drive: { param: 'a', speed: 30, mode: 'forever' } })
    const k = new Kernel()
    k.build(doc)
    const plan = await query(doc, 'get_motion', {}, k)
    const bodies = plan.moves.map((m: { body: string }) => m.body)
    expect(bodies).toContain('arm_holed')
    expect(bodies).toContain('tip')
    expect(bodies).not.toContain('arm')
  })
})

describe('fasteners move with their part', () => {
  it('screws on a moving link move with it', async () => {
    let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'a', expr: 0 }] })
    doc = run(doc, 'box', { name: 'base', size: [40, 40, 10] })
    doc = run(doc, 'box', { name: 'arm_src', size: [60, 12, 4], hidden: true })
    doc = run(doc, 'transform', { name: 'arm', target: 'arm_src', mate: { to: 'base', to_connector: { point: [0, 0, 10], axis: [0, 0, 1] }, connector: { point: [0, 0, 0], axis: [0, 0, 1] }, kind: 'revolute', angle: 'a' } })
    doc = run(doc, 'box', { name: 'pad_src', size: [12, 12, 6], hidden: true })
    doc = run(doc, 'transform', { name: 'pad', target: 'pad_src', mate: { to: 'arm', to_connector: { point: [25, 0, 14], axis: [0, 0, 1] }, connector: { face: { where: '<Z' } }, kind: 'fastened' } })
    doc = run(doc, 'hole', { name: 'h', target: 'arm', face: { where: '<Z' }, at: [[25, 0]], size: 'M3' })
    doc = run(doc, 'hole', { name: 'hp', target: 'pad', from: 'h', kind: 'tapped' })
    doc = run(doc, 'fasteners', { name: 'screws', holes: 'h' })
    doc = run(doc, 'set_motion', { drive: { param: 'a', speed: 30, mode: 'forever' } })
    const k = new Kernel()
    const b = k.build(doc)
    expect(b.features.find((f) => f.name === 'screws')?.error).toBeUndefined()
    const plan = await query(doc, 'get_motion', {}, k)
    const bodies = plan.moves.map((m: { body: string }) => m.body)
    expect(bodies).toEqual(expect.arrayContaining(['h', 'hp', 'screws']))
  })
})
