import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import type { AssemblyReport } from '../src/engine/kernel/assembly-check'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown) => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc

async function check(doc: Doc, args: unknown = {}): Promise<AssemblyReport> {
  const def = command('check_assembly')!
  const k = new Kernel()
  return (await def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)) as AssemblyReport
}
const rules = (r: AssemblyReport) => r.problems.map((p) => p.rule)

// A 60 × 40 × 5 base on z = 0.
const base = () => run(emptyDoc(), 'box', { name: 'base', size: [60, 40, 5] })

describe('check_assembly', () => {
  it('finds a floating box and clears it when the box sits on the base', async () => {
    let doc = run(base(), 'box', { name: 'cover', size: [20, 20, 3], translate: [0, 0, 12] })
    let r = await check(doc, { contacts: false })
    expect(r.ok).toBe(false)
    const p = r.problems.find((x) => x.rule === 'floating')!
    expect(p.objects).toEqual(['cover'])
    expect(p.message).toMatch(/cover floats: it touches nothing/)
    expect(p.fix).toMatch(/hole on both parts with from/)
    expect(p.at).toEqual([0, 0, 13.5])

    doc = run(base(), 'box', { name: 'cover', size: [20, 20, 3], translate: [0, 0, 5] })
    r = await check(doc, { contacts: false })
    expect(r.ok).toBe(true)
    expect(r.groups).toHaveLength(1)
    // Touching but nothing fastens them: a warning, not a failure.
    r = await check(doc)
    expect(r.ok).toBe(true)
    expect(rules(r)).toEqual(['unfastened_contact'])
    expect(r.problems[0].message).toMatch(/rests on/)
  })

  it('reports a group floating together once', async () => {
    let doc = run(base(), 'box', { name: 'a', size: [10, 10, 4], translate: [0, 0, 20] })
    doc = run(doc, 'box', { name: 'b', size: [10, 10, 4], translate: [0, 0, 24] })
    const r = await check(doc, { contacts: false })
    const floating = r.problems.filter((x) => x.rule === 'floating')
    expect(floating).toHaveLength(1)
    expect(floating[0].objects.sort()).toEqual(['a', 'b'])
    expect(floating[0].message).toMatch(/float together/)
  })

  it('honours ignore and ground', async () => {
    const doc = run(base(), 'box', { name: 'cover', size: [20, 20, 3], translate: [0, 0, 12] })
    expect((await check(doc, { ignore: ['cover'] })).ok).toBe(true)
    const r = await check(doc, { ground: ['cover'], contacts: false })
    expect(r.problems.find((x) => x.rule === 'floating')!.objects).toEqual(['base'])
  })

  it('finds a hole that points into a part with no hole there', async () => {
    // A 4 mm plate on the base with two M3 holes; the base has none under them.
    let doc = run(base(), 'box', { name: 'plate_raw', size: [30, 20, 4], translate: [0, 0, 5] })
    doc = run(doc, 'hole', { name: 'plate', target: 'plate_raw', face: { where: '>Z' }, at: [[-10, 0], [10, 0]], size: 'M3' })
    let r = await check(doc, { contacts: false })
    const open = r.problems.find((x) => x.rule === 'open_hole')!
    expect(open.severity).toBe('error')
    expect(open.objects).toContain('base')
    expect(open.message).toMatch(/holes 1, 2 of plate \(in plate\) point into base/)
    expect(open.fix).toMatch(/from: "plate"/)
    expect(r.ok).toBe(false)

    // A matching hole drilled by hand in the base: the axes now line up with a hole, only the fasteners are missing.
    doc = run(doc, 'hole', { name: 'base_holes', target: 'base', face: { where: '>Z' }, at: [[-10, 0], [10, 0]], size: 'M3', kind: 'tapped' })
    r = await check(doc, { contacts: false })
    expect(rules(r)).not.toContain('open_hole')
    expect(r.ok).toBe(true)
    expect(r.problems.find((x) => x.rule === 'unfastened_hole')?.objects).toEqual(expect.arrayContaining(['plate', 'base_holes']))
  })

  it('says a hole facing nothing is not fastening anything (info)', async () => {
    const doc = run(base(), 'hole', { name: 'drilled', target: 'base', face: { where: '>Z' }, at: [[0, 0]], size: 'M3' })
    const r = await check(doc)
    expect(r.ok).toBe(true)
    expect(r.problems).toHaveLength(1)
    expect(r.problems[0]).toMatchObject({ rule: 'hole_unused', severity: 'info' })
  })

  // TODO: runs once hole from / fasteners / Kernel.holeAxes land (parallel work).
  it.skipIf(!('holeAxes' in Kernel.prototype) || !command('fasteners'))('clears an open hole when the base gets a hole from it and fasteners', async () => {
    let doc = run(base(), 'box', { name: 'plate_raw', size: [30, 20, 4], translate: [0, 0, 5] })
    doc = run(doc, 'hole', { name: 'plate', target: 'plate_raw', face: { where: '>Z' }, at: [[-10, 0], [10, 0]], size: 'M3' })
    doc = run(doc, 'hole', { name: 'base_holes', target: 'base', from: 'plate', kind: 'insert' })
    let r = await check(doc, { contacts: false })
    expect(rules(r)).not.toContain('open_hole')
    expect(rules(r)).toContain('unfastened_hole')
    doc = run(doc, 'fasteners', { name: 'screws', holes: 'plate' })
    r = await check(doc, { contacts: false })
    expect(r.ok).toBe(true)
    expect(rules(r)).not.toContain('unfastened_hole')
    expect(rules(r)).not.toContain('no_thread')
  })

  it('wants mounting holes on a board, and something at them', async () => {
    let doc = run(base(), 'set_board', { outline: { rect: { w: 40, h: 25 } }, z: 15 })
    let r = await check(doc, { contacts: false })
    expect(rules(r)).toContain('board_no_mounting_holes')
    expect(r.problems.find((x) => x.rule === 'board_no_mounting_holes')!.severity).toBe('error')
    expect(r.problems.find((x) => x.rule === 'floating')!.objects).toEqual(['board'])

    doc = run(doc, 'add_mounting_hole', { holes: [{ at: [-15, -8], d: 3.2 }, { at: [15, 8], d: 3.2 }] })
    r = await check(doc, { contacts: false })
    expect(rules(r)).not.toContain('board_no_mounting_holes')
    expect(r.problems.find((x) => x.rule === 'board_holes_unused')?.message).toMatch(/holes 1, 2 hold nothing/)

    // Standoffs from the base to the board under both holes: held, and the holes are used.
    for (const [i, [x, y]] of [[-15, -8], [15, 8]].entries()) doc = run(doc, 'cylinder', { name: `post${i}`, r: 3, h: 10, translate: [x, y, 5] })
    r = await check(doc, { contacts: false })
    expect(rules(r)).not.toContain('floating')
    expect(rules(r)).not.toContain('board_holes_unused')
  })

  it('runs as a check kind and in get_problems', async () => {
    let doc = run(base(), 'box', { name: 'cover', size: [20, 20, 3], translate: [0, 0, 12] })
    doc = run(doc, 'set_checks', { checks: [{ name: 'held', kind: 'assembly' }] })
    const k = new Kernel()
    k.build(doc)
    const [c] = k.checks(doc)
    expect(c.ok).toBe(false)
    expect(c.detail).toMatch(/cover floats/)
    const problems = (await command('get_problems')!.run!({ doc, kernel: localKernel(new Kernel(), doc) }, parseArgs(command('get_problems')!, {}) as never)) as { problems: { id: string; rule: string }[] }
    expect(problems.problems.some((p) => p.rule === 'assembly_floating')).toBe(true)
  })
})

describe('mates through later changes', () => {
  it('a part mated to a body that later got holes still counts as fastened', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'base', size: [60, 60, 10] })
    doc = run(doc, 'box', { name: 'block_src', size: [20, 20, 10], hidden: true })
    doc = run(doc, 'transform', { name: 'block', target: 'block_src', mate: { to: 'base', to_connector: { face: { where: '>Z' } }, connector: { face: { where: '<Z' } }, kind: 'fastened' } })
    doc = run(doc, 'hole', { name: 'block_holed', target: 'block', face: { where: '>Z' }, at: [[0, 0]], d: 3, depth: 4 })
    const r = await check(doc)
    expect(r.problems.filter((p: { rule: string }) => p.rule === 'unfastened_contact')).toEqual([])
  })
})
