import { describe, expect, it } from 'vitest'

import { applyOp, emptyDoc, localKernel, mutationReport, prepareOperation, replayOperations, touchedNames, type Op } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import './setup'

describe('AI operation boundaries', () => {
  it('reports the features an op names, also through names and batch steps', () => {
    const op: Op = { cmd: 'batch', args: { steps: [{ cmd: 'box', args: { name: 'a' } }, { cmd: 'set_appearance', args: { names: ['b', 'c'] } }] } }
    expect([...touchedNames(op)].sort()).toEqual(['a', 'b', 'c'])
    const doc = applyOp(applyOp(emptyDoc(), { cmd: 'box', args: { name: 'a', size: [10, 10, 10] } }).doc, { cmd: 'box', args: { name: 'b', size: [5, 5, 5] } }).doc
    const build = new Kernel().build(doc)
    const r = mutationReport('ok', 2, build, { cmd: 'set_appearance', args: { names: ['b'], color: '#ff0000' } })
    expect(r.features?.map((f) => f.name)).toEqual(['b'])
    expect(r.ok).toBe(true)
    expect(mutationReport('x', 1, undefined, op)).toMatchObject({ ok: false, error: /failed to build/ })
  })

  it('prepares dependent steps against the preceding scratch document', async () => {
    const doc = emptyDoc(), kernel = new Kernel()
    const kernelFor = (d: typeof doc) => localKernel(kernel, d)
    const op = await prepareOperation({ doc, kernel: kernelFor(doc) }, { cmd: 'batch', args: { steps: [
      { cmd: 'set_board', args: {} },
      { cmd: 'add_component', args: { footprint_name: '0603', at: [0, 0], ref: 'R1' } },
      { cmd: 'add_board_artwork', args: { name: 'logo', bitmap: ['#'], at: [0, 5], width: 2 } },
    ] } }, kernelFor)
    expect(doc.pcb).toBeUndefined()
    const next = applyOp(doc, op).doc
    expect(next.pcb!.components[0].ref).toBe('R1')
    expect(next.pcb!.artwork).toHaveLength(1)
  })

  it('fails atomically on an invalid later step and forbids queries/nested batches', async () => {
    const doc = emptyDoc(), kernelFor = (d: typeof doc) => localKernel(new Kernel(), d), ctx = { doc, kernel: kernelFor(doc) }
    for (const step of [{ cmd: 'get_document', args: {} }, { cmd: 'batch', args: { steps: [{ cmd: 'set_board', args: {} }] } }, { cmd: 'move_component', args: { moves: [{ ref: 'missing', at: [0, 0] }] } }]) {
      await expect(prepareOperation(ctx, { cmd: 'batch', args: { steps: [{ cmd: 'set_board', args: {} }, step] } }, kernelFor)).rejects.toThrow(/step 2.*nothing was changed/)
    }
    expect(doc).toEqual(emptyDoc())
  })

  it('stops at the first replay error instead of silently skipping it', () => {
    const ops: { seq: number; op: Op }[] = [
      { seq: 1, op: { cmd: 'set_board', args: {} } },
      { seq: 2, op: { cmd: 'newer_unknown_command', args: {} } },
      { seq: 3, op: { cmd: 'set_description', args: { description: 'must not replay' } } },
    ]
    const result = replayOperations(ops, 3)
    expect(result.failure).toMatchObject({ seq: 2, last_good_seq: 1 })
    expect(result.doc.meta.description).toBeUndefined()
    expect(result.summaries).toHaveLength(1)
    expect(replayOperations(ops, 1).failure).toBeUndefined()
    expect(replayOperations([ops[0], ops[2]], 3).failure?.error).toContain('missing operation 2')
  })

  it('replays from a kept revision to the same document as from the start', () => {
    const ops: { seq: number; op: Op }[] = [{ seq: 1, op: { cmd: 'set_parameters', args: { parameters: [{ name: 'w', expr: 4 }] } } }]
    for (let i = 0; i < 20; i++) ops.push({ seq: i + 2, op: { cmd: 'box', args: { name: `b${i}`, size: [10, 'w + 2', 5], translate: [i * 12, 0, 0] } } })
    const full = replayOperations(ops, 21, { trail: 3 })
    expect(full.trail.map((t) => t.seq)).toEqual([19, 20, 21])
    expect(full.trail[2].doc).toBe(full.doc)

    // Undo by one: nothing is applied again, the kept document is the answer.
    const undo = replayOperations(ops, 20, { from: full.trail[0] })
    expect(undo.summaries.map((s) => s.seq)).toEqual([20])
    expect(undo.doc).toEqual(replayOperations(ops, 20).doc)
    // A kept revision past the head cannot be used, and a broken log still stops.
    expect(replayOperations(ops, 10, { from: full.trail[0] }).doc).toEqual(replayOperations(ops, 10).doc)
    const broken = [...ops.slice(0, 20), { seq: 21, op: { cmd: 'newer_unknown_command', args: {} } }]
    expect(replayOperations(broken, 21, { from: full.trail[0] }).failure).toMatchObject({ seq: 21, last_good_seq: 20 })
    expect(replayOperations(ops.slice(0, 19), 21, { from: full.trail[0] }).failure?.error).toContain('missing operation 20')
  })
})
