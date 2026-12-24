import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { initPhysics } from '../src/engine/physics'
import { createTryWorld, meshMass } from '../src/engine/try-world'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
const tryIt = async (doc: Doc, args: unknown): Promise<any> => {
  const def = command('try_it')!
  return def.run!({ doc, kernel: localKernel(new Kernel(), doc) }, parseArgs(def, args) as never)
}
const deg = (s: string) => Number(s.replace('°', ''))

/** A cart on four wheels, with a small gear wheel turning three times as fast the other way. */
function cart(): Doc {
  let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'roll', expr: 0 }] })
  doc = run(doc, 'box', { name: 'chassis', size: [100, 40, 12], translate: [0, 0, 14] })
  const joints: unknown[] = []
  for (const [i, x, y] of [[1, -35, 24], [2, 35, 24], [3, -35, -30], [4, 35, -30]] as const) {
    doc = run(doc, 'cylinder', { name: `wheel_${i}`, r: 15, h: 6, axis: 'Y', translate: [x, y, 15] })
    joints.push({ body: `wheel_${i}`, kind: 'rotate', axis: [0, 1, 0], origin: [x, y, 15], rate: 1 })
  }
  doc = run(doc, 'cylinder', { name: 'pinion', r: 5, h: 4, axis: 'Y', translate: [0, 30, 35] })
  joints.push({ body: 'pinion', kind: 'rotate', axis: [0, 1, 0], origin: [0, 0, 35], rate: -3 })
  return run(doc, 'set_motion', { drive: { param: 'roll', speed: 90 }, joints })
}

describe('try_it', () => {
  it('weighs a mesh with its centre and inertia', () => {
    const b = { vertices: new Float32Array([0, 0, 0, 20, 0, 0, 20, 10, 0, 0, 10, 0, 0, 0, 30, 20, 0, 30, 20, 10, 30, 0, 10, 30]), triangles: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]) }
    const m = meshMass(b, 2)
    expect(m.m).toBeCloseTo(0.012, 9)
    expect(m.c.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0.01, 0.005, 0.015])
    expect(m.i[2]).toBeCloseTo((0.012 * (0.02 ** 2 + 0.01 ** 2)) / 12, 12)
    expect(Math.abs(m.i[3])).toBeLessThan(1e-15)
  })

  it('rolls a pushed cart on its wheels, the gears keeping their ratio', async () => {
    const r = await tryIt(cart(), { push: [{ body: 'chassis', force: [0.15, 0, 0], to: 0.5 }], seconds: 1.5, samples: 3 })
    const end = r.samples.at(-1)
    expect(r.stands).toBe(true)
    expect(end.moved[0]).toBeGreaterThan(40)
    expect(Math.abs(end.moved[1])).toBeLessThan(5)
    // Rolling without slipping: distance = angle × radius.
    const turned = deg(end.joints.wheel_1)
    expect((turned * Math.PI * 15) / 180 / end.moved[0]).toBeGreaterThan(0.85)
    expect((turned * Math.PI * 15) / 180 / end.moved[0]).toBeLessThan(1.15)
    expect(deg(end.joints.pinion) / turned).toBeCloseTo(-3, 1)
    expect(end.roll / turned).toBeCloseTo(1, 1)
  }, 60_000)

  it('stays put when nobody touches it', async () => {
    const shots = (await tryIt(cart(), { seconds: 4, samples: 4 })).samples
    const end = shots.at(-1)
    // It settles onto its wheels at the start, and then does not creep.
    expect(Math.hypot(end.moved[0], end.moved[1])).toBeLessThan(4)
    expect(Math.hypot(end.moved[0] - shots[0].moved[0], end.moved[1] - shots[0].moved[1])).toBeLessThan(0.5)
    expect(end.tilt).toBeLessThan(1)
  }, 60_000)

  it('tips a tall narrow part over, not a wide one', async () => {
    const tall = run(emptyDoc(), 'box', { name: 'tower', size: [20, 20, 150] })
    const push = [{ body: 'tower', at: [0, 0, 140], force: [0.4, 0, 0] }]
    const r = await tryIt(tall, { push })
    expect(r.stands).toBe(false)
    expect(r.tipped_over_at).toBeGreaterThan(0)
    expect((await tryIt(run(emptyDoc(), 'box', { name: 'tower', size: [120, 120, 150] }), { push })).stands).toBe(true)
    expect((await tryIt(tall, { held: true, push })).samples.at(-1).moved).toBeUndefined()
  }, 60_000)

  it('slides a light block far without calling it tipped over', async () => {
    const r = await tryIt(run(emptyDoc(), 'box', { name: 'block', size: [40, 40, 20] }), { push: [{ body: 'block', force: [1, 0, 0], to: 0.5 }] })
    expect(r.stands).toBe(true)
    expect(r.samples.at(-1).moved[0]).toBeGreaterThan(3000)
    expect(Math.abs(r.samples.at(-1).moved[2])).toBeLessThan(1)
  }, 60_000)

  it('swings a free hinge under its weight, up to its limit', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'wall', size: [10, 40, 80] })
    doc = run(doc, 'box', { name: 'arm_raw', size: [60, 10, 6], translate: [40, 0, 60] })
    doc = run(doc, 'transform', { name: 'arm', target: 'arm_raw', mate: { to: 'wall', to_connector: { point: [5, 0, 60], axis: [0, 1, 0] }, connector: { point: [10, 0, 60], axis: [0, 1, 0] }, kind: 'revolute', angle: 0, limits: [-30, 30] } })
    const end = (await tryIt(doc, { held: true })).samples.at(-1)
    expect(Math.abs(deg(end.joints.arm))).toBeGreaterThan(25)
    expect(Math.abs(deg(end.joints.arm))).toBeLessThan(33)
  }, 60_000)

  it('follows the hand: a block across the floor, a light arm on a heavy base without shaking', async () => {
    await initPhysics()
    const world = async (doc: Doc, held: boolean) => {
      const k = new Kernel()
      const names = k.build(doc).bodies
      return createTryWorld(k.meshes({ bodies: names } as never), k.motion(doc), {}, { held })
    }
    const block = await world(run(emptyDoc(), 'box', { name: 'block', size: [40, 40, 20] }), false)
    expect(block.grab('block', [0, 0, 10])).toBe(true)
    block.drag([60, 0, 10])
    for (let i = 0; i < 120; i++) block.step(1 / 60)
    expect(block.state().base.t[0]).toBeGreaterThan(45)
    expect(block.state().base.t[0]).toBeLessThan(65)
    block.dispose()

    let doc = run(emptyDoc(), 'box', { name: 'wall', size: [200, 200, 80] })
    doc = run(doc, 'cylinder', { name: 'arm_raw', r: 2, h: 40, axis: 'X', translate: [100, 0, 60] })
    doc = run(doc, 'transform', { name: 'arm', target: 'arm_raw', mate: { to: 'wall', to_connector: { point: [100, 0, 60], axis: [0, 1, 0] }, connector: { point: [100, 0, 60], axis: [0, 1, 0] }, kind: 'revolute', angle: 0 } })
    const w = await world(doc, false)
    expect(w.grab('arm', [140, 0, 60])).toBe(true)
    w.drag([128, 0, 88])
    let last = 0
    for (let i = 0; i < 180; i++) {
      last = w.state().joints[0].amount
      w.step(1 / 60)
    }
    expect(Math.abs(Math.abs(w.state().joints[0].amount) - 45)).toBeLessThan(8)
    expect(Math.abs(w.state().joints[0].amount - last)).toBeLessThan(0.5)
    w.dispose()
  }, 60_000)

  it('refuses bodies that are not there', async () => {
    await expect(tryIt(cart(), { push: [{ body: 'nope', force: [1, 0, 0] }] })).rejects.toThrow(/not a visible body/)
  })
})
