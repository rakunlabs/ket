// The delete/remove commands and small queries no other test names: each
// removes what it says, refuses unknown names with a message that lists what
// exists, and leaves the rest of the document alone.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, prepareOperation, type Ctx, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown) => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
async function query(doc: Doc, cmd: string, args: unknown = {}, extra: Partial<Ctx> = {}): Promise<any> {
  const def = command(cmd)!
  const k = new Kernel()
  k.build(doc)
  return def.run!({ doc, kernel: localKernel(k, doc), ...extra }, parseArgs(def, args) as never)
}
async function board(): Promise<Doc> {
  const kernelFor = (d: Doc) => localKernel(new Kernel(), d)
  const doc = emptyDoc()
  const op = await prepareOperation({ doc, kernel: kernelFor(doc), kernelFor }, { cmd: 'batch', args: { steps: [
    { cmd: 'set_board', args: {} },
    { cmd: 'add_component', args: { ref: 'R1', footprint_name: '0603', at: [-5, 0] } },
    { cmd: 'add_component', args: { ref: 'R2', footprint_name: '0603', at: [5, 0] } },
    { cmd: 'connect', args: { nets: [{ name: 'A', pins: ['R1.1', 'R2.1'] }, { name: 'B', pins: ['R1.2', 'R2.2'] }] } },
  ] } }, kernelFor)
  return applyOp(doc, op).doc
}

describe('removal commands', () => {
  it('deletes sketches, their parts and constraints, but not one in use', () => {
    let doc = run(emptyDoc(), 'sketch', { name: 's', plane: 'XY' })
    doc = run(doc, 'add_to_sketch', { sketch: 's', shapes: [{ kind: 'rect', prefix: 'r', w: 40, h: 20 }, { kind: 'circle', prefix: 'h', r: 3 }] })
    doc = run(doc, 'add_to_sketch', { sketch: 's', constraints: [{ kind: 'length', line: 'r_bottom', value: 30 }] })
    const s = () => doc.sketches.find((x) => x.name === 's')!
    const constraints = s().constraints.length
    doc = run(doc, 'remove_from_sketch', { sketch: 's', constraints: [constraints] })
    expect(s().constraints).toHaveLength(constraints - 1)
    expect(() => run(doc, 'remove_from_sketch', { sketch: 's', ids: ['nope'] })).toThrow(/no point or entity "nope"/)
    expect(() => run(doc, 'remove_from_sketch', { sketch: 's', constraints: [999] })).toThrow(/there is no #999/)

    doc = run(doc, 'extrude', { name: 'plate', sketch: 's', distance: 2 })
    expect(() => run(doc, 'delete_sketch', { name: 's' })).toThrow(/used by plate/)
    doc = run(doc, 'delete_features', { names: ['plate'] })
    doc = run(doc, 'delete_sketch', { name: 's' })
    expect(doc.sketches).toEqual([])
  })

  it('deletes checks, materials and decals by name', () => {
    let doc = run(emptyDoc(), 'box', { name: 'a', size: [10, 10, 10] })
    doc = run(doc, 'set_checks', { checks: [{ name: 'tall', kind: 'expr', expr: '1' }, { name: 'wide', kind: 'expr', expr: '1' }] })
    doc = run(doc, 'delete_checks', { names: ['tall'] })
    expect(doc.checks.map((c) => c.name)).toEqual(['wide'])
    expect(() => run(doc, 'delete_checks', { names: ['tall'] })).toThrow(/no check tall/)

    doc = run(doc, 'set_material', { name: 'alu', preset: 'aluminum' })
    doc = run(doc, 'assign_material', { names: ['a'], material: 'alu' })
    doc = run(doc, 'delete_materials', { names: ['alu'] })
    expect(doc.materials ?? []).toEqual([])
    expect(() => run(doc, 'delete_materials', { names: ['alu'] })).toThrow(/no material "alu"/)

    doc = run(doc, 'add_decal', { name: 'logo', target: 'a', at: [0, 0, 10], normal: [0, 0, 1], size: [5, 5], text: 'X' })
    doc = run(doc, 'add_decal', { name: 'side', target: 'a', at: [5, 0, 5], normal: [1, 0, 0], size: [5, 5], text: 'Y' })
    expect(() => run(doc, 'delete_decals', {})).toThrow(/give names or target/)
    doc = run(doc, 'delete_decals', { names: ['logo'] })
    expect(doc.decals!.map((d) => d.name)).toEqual(['side'])
    doc = run(doc, 'delete_decals', { target: 'a' })
    expect(doc.decals).toEqual([])
  })

  it('removes parts with their pins, holes by number, length rules and symbol places', async () => {
    let doc = await board()
    doc = run(doc, 'set_diff_pair', { name: 'pair', p: 'A', n: 'B', width: 0.2, gap: 0.15 })
    expect(() => run(doc, 'remove_length_rules', { names: ['nope'] })).toThrow(/no pair or group nope; there are: pair/)
    doc = run(doc, 'remove_length_rules', { names: ['pair'] })
    expect(doc.pcb!.diff_pairs ?? []).toEqual([])

    doc = run(doc, 'place_symbol', { moves: [{ ref: 'R1', at: [123, 47] }] })
    expect(doc.pcb!.components.find((c) => c.ref === 'R1')!.sch).toEqual([120, 50])
    doc = run(doc, 'place_symbol', { moves: [{ ref: 'R1' }] })
    expect(doc.pcb!.components.find((c) => c.ref === 'R1')!.sch).toBeUndefined()

    doc = run(doc, 'add_mounting_hole', { holes: [{ at: [-8, 4], d: 2 }, { at: [8, 4], d: 2 }, { at: [0, -4], d: 3 }] })
    expect(() => run(doc, 'remove_mounting_holes', {})).toThrow(/give numbers/)
    expect(() => run(doc, 'remove_mounting_holes', { numbers: [9] })).toThrow(/no mounting hole 9; there are 3/)
    doc = run(doc, 'remove_mounting_holes', { numbers: [2] })
    expect(doc.pcb!.holes.map((h) => h.at)).toEqual([[-8, 4], [0, -4]])
    doc = run(doc, 'remove_mounting_holes', { all: true })
    expect(doc.pcb!.holes).toEqual([])

    expect(() => run(doc, 'remove_components', { refs: ['R9'] })).toThrow(/no component R9; components are: R1, R2/)
    doc = run(doc, 'remove_components', { refs: ['R2'] })
    expect(doc.pcb!.components.map((c) => c.ref)).toEqual(['R1'])
    // Nets that are left with fewer than two pins are tidied away with the part.
    expect(doc.pcb!.nets.flatMap((n) => n.pins).some((p) => p.startsWith('R2.'))).toBe(false)
  })
})

describe('small queries', () => {
  it('get_feature, list_solids and get_history', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'a', size: [10, 10, 10] })
    doc = run(doc, 'box', { name: 'b', size: [4, 4, 4], translate: [20, 0, 0] })
    doc = run(doc, 'boolean', { name: 'both', op: 'union', target: 'a', tools: ['b'] })
    const f = await query(doc, 'get_feature', { name: 'both' })
    expect(f.definition.type).toBe('boolean')
    expect(f.status.ok).toBe(true)
    await expect(query(doc, 'get_feature', { name: 'nope' })).rejects.toThrow(/features are: a, b, both/)
    const solids = await query(doc, 'list_solids', { name: 'both' })
    expect(solids.count).toBe(2)
    expect(solids.solids.map((s: { volume: number }) => Math.round(s.volume)).sort((x: number, y: number) => x - y)).toEqual([64, 1000])

    await expect(query(doc, 'get_history')).rejects.toThrow(/open Ket project session/)
    const ops = [{ cmd: 'box', args: {} }, { cmd: 'box', args: {} }, { cmd: 'boolean', args: { op: 'union' } }]
    const h = await query(doc, 'get_history', { offset: 1, limit: 1, detail: 'full' }, { projectOps: ops, revision: 3 })
    expect(h).toMatchObject({ total: 3, revision: 3, truncated: true, operations: [{ seq: 2, cmd: 'box', args: {} }] })
  })

  it('find_bricks searches the catalog by words and category', async () => {
    const beams = await query(emptyDoc(), 'find_bricks', { query: 'beam' })
    expect(beams.parts.length).toBeGreaterThan(0)
    expect(beams.parts.every((p: { title: string }) => /beam/i.test(p.title))).toBe(true)
    const wheels = await query(emptyDoc(), 'find_bricks', { category: 'wheel' })
    expect(wheels.parts.every((p: { category: string }) => p.category === 'wheel')).toBe(true)
  })
})
