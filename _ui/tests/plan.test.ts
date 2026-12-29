// Planning a machine as modules, checking built modules against the plan,
// merging one, and drawing by hand.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, prepareOperation, type Doc, type Op } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { checkPlan, foreignChanges, moduleOf, planDrawing } from '../src/engine/plan'
import { GROUND, frameOfFace, handSteps, toPlane, toWorld } from '../src/lib/hand-draw'
import './setup'

const op = (cmd: string, args: unknown): Op => ({ cmd, args: parseArgs(command(cmd)!, args) })
const run = (doc: Doc, ...ops: [string, unknown][]) => ops.reduce((d, [c, a]) => applyOp(d, op(c, a)).doc, doc)
const kernelFor = (d: Doc) => localKernel(new Kernel(), d)
const check = (d: Doc, only?: string[]) => checkPlan(kernelFor(d), d, only)
const prepare = (doc: Doc, cmd: string, args: unknown) => prepareOperation({ doc, kernel: kernelFor(doc), kernelFor }, { cmd, args }, kernelFor)

const PLAN = {
  modules: [
    { name: 'base', envelope: [[-20, -20, 0], [20, 20, 10]] },
    { name: 'rotor', envelope: [[-15, -15, 0], [15, 15, 40]], sketch: [{ kind: 'cylinder', from: [0, 0, 10], to: [0, 0, 'top'], r: 10 }] },
  ],
  interfaces: [{ name: 'pivot', kind: 'shaft', a: 'rotor', b: 'base', at: [0, 0, 5], axis: [0, 0, 1], d: 'shaft' }],
}
const planned = () => run(emptyDoc(), ['set_parameters', { parameters: [{ name: 'shaft', expr: 5 }, { name: 'top', expr: 30 }] }], ['set_plan', PLAN])
const BASE: [string, unknown][] = [
  ['box', { name: 'base_plate', size: [40, 40, 10] }],
  ['cylinder', { name: 'base_drill', r: 2.6, h: 12, translate: [0, 0, -1] }],
  ['boolean', { name: 'base_body', op: 'cut', target: 'base_plate', tools: ['base_drill'] }],
]
const ROTOR: [string, unknown] = ['cylinder', { name: 'rotor_shaft', r: 'shaft/2', h: 30 }]

describe('plan', () => {
  it('draws what is not built yet, and refuses plans that cannot be', () => {
    const doc = planned()
    const params = new Map([['shaft', 5], ['top', 30]])
    expect(planDrawing(doc, params, []).map((m) => m.name)).toEqual(['base', 'rotor'])
    expect(planDrawing(doc, params, [])[1].shapes[0]).toMatchObject({ kind: 'cylinder', to: [0, 0, 30] })
    expect(planDrawing(doc, params, ['base_body']).map((m) => m.name)).toEqual(['rotor'])
    expect(planDrawing(doc, params, ['base_body'], true)).toHaveLength(2)
    expect(moduleOf(doc.plan, 'rotor_shaft')).toBe('rotor')
    expect(moduleOf(doc.plan, 'rotors')).toBeUndefined()

    const bad = (over: object, message: RegExp) => expect(() => run(planned(), ['set_plan', { ...PLAN, ...over }])).toThrow(message)
    bad({ modules: PLAN.modules.slice(1) }, /no module "base"/)
    bad({ modules: [{ ...PLAN.modules[0], envelope: [[0, 0, 0], [1, 1, 0]] }, PLAN.modules[1]] }, /empty along Z/)
    bad({ modules: [...PLAN.modules, { name: 'base_foot', envelope: [[0, 0, 0], [1, 1, 1]] }] }, /rename one/)
    bad({ interfaces: [{ ...PLAN.interfaces[0], d: undefined }] }, /needs d/)
  })

  it('checks spaces, both sides of interfaces and overlaps', async () => {
    const half = run(planned(), ...BASE)
    expect(await check(half)).toMatchObject({ ok: true, interfaces: [{ name: 'pivot', state: 'pending' }] })

    const good = run(half, ROTOR)
    expect(await check(good)).toMatchObject({ ok: true, problems: [], interfaces: [{ state: 'ok' }] })

    const off = await check(run(half, ['cylinder', { name: 'rotor_shaft', r: 2.5, h: 30, translate: [0.4, 0, 0] }]))
    expect(off.problems.map((p) => p.rule).sort()).toEqual(['clash', 'interface'])
    expect(off.problems.find((p) => p.rule === 'interface')?.message).toMatch(/rotor: .*0\.4 mm off the axis/)

    const thick = await check(run(half, ['cylinder', { name: 'rotor_shaft', r: 2.55, h: 30 }]))
    expect(thick.problems[0].message).toMatch(/is Ø5\.1, wanted Ø4\.95 to Ø5\.05/)

    const tall = await check(run(half, ['cylinder', { name: 'rotor_shaft', r: 2.5, h: 45 }]), ['rotor'])
    expect(tall.problems).toMatchObject([{ rule: 'envelope', modules: ['rotor'] }])
    expect(tall.problems[0].message).toContain('5 mm past +Z')
  })

  it('checks faces that touch, in and beside the plane', async () => {
    const plan = (at: number[]) => ({ modules: [{ name: 'low', envelope: [[-10, -10, 0], [10, 10, 5]] }, { name: 'high', envelope: [[-10, -10, 5], [10, 10, 20]] }], interfaces: [{ name: 'seat', kind: 'face', a: 'low', b: 'high', at, axis: [0, 0, 1] }] })
    const build = (at: number[], z: number) => run(emptyDoc(), ['set_plan', plan(at)], ['box', { name: 'low', size: [10, 10, 5] }], ['box', { name: 'high', size: [10, 10, 5], translate: [0, 0, z] }])
    expect((await check(build([0, 0, 5], 5))).ok).toBe(true)
    expect((await check(build([0, 0, 5], 6))).interfaces[0].detail).toMatch(/high: its nearest face is 1 mm short of/)
    expect((await check(build([8, 0, 5], 5))).interfaces[0].detail).toMatch(/3 mm beside/)
  })

  it('merges a module only when it fits and touches nothing else', async () => {
    let doc = run(planned(), ['start_module', { module: 'rotor', owner: 'ann' }], ...BASE)
    expect(doc.plan!.modules[1]).toMatchObject({ status: 'building', owner: 'ann' })

    const done = await prepare(doc, 'finish_module', { module: 'rotor', steps: [op(...ROTOR)] })
    const merged = applyOp(doc, done).doc
    expect(merged.features.at(-1)?.name).toBe('rotor_shaft')
    expect(merged.plan!.modules[1].status).toBe('done')

    const refuse = (steps: Op[], message: RegExp) => expect(prepare(doc, 'finish_module', { module: 'rotor', steps })).rejects.toThrow(message)
    await refuse([], /no bodies/)
    await refuse([op('cylinder', { name: 'rotor_shaft', r: 3, h: 30 })], /is Ø6, wanted/)
    await refuse([op(...ROTOR), op('set_parameters', { parameters: [{ name: 'shaft', expr: 6 }] })], /changes parameter shaft/)
    await refuse([op(...ROTOR), op('box', { name: 'spare', size: [1, 1, 1] })], /adds feature spare/)
    await refuse([op('box', { name: 'base_plate', size: [1, 1, 1] })], /change 1 \(box\) does not apply/)
    // Shared display settings of the design are not replaced by a module merged later.
    doc = run(doc, ['set_explode', { steps: [{ names: ['base_body'], offset: [0, 0, 9] }] }])
    expect(foreignChanges(doc, run(doc, ['set_explode', { steps: [] }]), 'rotor')).toEqual(["replaces the design's explode"])
  })

  it('gives a builder its side of each interface', async () => {
    const brief = (module: string) => command('get_plan')!.run!({ doc: planned(), kernel: kernelFor(planned()) }, { module } as never) as { you_provide: { what: string }[]; shared_parameters: { name: string }[] }
    expect(brief('rotor').you_provide[0].what).toMatch(/^a shaft Ø5 on the axis through \[0, 0, 5\]/)
    expect(brief('base').you_provide[0].what).toMatch(/^a bore for a Ø5 shaft \(Ø5 to Ø5\.5\)/)
    expect(brief('base').shared_parameters.map((p) => p.name)).toEqual(['shaft', 'top'])
  })
})

describe('simulate trials', () => {
  it('counts how often a goal is reached, the same for the same seed', async () => {
    let doc = run(emptyDoc(), ['box', { name: 'post', size: [6, 6, 20] }], ['box', { name: 'load', size: [4, 4, 4], translate: [0, 0, 20] }])
    doc = run(doc, ['set_motion', { physics: { bodies: [{ name: 'load' }] } }])
    const sim = (position: number, goal: object) => command('simulate')!.run!({ doc, kernel: kernelFor(doc) }, parseArgs(command('simulate')!, { seconds: 2, trials: { count: 6, position, speed: 0, goals: [{ body: 'load', ...goal }] } }) as never) as Promise<Record<string, any>>
    expect(await sim(0, { touches: 'post' })).toMatchObject({ ok: true, passed: 6, runs: 6 })
    // It stands on the post, and falls off when it starts too far to the side.
    const first = await sim(4, { touches: 'floor', at_end: true })
    expect(first.passed).toBeGreaterThan(0)
    expect(first.passed).toBeLessThan(6)
    expect(first.failures[0].run).toBe(1)
    expect((await sim(4, { touches: 'floor', at_end: true })).passed).toBe(first.passed)
    await expect(sim(0, { touches: 'nothing' })).rejects.toThrow(/no body "nothing"/)
    await expect(sim(0, {})).rejects.toThrow(/give touches/)
  })
})

describe('drawing by hand', () => {
  const batch = (doc: Doc, steps: unknown) => run(doc, ['batch', { steps }])
  const volume = async (doc: Doc, name: string) => {
    const k = kernelFor(doc)
    const bad = (await k.build()).features.filter((f) => !f.ok)
    expect(bad).toEqual([])
    return (await k.measure(name)).volume as number
  }

  it('makes a body on the ground, and a boss and a pocket on side faces', async () => {
    let doc = batch(emptyDoc(), handSteps(GROUND, { kind: 'rect', a: [0, 0], b: [20, 10] }, 'body', 8, new Set(), 'rig_'))
    expect(await volume(doc, 'rig_drawn')).toBeCloseTo(1600)

    for (const [normal, clicked] of [[[1, 0, 0], [20, 3, 4]], [[0, -1, 0], [6, 0, 4]], [[0, 0, 1], [5, 5, 8]]] as [[number, number, number], [number, number, number]][]) {
      const faces = await kernelFor(doc).faces('rig_drawn')
      const face = faces.find((f) => f.type === 'plane' && f.normal!.every((v, i) => Math.abs(v - normal[i]) < 1e-6))!
      const f = frameOfFace('rig_drawn', face, clicked)
      const p = toPlane(f, clicked)
      expect(toWorld(f, p).map((v, i) => Math.abs(v - clicked[i]) < 1e-9)).toEqual([true, true, true])
      const taken = new Set(doc.features.map((x) => x.name))
      const circle = { kind: 'circle', c: p, r: 1 } as const
      expect(await volume(batch(doc, handSteps(f, circle, 'cut', 2, taken)), 'rig_drawn_cut')).toBeCloseTo(1600 - 2 * Math.PI, 1)
      expect(await volume(batch(doc, handSteps(f, circle, 'add', 2, taken)), 'rig_drawn_add')).toBeCloseTo(1600 + 2 * Math.PI, 1)
    }
    doc = batch(doc, handSteps(GROUND, { kind: 'polygon', points: [[30, 0], [40, 0], [30, 10]] }, 'body', 2, new Set(doc.features.map((x) => x.name)), 'rig_'))
    expect(await volume(doc, 'rig_drawn_2')).toBeCloseTo(100)
  })
})
