import { describe, expect, it } from 'vitest'

import { type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { actuatorData } from '../src/engine/actuators'
import { inertiaOk, meshMass, type M3 } from '../src/engine/robot-export'
import { servoTorque } from '../src/engine/servos'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc

async function query(doc: Doc, cmd: string, args: unknown = {}, k = new Kernel(), files?: Record<string, Blob>): Promise<any> {
  const def = command(cmd)!
  const download = files ? async (name: string, blob: Blob) => ((files[name] = blob), name) : undefined
  return def.run!({ doc, kernel: localKernel(k, doc), ...(download ? { download } : {}) }, parseArgs(def, args) as never)
}

/** Well-formed XML: every tag closed in order, one root. Returns the tags met. */
function xmlTags(src: string): string[] {
  const body = src.replace(/<\?xml[^>]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '')
  const stack: string[] = []
  const seen: string[] = []
  let roots = 0
  for (const m of body.matchAll(/<(\/?)([A-Za-z_][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g)) {
    const [, close, name, , self] = m
    if (close) {
      expect(stack.pop(), `</${name}>`).toBe(name)
      continue
    }
    if (!stack.length) roots++
    seen.push(name)
    if (!self) stack.push(name)
  }
  expect(stack).toEqual([])
  expect(roots).toBe(1)
  // Nothing that looks like a tag was skipped by the pattern.
  expect(body.replace(/<(\/?)([A-Za-z_][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g, '')).not.toMatch(/[<>]/)
  return seen
}

const attr = (src: string, tag: string, name: string) => new RegExp(`<${tag}[^>]*name="${name}"[^>]*>[\\s\\S]*?</${tag}>`).exec(src)?.[0] ?? ''

/** A 6-DOF arm of QDD actuators: each actuator fastened on the link before, the next link revolute on its output; a flange and two gripper fingers. */
function arm(): Doc {
  let doc = emptyDoc()
  doc = run(doc, 'set_parameters', { parameters: [1, 2, 3, 4, 5, 6].map((i) => ({ name: `q${i}`, expr: 0 })).concat([{ name: 'grip', expr: 5 }]) })
  doc = run(doc, 'box', { name: 'base', size: [80, 80, 20] })
  const act = (name: string, to: string, point: number[], axis: number[], local = true) =>
    (doc = run(doc, 'std_part', { name, kind: 'actuator', size: 'AK70-10', mate: { to, to_connector: { point, axis, ...(local ? { local: true } : {}) }, connector: { name: 'mount' }, kind: 'fastened' } }))
  const link = (name: string, size: number[], at: number[], to: string, q: string, axis: number[]) => {
    doc = run(doc, 'box', { name: `${name}_raw`, size, translate: at })
    doc = run(doc, 'transform', { name, target: `${name}_raw`, mate: { to, to_connector: { name: 'output' }, connector: { point: [0, 0, 0], axis }, kind: 'revolute', angle: q, limits: [-170, 170] } })
  }
  act('a1', 'base', [0, 0, 20], [0, 0, 1], false)
  link('l1', [40, 40, 60], [0, 0, 30], 'a1', 'q1', [0, 0, 1])
  act('a2', 'l1', [20, 0, 40], [1, 0, 0])
  link('l2', [20, 30, 120], [10, 0, 50], 'a2', 'q2', [1, 0, 0])
  act('a3', 'l2', [20, 0, 100], [1, 0, 0])
  link('l3', [20, 30, 120], [10, 0, 50], 'a3', 'q3', [1, 0, 0])
  act('a4', 'l3', [10, 0, 110], [0, 0, 1])
  link('l4', [30, 30, 40], [0, 0, 20], 'a4', 'q4', [0, 0, 1])
  act('a5', 'l4', [15, 0, 30], [1, 0, 0])
  link('l5', [20, 30, 60], [10, 0, 20], 'a5', 'q5', [1, 0, 0])
  act('a6', 'l5', [10, 0, 50], [0, 0, 1])
  doc = run(doc, 'cylinder', { name: 'flange_raw', r: 20, h: 8 })
  doc = run(doc, 'transform', { name: 'flange', target: 'flange_raw', mate: { to: 'a6', to_connector: { name: 'output' }, connector: { point: [0, 0, 0], axis: [0, 0, 1] }, kind: 'revolute', angle: 'q6', limits: [-360, 360] } })
  // Two fingers sliding apart across the flange (one parallel gripper: the second mimics the first).
  for (const [name, s] of [['finger_a', 1], ['finger_b', -1]] as const) {
    doc = run(doc, 'box', { name: `${name}_raw`, size: [6, 20, 30], translate: [0, 0, 15] })
    doc = run(doc, 'transform', { name, target: `${name}_raw`, mate: { to: 'flange', to_connector: { point: [0, 0, 8], axis: [s, 0, 0], local: true }, connector: { point: [0, 0, 0], axis: [1, 0, 0] }, kind: 'slider', offset: 'grip', limits: [0, 20] } })
  }
  return doc
}

describe('robot export', () => {
  it('weighs a closed mesh like the B-rep', () => {
    // A 10 × 20 × 30 box from 12 triangles, density 1: 6 g, I = m (b² + c²) / 12 ...
    const P = [[0, 0, 0], [10, 0, 0], [10, 20, 0], [0, 20, 0], [0, 0, 30], [10, 0, 30], [10, 20, 30], [0, 20, 30]].map(([x, y, z]) => [x + 100, y - 50, z + 7])
    const T = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
    const r = meshMass({ positions: Float32Array.from(P.flat()), triangles: Uint32Array.from(T.flat()) }, 1)
    expect(r.mass).toBeCloseTo(6, 6)
    expect(r.com).toEqual([105, -40, 22].map((v) => expect.closeTo(v, 4)))
    const m = 6e-3
    expect(r.inertia[0]).toBeCloseTo((m * (400 + 900)) / 12, 6)
    expect(r.inertia[4]).toBeCloseTo((m * (100 + 900)) / 12, 6)
    expect(r.inertia[8]).toBeCloseTo((m * (100 + 400)) / 12, 6)
    expect(Math.abs(r.inertia[1])).toBeLessThan(1e-9)
    expect(inertiaOk(r.inertia.map((x) => x * 1e-6) as M3)).toBe(true)
  })

  it('a 6-DOF arm: fixed base, 6 revolute joints in a chain, actuator efforts, tool0, gripper fingers as prismatic', async () => {
    const doc = arm()
    const k = new Kernel()
    const b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    const t = await query(doc, 'robot_tree', {}, k)
    expect(t.floating).toBe(false)
    const rev = t.joints.filter((j: any) => j.type === 'revolute')
    expect(rev.map((j: any) => j.child)).toEqual(['l1', 'l2', 'l3', 'l4', 'l5', 'flange'])
    // A chain: each joint's parent is the child of the one before.
    expect(rev.map((j: any) => j.parent)).toEqual(['base_link', 'l1', 'l2', 'l3', 'l4', 'l5'])
    expect(t.links).toHaveLength(9)
    expect(t.links.find((l: any) => l.name === 'base_link').bodies.sort()).toEqual(['a1', 'base'])
    expect(t.links.find((l: any) => l.name === 'l1').bodies.sort()).toEqual(['a2', 'l1'])
    // Joint 1 on the output face of a1, axis Z, limits ±170°, effort from the AK70-10 datasheet.
    const ak = actuatorData('AK70-10')
    const j1 = rev[0]
    expect(j1.axis).toEqual([0, 0, 1])
    expect(j1.origin_mm).toEqual([0, 0, 20 + ak.L].map((v) => expect.closeTo(v, 3)))
    expect(j1.limits).toEqual([expect.closeTo((-170 * Math.PI) / 180, 3), expect.closeTo((170 * Math.PI) / 180, 3)])
    expect(j1.effort).toBeCloseTo(ak.peak_nm, 3)
    expect(j1.velocity).toBeCloseTo((ak.noload_rpm * 2 * Math.PI) / 60, 2)
    expect(j1.ket).toMatchObject({ mate_body: 'l1', param: 'q1', param_at_zero: 0, units: 'deg' })
    expect(j1.ket.param_per_unit).toBeCloseTo(180 / Math.PI, 6)
    expect(Math.abs(rev[1].axis[0])).toBeCloseTo(1, 6)
    // Fingers: prismatic, the second mimics the first.
    const fingers = t.joints.filter((j: any) => j.type === 'prismatic')
    expect(fingers.map((j: any) => j.child)).toEqual(['finger_a', 'finger_b'])
    expect(fingers[0].limits).toEqual([expect.closeTo(-0.005, 6), expect.closeTo(0.015, 6)])
    expect(fingers[1].mimic).toEqual({ joint: 'finger_a_joint', multiplier: 1 })
    expect(t.dof).toBe(7)
    // tool0 on the flange's link, out of its face along +Z.
    const tool = t.sites.find((s: any) => s.name === 'tool0')
    expect(tool.link).toBe('flange')
    expect(tool.z).toEqual([0, 0, 1].map((v) => expect.closeTo(v, 4)))
    expect(tool.pos_m[2]).toBeCloseTo(0.008, 4)
    // Mass: the same as mass_properties (PLA for the made parts, catalogue actuators).
    const mp = await query(doc, 'mass_properties', { density: 1.24 }, k)
    expect(t.total_mass_kg).toBeCloseTo(mp.total_mass / 1000, 2)
    expect(Math.abs(t.total_mass_kg * 1000 - mp.total_mass) / mp.total_mass).toBeLessThan(0.005)
    for (const l of t.links) {
      const [ixx, iyy, izz, ixy, ixz, iyz] = l.inertia_kgm2
      expect(inertiaOk([ixx, ixy, ixz, ixy, iyy, iyz, ixz, iyz, izz]), l.name).toBe(true)
    }
    expect(t.warnings.join('\n')).toMatch(/PLA 1\.24/)

    const files: Record<string, Blob> = {}
    const out = await query(doc, 'export_robot', { name: 'arm6', collision: 'hull' }, k, files)
    expect(out.ok).toBe(true)
    expect(out.files).toEqual(expect.arrayContaining(['robot.urdf', 'robot.xml', 'meshes/l1.stl', 'meshes/l1_collision.stl', 'ket_joint_map.json', 'README.txt']))
    expect(files['arm6-sim.zip'].size).toBeGreaterThan(1000)
    const { urdf, mjcf } = await query(doc, 'export_robot', { name: 'arm6' }, k)
    const tags = xmlTags(urdf)
    expect(tags.filter((x) => x === 'link')).toHaveLength(9 + 2) // + world, tool0
    expect(urdf).toMatch(/<joint name="world_joint" type="fixed">\s*<parent link="world"\/>\s*<child link="base_link"\/>/)
    expect(urdf).toMatch(/<joint name="tool0_joint" type="fixed">\s*<parent link="flange"\/>\s*<child link="tool0"\/>/)
    const u1 = attr(urdf, 'joint', 'l1_joint')
    expect(u1).toContain('type="revolute"')
    expect(u1).toContain(`<origin xyz="0 0 ${+((20 + ak.L) / 1000).toPrecision(7)}" rpy="0 0 0"/>`)
    expect(u1).toContain('<axis xyz="0 0 1"/>')
    expect(u1).toMatch(new RegExp(`lower="-2\\.9670\\d*" upper="2\\.9670\\d*" effort="${ak.peak_nm}"`))
    expect(attr(urdf, 'joint', 'finger_b_joint')).toContain('<mimic joint="finger_a_joint" multiplier="1"')
    expect(urdf).toContain('scale="0.001 0.001 0.001"')
    const mtags = xmlTags(mjcf)
    expect(mtags).not.toContain('freejoint')
    expect(mtags.filter((x) => x === 'joint').length).toBeGreaterThanOrEqual(8)
    expect(mjcf).toMatch(/<site name="tool0"/)
    expect(mjcf).toMatch(/<position name="l1_joint" joint="l1_joint" kp="[\d.]+" forcerange="-[\d.]+ [\d.]+" ctrlrange="-2\.9670\d* 2\.9670\d*"\/>/)
    expect(mjcf).not.toMatch(/<position name="finger_b_joint"/)
    expect(mjcf).toMatch(/<joint name="finger_b_joint_mimic" joint1="finger_b_joint" joint2="finger_a_joint"/)
    expect(mjcf).toMatch(/<exclude body1="l1" body2="l2"\/>/)
  }, 120_000)

  it('a servo leg with a foot floats, gets servo effort, a touch sensor and an IMU', async () => {
    let doc = emptyDoc()
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'hip', expr: 10 }] })
    doc = run(doc, 'box', { name: 'body', size: [100, 60, 20], translate: [0, 0, 60] })
    doc = run(doc, 'box', { name: 'imu', size: [10, 10, 2], translate: [0, 0, 80] })
    doc = run(doc, 'std_part', { name: 'sv', kind: 'servo', size: 'MG996R', mate: { to: 'body', to_connector: { point: [50, 0, 70], axis: [1, 0, 0] }, connector: { name: 'mount' }, kind: 'fastened' } })
    doc = run(doc, 'box', { name: 'thigh_raw', size: [10, 10, 60], translate: [0, 0, -30] })
    doc = run(doc, 'transform', { name: 'thigh', target: 'thigh_raw', mate: { to: 'sv', to_connector: { name: 'output' }, connector: { point: [0, 0, 0], axis: [0, 0, 1] }, kind: 'revolute', angle: 'hip', limits: [-60, 60] } })
    doc = run(doc, 'sphere', { name: 'foot_raw', r: 6 })
    doc = run(doc, 'transform', { name: 'foot', target: 'foot_raw', mate: { to: 'thigh', to_connector: { point: [0, 0, -60], axis: [0, 0, -1], local: true }, connector: { point: [0, 0, 0], axis: [0, 0, 1] }, kind: 'fastened' } })
    const k = new Kernel()
    const b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    const t = await query(doc, 'robot_tree', {}, k)
    expect(t.floating).toBe(true)
    expect(t.joints).toHaveLength(1)
    const j = t.joints[0]
    expect(j.effort).toBeCloseTo(servoTorque('MG996R').stall_nm, 3)
    // Limits relative to the exported pose (hip = 10°).
    expect(j.limits).toEqual([expect.closeTo((-70 * Math.PI) / 180, 4), expect.closeTo((50 * Math.PI) / 180, 4)])
    expect(j.ket).toMatchObject({ param: 'hip', param_at_zero: 10, value_at_zero: 10 })
    expect(t.links.find((l: any) => l.name === 'thigh').bodies.sort()).toEqual(['foot', 'thigh'])
    const { mjcf, urdf } = await query(doc, 'export_robot', {}, k)
    xmlTags(mjcf)
    xmlTags(urdf)
    expect(mjcf).toContain('<freejoint name="root"/>')
    expect(mjcf).toMatch(/<touch name="foot_touch_touch" site="foot_touch"\/>/)
    expect(mjcf).toMatch(/<gyro name="imu_gyro" site="imu"\/>/)
    expect(urdf).not.toContain('name="world"')
    // floating: false fixes it anyway.
    const fixed = await query(doc, 'export_robot', { floating: false }, k)
    expect(fixed.mjcf).not.toContain('freejoint')
    expect(fixed.urdf).toContain('<link name="world"/>')
  }, 120_000)

  it('a closed four-bar: the open tree in URDF, equality connect in MJCF', async () => {
    const Z = [0, 0, 1]
    let doc = emptyDoc()
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'crank', expr: 0 }] })
    doc = run(doc, 'box', { name: 'ground', size: [70, 10, 4], translate: [25, -20, 0] })
    for (const [n, len] of [['crank_raw', 20], ['rocker_raw', 45], ['coupler_raw', 60]] as const) doc = run(doc, 'box', { name: n, size: [len, 6, 3], translate: [len / 2, 0, 0] })
    doc = run(doc, 'transform', { name: 'crank_l', target: 'crank_raw', mate: { to: 'ground', to_connector: { point: [0, 0, 0], axis: Z }, connector: { point: [0, 0, 0], axis: Z }, kind: 'revolute', angle: 'crank' } })
    doc = run(doc, 'transform', { name: 'rocker', target: 'rocker_raw', mate: { to: 'ground', to_connector: { point: [50, 0, 0], axis: Z }, connector: { point: [0, 0, 0], axis: Z }, kind: 'revolute', angle: 90, solve: true } })
    doc = run(doc, 'transform', {
      name: 'coupler',
      target: 'coupler_raw',
      mate: { to: 'crank_l', to_connector: { point: [20, 0, 0], axis: Z, local: true }, connector: { point: [0, 0, 0], axis: Z }, kind: 'revolute', angle: 50, solve: true, close: { to: 'rocker', to_connector: { point: [45, 0, 0], axis: Z, local: true }, connector: { point: [60, 0, 0], axis: Z } } },
    })
    const k = new Kernel()
    const b = k.build(doc)
    for (const f of b.features) expect(f.error, f.name).toBeUndefined()
    const t = await query(doc, 'robot_tree', {}, k)
    expect(t.joints.map((j: any) => j.child)).toEqual(['crank_l', 'rocker', 'coupler'])
    expect(t.joints.find((j: any) => j.child === 'crank_l').type).toBe('continuous')
    expect(t.dof).toBe(1)
    expect(t.closures).toHaveLength(1)
    expect(t.closures[0]).toMatchObject({ body1: 'coupler', body2: 'rocker', kind: 'revolute' })
    // The pin is the coupler's far end: 60 mm along it from its joint.
    expect(Math.hypot(...t.closures[0].anchor)).toBeCloseTo(0.06, 4)
    expect(t.warnings.join('\n')).toMatch(/URDF cannot hold it/)
    const { mjcf, urdf } = await query(doc, 'export_robot', {}, k)
    xmlTags(mjcf)
    xmlTags(urdf)
    expect(mjcf).toMatch(/<equality>\s*<connect name="coupler_loop" body1="coupler" body2="rocker" anchor="[^"]+"\/>/)
    expect(urdf).toMatch(/<!-- closed loop \(not in URDF\)/)
    expect(mjcf).not.toMatch(/<position name="coupler_joint"/)
  }, 120_000)
})

describe('belt-driven joints', () => {
  it('robot_tree takes effort and speed of a joint driven by belt from drives', async () => {
    let doc = arm()
    doc = run(doc, 'std_part', { name: 'far', kind: 'actuator', size: 'GIM8108-8', translate: [0, 300, 0] })
    const r = await query(doc, 'robot_tree', { drives: { l2: { actuator: 'far', reduction: 2 } } })
    const j = r.joints.find((x: any) => x.child === 'l2')
    const a = actuatorData('GIM8108-8')
    expect(j.effort).toBeCloseTo(a.peak_nm * 2 * 0.9, 6)
    expect(j.drive).toMatch(/through 2:1/)
    await expect(query(doc, 'robot_tree', { drives: { l2: { actuator: 'nothing' } } })).rejects.toThrow(/not an actuator/)
  }, 60000)
})

describe('joint chains', () => {
  it('a joint keeps its zero relative to the link it rides on when an earlier joint turns', () => {
    // Elbow about Y, then a roll joint about the forearm (X): world X runs along the roll axis, so a zero
    // taken from world X would flip as the elbow turns. The roll body must turn rigidly with the forearm.
    const pose = (q: number) => {
      let doc = emptyDoc()
      doc = run(doc, 'set_parameters', { parameters: [{ name: 'q', expr: q }] })
      doc = run(doc, 'box', { name: 'base', size: [20, 20, 20] })
      doc = run(doc, 'box', { name: 'fore_raw', size: [100, 10, 10], translate: [50, 0, 15] })
      doc = run(doc, 'transform', { name: 'fore', target: 'fore_raw', mate: { to: 'base', to_connector: { point: [0, 0, 20], axis: [0, 1, 0] }, connector: { point: [0, 0, 20], axis: [0, 1, 0] }, kind: 'revolute', angle: 'q' } })
      doc = run(doc, 'box', { name: 'tip_raw', size: [10, 30, 10], translate: [105, 15, 15] })
      doc = run(doc, 'transform', { name: 'tip', target: 'tip_raw', mate: { to: 'fore', to_connector: { point: [100, 0, 20], axis: [1, 0, 0], local: true }, connector: { point: [100, 0, 20], axis: [1, 0, 0] }, kind: 'revolute', angle: 0 } })
      const k = new Kernel()
      const b = k.build(doc)
      return b.features.find((f) => f.name === 'tip')!.bbox!
    }
    // At q = 0 the tip sticks out along +Y; turned 60° about Y with the forearm it still does (the Y extent stays 30).
    for (const q of [0, -60, 45]) {
      const bb = pose(q)
      expect(bb[1][1] - bb[0][1], `q ${q}`).toBeCloseTo(30, 3)
      expect(bb[0][1], `q ${q}`).toBeCloseTo(0, 3)
    }
  })
})
