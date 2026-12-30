import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { initPhysics } from '../src/engine/physics'
import { createTryWorld } from '../src/engine/try-world'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
const query = async (doc: Doc, cmd: string, args: unknown = {}): Promise<any> => {
  const def = command(cmd)!
  return def.run!({ doc, kernel: localKernel(new Kernel(), doc) }, parseArgs(def, args) as never)
}
const n = (s: string) => parseFloat(s)

/** A 20:40 gear pair with a motor on the small gear and a panel. */
function gearbox(motor: object = {}): Doc {
  let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'crank', expr: 0 }] })
  doc = run(doc, 'gear', { name: 'pinion', kind: 'spur', teeth: 20, module: 1, width: 5, rotation: 'crank' })
  doc = run(doc, 'gear', { name: 'wheel', kind: 'spur', teeth: 40, module: 1, width: 5, mesh: { with: 'pinion' } })
  doc = run(doc, 'box', { name: 'frame', size: [80, 40, 4], translate: [15, 0, -8] })
  doc = run(doc, 'set_controls', { controls: [{ name: 'power', kind: 'switch' }, { name: 'rpm', kind: 'slider', min: 0, max: 600, default: 120 }, { name: 'dir', kind: 'choice', options: [{ label: 'Fwd', value: 1 }, { label: 'Rev', value: -1 }] }] })
  doc = run(doc, 'set_actuators', { actuators: [{ name: 'motor', body: 'pinion', mode: 'speed', command: 'dir * rpm', power: 'power', ...motor }] })
  return run(doc, 'set_sensors', { sensors: [{ name: 'out_rpm', kind: 'speed', body: 'wheel' }, { name: 'in_rpm', kind: 'speed', body: 'pinion' }, { name: 'ratio', kind: 'expr', expr: 'in_rpm / max(1, abs(out_rpm))' }] })
}

/** An arm of 100 mm on a wall, hinged at x = 5, z = 60; level as built. */
function arm(motor: object): Doc {
  let doc = run(emptyDoc(), 'box', { name: 'wall', size: [10, 40, 80] })
  doc = run(doc, 'box', { name: 'arm_raw', size: [100, 10, 10], translate: [55, 0, 55] })
  doc = run(doc, 'transform', { name: 'arm', target: 'arm_raw', mate: { to: 'wall', to_connector: { point: [5, 0, 60], axis: [0, -1, 0] }, connector: { point: [5, 0, 60], axis: [0, -1, 0] }, kind: 'revolute', angle: 0, limits: [-90, 90] } })
  doc = run(doc, 'set_controls', { controls: [{ name: 'lift', kind: 'slider', min: -80, max: 80, default: 0 }, { name: 'on', kind: 'switch', default: 1 }] })
  return run(doc, 'set_actuators', { actuators: [{ name: 'servo', body: 'arm', mode: 'position', command: 'lift', power: 'on', ...motor }] })
}

function bolted(screw: object = {}): Doc {
  let doc = run(emptyDoc(), 'box', { name: 'plate', size: [30, 30, 10] })
  doc = run(doc, 'std_part', { name: 'bolt', kind: 'screw', size: 'M4', length: 12, translate: [0, 0, 10] })
  return run(doc, 'set_screws', { screws: [{ body: 'bolt', start_out: 2.1, ...screw }] })
}

describe('motors and controls', () => {
  it('runs a gear train from the panel, both ways, and stops with the power', async () => {
    const r = await query(gearbox(), 'run_controls', {
      seconds: 4,
      steps: [{ at: 0.5, set: { power: 1 } }, { at: 1.5, set: { dir: -1, rpm: 240 } }, { at: 3, power: false }],
      expect: [{ expr: 'abs(in_rpm) < 0.1', at: 0.4 }, { expr: 'abs(in_rpm - 120) < 2 && abs(out_rpm + 60) < 1', at: 1.4 }, { expr: 'abs(in_rpm + 240) < 3 && abs(ratio + 2) < 0.05', at: 2.9 }, { expr: 'abs(in_rpm) < 1' }],
    })
    expect(r.expect.filter((e: any) => !e.ok)).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.problems).toBeUndefined()
  }, 60_000)

  it('slows under load and stalls when the load is too much', async () => {
    const doc = gearbox({ torque: 0.02, speed: 400 })
    // 1 N on the rim of the wheel (r 20) is 20 mN·m there, 10 at the pinion: half the stall torque, half the speed.
    let w = run(doc, 'set_controls', { controls: [{ name: 'brake_force', kind: 'slider', min: 0, max: 1, default: 0 }] })
    w = run(w, 'set_actuators', { actuators: [{ name: 'load', body: 'wheel', mode: 'force', command: 'brake_force' }] })
    const at = async (load: number) => (await query(w, 'run_controls', { seconds: 2, samples: 1, steps: [{ set: { power: 1, rpm: 400, brake_force: load } }] }))
    const free = n((await at(0)).samples[0].actuators.motor)
    const half = await at(0.02)
    expect(free).toBeGreaterThan(350)
    expect(n(half.samples[0].actuators.motor)).toBeGreaterThan(free * 0.35)
    expect(n(half.samples[0].actuators.motor)).toBeLessThan(free * 0.65)
    const stuck = await query(w, 'run_controls', { seconds: 1, steps: [{ set: { power: 1, rpm: 400, brake_force: 0.04 } }] })
    expect(Math.abs(n(stuck.samples.at(-1).actuators.motor))).toBeLessThan(20)
  }, 60_000)

  it('lifts an arm with a servo that is strong enough, not with a weak one', async () => {
    // 12.5 g at 50 mm: about 6 mN·m.
    const strong = await query(arm({ torque: 0.05, speed: 60 }), 'run_controls', { seconds: 2, steps: [{ set: { lift: 45 } }] })
    expect(n(strong.samples.at(-1).joints.arm)).toBeGreaterThan(42)
    expect(n(strong.samples.at(-1).joints.arm)).toBeLessThan(46)
    expect(Math.abs(n(strong.samples.at(-1).actuators.servo.split(',')[1]) / 0.0043)).toBeGreaterThan(0.8)
    expect(Math.abs(n(strong.samples.at(-1).actuators.servo.split(',')[1]) / 0.0043)).toBeLessThan(1.2)
    const weak = await query(arm({ torque: 0.003, speed: 60 }), 'run_controls', { seconds: 2, steps: [{ set: { lift: 45 } }] })
    expect(n(weak.samples.at(-1).joints.arm)).toBeLessThan(-20)
    const cut = await query(arm({ torque: 0.05 }), 'run_controls', { seconds: 2, steps: [{ at: 1, set: { on: 0 } }] })
    // It drops until its end lies on the floor.
    expect(n(cut.samples.at(-1).joints.arm)).toBeLessThan(-30)
    const locked = await query(arm({ torque: 0.05, self_locking: true }), 'run_controls', { seconds: 2, steps: [{ at: 1, set: { on: 0 } }] })
    expect(Math.abs(n(locked.samples.at(-1).joints.arm))).toBeLessThan(2)
  }, 60_000)

  it('drives a cart across the floor', async () => {
    let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'roll', expr: 0 }] })
    doc = run(doc, 'box', { name: 'chassis', size: [100, 40, 12], translate: [0, 0, 14] })
    const joints: unknown[] = []
    for (const [i, x, y] of [[1, -35, 24], [2, 35, 24], [3, -35, -30], [4, 35, -30]] as const) {
      doc = run(doc, 'cylinder', { name: `wheel_${i}`, r: 15, h: 6, axis: 'Y', translate: [x, y, 15] })
      joints.push({ body: `wheel_${i}`, kind: 'rotate', axis: [0, 1, 0], origin: [x, y, 15], rate: 1 })
    }
    doc = run(doc, 'set_motion', { drive: { param: 'roll', speed: 90 }, joints })
    doc = run(doc, 'set_actuators', { actuators: [{ name: 'motor', body: 'wheel_1', mode: 'speed', command: 'throttle * 60', torque: 0.1 }] })
    doc = run(doc, 'set_controls', { held: false, controls: [{ name: 'throttle', kind: 'joystick' }] })
    const r = await query(doc, 'run_controls', { seconds: 2, steps: [{ set: { throttle: 1 } }] })
    // One turn a second on a 15 mm wheel: 94 mm/s.
    expect(r.samples.at(-1).moved[0]).toBeGreaterThan(130)
    expect(r.samples.at(-1).moved[0]).toBeLessThan(200)
    expect(r.samples.at(-1).tilt).toBeLessThan(3)
  }, 60_000)

  it('feels a loose body with a touch sensor', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'table', size: [60, 60, 10] })
    doc = run(doc, 'box', { name: 'load', size: [10, 10, 10], translate: [0, 0, 40] })
    doc = run(doc, 'set_motion', { physics: { bodies: [{ name: 'load' }] } })
    doc = run(doc, 'set_sensors', { sensors: [{ name: 'landed', kind: 'touch', body: 'load', to: 'table' }, { name: 'height', kind: 'coordinate', body: 'load' }] })
    const r = await query(doc, 'run_controls', { seconds: 1, expect: [{ expr: 'landed == 0', at: 0.02 }, { expr: 'landed && abs(height - 15) < 0.5' }] })
    expect(r.expect.filter((e: any) => !e.ok)).toEqual([])
  }, 60_000)

  it('keeps expressions in one namespace and says what is missing', async () => {
    const doc = gearbox()
    expect(() => run(doc, 'set_sensors', { sensors: [{ name: 'rpm', kind: 'tilt' }] })).toThrow(/already a control/)
    expect(() => run(doc, 'set_actuators', { actuators: [{ name: 'x', body: 'nope', mode: 'speed', command: '1' }] })).toThrow(/no feature "nope"/)
    expect(() => run(doc, 'set_actuators', { actuators: [{ name: 'x', body: 'wheel', mode: 'speed', command: '1 +' }] })).toThrow(/command/)
    expect(() => run(doc, 'set_actuators', { actuators: [{ name: 'x', body: 'wheel', mode: 'speed', command: '1', part: 'XX1' }] })).toThrow(/unknown part/)
    const odd = run(doc, 'set_actuators', { actuators: [{ name: 'x', body: 'frame', mode: 'speed', command: 'throttle' }] })
    const g = await query(odd, 'get_controls')
    expect(g.problems.join()).toMatch(/"frame" has no joint/)
    expect(g.problems.join()).toMatch(/"throttle" is no control/)
    expect((await query(arm({ part: 'mg996r' }), 'get_controls')).actuators[0].stall).toBe('1.079 N·m')
    const renamed = run(doc, 'rename_feature', { name: 'wheel', to: 'big' })
    expect(renamed.rig!.sensors![0].body).toBe('big')
    expect(run(doc, 'delete_features', { names: ['wheel'] }).rig!.sensors!.map((s) => s.name)).toEqual(['in_rpm', 'ratio'])
    await expect(query(doc, 'run_controls', { steps: [{ set: { nope: 1 } }] })).rejects.toThrow(/no control "nope"/)
  }, 60_000)
})

describe('screws', () => {
  it('goes in by its pitch, seats, clamps with the torque and comes loose again', async () => {
    const r = await query(bolted(), 'run_controls', {
      seconds: 6,
      samples: 6,
      steps: [{ turn: { body: 'bolt', angle: 360, torque: 1 } }, { at: 1, turn: null }, { at: 1.1, turn: { body: 'bolt', angle: 3600, torque: 1 } }, { at: 3, turn: null }, { at: 3.5, turn: { body: 'bolt', angle: -3600, torque: 0.3 } }, { at: 4.5, turn: null }, { at: 4.6, turn: { body: 'bolt', angle: -720, torque: 1 } }],
    })
    const s = r.samples.map((x: any) => x.screws.bolt)
    expect(s[0]).toMatchObject({ state: 'loose', clamp_N: 0 })
    expect(s[0].to_go_mm).toBeCloseTo(1.4, 1)
    expect(s[2].state).toBe('seated')
    // F = T / (K d) with K ≈ 0.2: 1 N·m on an M4 gives about 1.25 kN.
    expect(s[2].clamp_N).toBeGreaterThan(1000)
    expect(s[2].clamp_N).toBeLessThan(1500)
    // 0.3 N·m does not loosen it; 1 N·m does.
    expect(s[3].clamp_N).toBe(s[2].clamp_N)
    expect(s[5]).toMatchObject({ state: 'loose', clamp_N: 0 })
  }, 60_000)

  it('yields when overtightened and comes out at the end of its thread', async () => {
    const over = await query(bolted(), 'run_controls', { seconds: 4, samples: 1, steps: [{ turn: { body: 'bolt', angle: 7200, torque: 10 } }] })
    expect(over.samples[0].screws.bolt.state).toBe('yielded')
    const out = await query(bolted(), 'run_controls', { seconds: 4, samples: 1, steps: [{ turn: { body: 'bolt', angle: -7200 } }] })
    expect(out.samples[0].screws.bolt).toMatchObject({ state: 'out', to_go_mm: 6 })
  }, 60_000)

  it('moves along its axis as it turns, and a driver can turn it', async () => {
    await initPhysics()
    const doc = bolted()
    const k = new Kernel()
    const names = k.build(doc).bodies
    const w = createTryWorld(k.meshes({ bodies: names } as never), k.motion(doc), {}, { held: true })
    expect(w.point('bolt', [0, 0, 10])[2]).toBeCloseTo(12.1, 3)
    expect(w.turn('bolt', 0, 1)).toBe(true)
    w.turn('bolt', 360, 1)
    for (let i = 0; i < 60; i++) w.step(1 / 60)
    expect(w.point('bolt', [0, 0, 10])[2]).toBeCloseTo(11.4, 2)
    expect(w.turn('plate', 10)).toBe(false)
    w.dispose()
    let auto = run(doc, 'set_controls', { controls: [{ name: 'drive', kind: 'button' }] })
    auto = run(auto, 'set_actuators', { actuators: [{ name: 'driver', body: 'bolt', mode: 'speed', command: '300', power: 'drive', torque: 0.8 }] })
    auto = run(auto, 'set_sensors', { sensors: [{ name: 'clamp', kind: 'clamp', body: 'bolt' }] })
    const r = await query(auto, 'run_controls', { seconds: 2, steps: [{ set: { drive: 1 } }, { at: 1.8, set: { drive: 0 } }], expect: [{ expr: 'clamp > 700 && clamp < 1200' }] })
    expect(r.expect[0]).toMatchObject({ ok: true })
  }, 60_000)

  it('asks for the axis of a screw that is no library part', async () => {
    let doc = run(emptyDoc(), 'cylinder', { name: 'peg', r: 2, h: 20 })
    doc = run(doc, 'set_screws', { screws: [{ body: 'peg', size: 'M4' }] })
    expect((await query(doc, 'get_controls')).problems.join()).toMatch(/give axis/)
  })
})

describe('machines with loads', () => {
  const slide = (d: Doc, name: string, size: number[], at: number[], axis: number[]) => {
    d = run(d, 'box', { name: `${name}_raw`, size, translate: at })
    return run(d, 'transform', { name, target: `${name}_raw`, mate: { to: 'post', to_connector: { point: at, axis }, connector: { point: at, axis }, kind: 'slider', offset: 0 } })
  }

  it('grips a loose part and holds it against a pull', async () => {
    let d = run(emptyDoc(), 'box', { name: 'post', size: [10, 60, 10], translate: [-40, 0, 100] })
    d = slide(d, 'left', [30, 6, 30], [0, -20, 20], [0, 1, 0])
    d = slide(d, 'right', [30, 6, 30], [0, 20, 20], [0, -1, 0])
    d = run(d, 'box', { name: 'stand', size: [10, 10, 10] })
    d = run(d, 'box', { name: 'load', size: [16, 20, 16], translate: [0, 0, 10] })
    d = run(d, 'set_motion', { physics: { bodies: [{ name: 'load', friction: 0.8 }] } })
    d = run(d, 'set_controls', { controls: [{ name: 'close', kind: 'switch' }] })
    d = run(d, 'set_actuators', { actuators: ['left', 'right'].map((body) => ({ name: `m_${body}`, body, mode: 'force', command: 'close * 3', torque: 3, speed: 50 })) })
    d = run(d, 'set_sensors', { sensors: [{ name: 'grip', kind: 'touch', body: 'load', to: 'left' }] })
    const pull = (N: number) => query(d, 'run_controls', { seconds: 2, samples: 2, steps: [{ set: { close: 1 } }, { at: 1, push: [{ body: 'load', force: [0, 0, N] }] }], expect: [{ expr: 'grip' }] })
    const held = await pull(1)
    expect(held.ok).toBe(true)
    expect(Math.abs(held.samples[1].loose.load[2] - held.samples[0].loose.load[2])).toBeLessThan(1)
    expect((await pull(8)).ok).toBe(false)
  }, 60_000)

  it('lifts a load without sinking under it', async () => {
    let d = run(emptyDoc(), 'box', { name: 'post', size: [10, 40, 100], translate: [-30, 0, 0] })
    d = slide(d, 'platform', [40, 40, 4], [0, 0, 10], [0, 0, 1])
    d = run(d, 'box', { name: 'load', size: [20, 20, 20], translate: [0, 0, 14.5] })
    d = run(d, 'set_motion', { physics: { bodies: [{ name: 'load', density: 7.8 }] } })
    d = run(d, 'set_actuators', { actuators: [{ name: 'm', body: 'platform', mode: 'speed', command: '20', torque: 5, speed: 50 }] })
    const s = (await query(d, 'run_controls', { seconds: 1, samples: 10 })).samples
    expect(n(s[0].joints.platform)).toBeGreaterThan(0)
    expect(n(s[9].joints.platform)).toBeGreaterThan(17)
    expect(s[9].loose.load[2]).toBeGreaterThan(41)
  }, 60_000)

  it('keeps the weight of screws, pushes on them, and refuses a screw in a screw', async () => {
    const plain = run(bolted(), 'set_screws', { remove: ['bolt'] })
    expect((await query(bolted(), 'try_it', { seconds: 0.1 })).mass_g).toBe((await query(plain, 'try_it', { seconds: 0.1 })).mass_g)
    await expect(query(bolted(), 'try_it', { seconds: 0.1, push: [{ body: 'bolt', force: [0, 0, -1] }] })).resolves.toBeDefined()
    let two = run(bolted(), 'std_part', { name: 'bolt_2', kind: 'screw', size: 'M4', length: 12, translate: [9, 0, 10] })
    two = run(two, 'set_screws', { screws: [{ body: 'bolt', into: 'bolt_2' }, { body: 'bolt_2', into: 'bolt' }] })
    expect((await query(two, 'get_controls')).problems.join()).toMatch(/is a screw itself/)
  }, 60_000)

  it('keeps the panel title set first, and motion through a rename', () => {
    const titled = run(run(emptyDoc(), 'set_controls', { title: 'Press', held: false }), 'set_controls', { controls: [{ name: 'a', kind: 'switch' }] })
    expect(titled.rig).toMatchObject({ title: 'Press', held: false })
    let d = run(emptyDoc(), 'box', { name: 'a', size: [5, 5, 5] })
    d = run(d, 'set_motion', { physics: { bodies: [{ name: 'a' }] } })
    expect(run(d, 'rename_feature', { name: 'a', to: 'b' }).motion!.physics!.bodies[0].name).toBe('b')
  })
})

describe('screws of an animation', () => {
  it('turn one by one by hand, carry what moves with them and stop at the ends', async () => {
    await initPhysics()
    let d = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'time', expr: 0 }] })
    d = run(d, 'box', { name: 'frame', size: [100, 40, 10] })
    d = run(d, 'cylinder', { name: 'screw', r: 5, h: 40, translate: [-30, 0, 0] })
    d = run(d, 'box', { name: 'jaw', size: [20, 20, 5], translate: [-30, 0, 50] })
    d = run(d, 'cylinder', { name: 'other', r: 5, h: 40, translate: [30, 0, 0] })
    d = run(d, 'cylinder', { name: 'foot', r: 8, h: 5, translate: [30, 0, 45] })
    const ease = '(1-cos(180*min(1,time/3)))/2'
    d = run(d, 'set_motion', { drive: { param: 'time', speed: 1, mode: 'loop', range: [0, 5] }, joints: [
      { body: 'screw', kind: 'rotate', axis: [0, 0, 1], origin: [-30, 0, 0], lead: 5, position: `360*12*${ease}/5` },
      { body: 'jaw', kind: 'slide', axis: [0, 0, 1], position: `12*${ease}` },
      { body: 'other', kind: 'rotate', axis: [0, 0, 1], origin: [30, 0, 0], lead: -4, position: `720*${ease}` },
      { body: 'foot', kind: 'follow', follow: 'other' },
    ] })
    const k = new Kernel()
    const names = k.build(d).bodies
    const w = createTryWorld(k.meshes({ bodies: names } as never), k.motion(d), {}, { held: true })
    const z = (b: string) => w.point(b)[2]
    const at = Object.fromEntries(names.map((b) => [b, z(b)]))
    const turn = (b: string, deg: number) => {
      expect(w.turn(b, 0, 1)).toBe(true)
      w.turn(b, deg, 1)
      for (let i = 0; i < 120; i++) w.step(1 / 60)
      w.turn(undefined)
    }
    turn('screw', 360)
    expect(z('screw') - at.screw).toBeCloseTo(5, 1)
    expect(z('jaw') - at.jaw).toBeCloseTo(5, 1)
    expect(z('other')).toBeCloseTo(at.other, 6)
    turn('screw', 3600)
    expect(z('jaw') - at.jaw).toBeCloseTo(12, 2)
    expect(w.threaded('screw')).toMatchObject({ end: true })
    turn('foot', -360)
    expect(Math.abs(z('other') - at.other)).toBeGreaterThan(3)
    expect(z('foot') - at.foot).toBeCloseTo(z('other') - at.other, 6)
    w.dispose()
  }, 60_000)
})
