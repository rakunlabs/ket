import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, parseArgs, prepareOperation, type Ctx, type Op } from '../src/engine'
import { readProjectFile, writeProjectFile } from '../src/engine/project-file'
import './setup'

const op = (cmd: string, args: unknown): Op => ({ cmd, args: parseArgs(command(cmd)!, args) })
const docOf = (ops: Op[]) => ops.reduce((d, o) => applyOp(d, o).doc, emptyDoc())
const ctxOf = (ops: Op[]) => ({ doc: docOf(ops), projectOps: ops }) as unknown as Ctx
const restore = (ops: Op[], revision: number) => prepareOperation(ctxOf(ops), { cmd: 'restore_version', args: { revision } }, () => undefined as never)

const ops = [
  op('box', { name: 'base', size: [20, 20, 5] }),
  op('set_parameters', { parameters: [{ name: 'w', expr: 40 }] }),
  op('box', { name: 'lid', size: ['w', 20, 2] }),
  op('delete_features', { names: ['base'] }),
]

describe('versions', () => {
  it('compares two versions', () => {
    const r = command('compare_versions')!.run!(ctxOf(ops), { from: 4, to: 1 } as never) as { changes: unknown[] }
    expect(r.changes).toEqual([
      { kind: 'removed', what: 'parameter w' },
      { kind: 'added', what: 'feature base', detail: 'box' },
      { kind: 'removed', what: 'feature lid' },
    ])
    expect(command('compare_versions')!.run!(ctxOf(ops), { from: 4 } as never)).toMatchObject({ same: true })
    expect(() => command('compare_versions')!.run!(ctxOf(ops), { from: 9 } as never)).toThrow(/no version 9/)
  })

  it('restores an earlier version as a change on top that replays by itself', async () => {
    const back = await restore(ops, 2)
    const all = [...ops, back]
    expect(docOf(all)).toEqual(docOf(ops.slice(0, 2)))
    // The arguments carry the design: apply does not look at the document it replaces.
    expect(applyOp(emptyDoc(), back).doc).toEqual(docOf(ops.slice(0, 2)))
    expect(command('restore_version')!.internal).toContain('data')
  })

  it('restores a version from before or after another restore, and exports it flat', async () => {
    const all = [...ops, await restore(ops, 2)]
    const forward = await restore(all, 4)
    expect(applyOp(docOf(all), forward).doc).toEqual(docOf(ops))
    const again = [...all, forward, op('box', { name: 'foot', size: [2, 2, 2] })]
    const nested = await restore(again, 5)
    expect(applyOp(docOf(again), nested).doc).toEqual(docOf(ops.slice(0, 2)))
    const file = writeProjectFile(again)
    expect(file).not.toContain('restore_version')
    expect(readProjectFile(file).doc).toEqual(docOf(again))
  })

  it('refuses the current version, one that does not exist and a batch', async () => {
    await expect(restore(ops, 4)).rejects.toThrow(/already at version 4/)
    await expect(restore(ops, 7)).rejects.toThrow(/no version 7/)
    await expect(restore([...ops, op('set_parameters', { parameters: [{ name: 'w', expr: 40 }] })], 4)).rejects.toThrow(/same design/)
    await expect(prepareOperation(ctxOf(ops), { cmd: 'batch', args: { steps: [{ cmd: 'restore_version', args: { revision: 1 } }] } }, () => undefined as never)).rejects.toThrow(/on its own/)
  })
})
