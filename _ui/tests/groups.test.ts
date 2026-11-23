import { describe, expect, it } from 'vitest'

import { type Ctx, type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import './setup'

function run(doc: Doc, cmd: string, args: unknown): Doc {
  return applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
}

const kernelFor = (doc: Doc) => localKernel(new Kernel(), doc)

async function exportNames(doc: Doc, args: unknown): Promise<string[]> {
  const def = command('export')!
  const ctx: Ctx = { doc, kernel: kernelFor(doc), kernelFor, download: async () => '' }
  const r = (await def.run!(ctx, parseArgs(def, args) as never)) as { bodies: string[] }
  return r.bodies
}

function base(): Doc {
  let doc = emptyDoc()
  doc = run(doc, 'box', { name: 'shell', size: [20, 20, 5] })
  doc = run(doc, 'box', { name: 'window', size: [4, 4, 1], translate: [0, 0, 5] })
  doc = run(doc, 'box', { name: 'base_raw', size: [20, 20, 3], translate: [0, 0, -3] })
  doc = run(doc, 'box', { name: 'hole', size: [2, 2, 5], translate: [0, 0, -4] })
  doc = run(doc, 'boolean', { name: 'base', op: 'cut', target: 'base_raw', tools: ['hole'] })
  return doc
}

describe('body groups', () => {
  it('export every body of a group in one file', async () => {
    const doc = run(base(), 'set_group', { name: 'top_print', bodies: ['shell', 'window'], note: 'two materials' })
    expect(doc.groups).toEqual([{ name: 'top_print', bodies: ['shell', 'window'], note: 'two materials' }])
    expect(await exportNames(doc, { format: '3mf', groups: ['top_print'] })).toEqual(['shell', 'window'])
    expect(await exportNames(doc, { format: 'stl', groups: ['top_print'], names: ['base'] })).toEqual(['base', 'shell', 'window'])
    await expect(exportNames(doc, { format: 'stl', groups: ['nope'] })).rejects.toThrow(/no group nope; groups are: top_print/)
  })

  it('accept only bodies, and replace a group by name', () => {
    expect(() => run(base(), 'set_group', { name: 'g', bodies: ['base_raw'] })).toThrow(/consumed/)
    expect(() => run(base(), 'set_group', { name: 'g', bodies: ['ghost'] })).toThrow(/no body ghost/)
    let doc = run(base(), 'set_group', { name: 'g', bodies: ['shell'] })
    doc = run(doc, 'set_group', { name: 'g', bodies: ['base', 'base'] })
    expect(doc.groups).toEqual([{ name: 'g', bodies: ['base'] }])
  })

  it('follow renames and deletes', () => {
    let doc = run(base(), 'set_group', { name: 'g', bodies: ['shell', 'window'] })
    doc = run(doc, 'rename_feature', { name: 'window', to: 'eye' })
    expect(doc.groups![0].bodies).toEqual(['shell', 'eye'])
    doc = run(doc, 'delete_features', { names: ['eye'] })
    expect(doc.groups![0].bodies).toEqual(['shell'])
    doc = run(doc, 'delete_features', { names: ['shell'] })
    expect(doc.groups).toBeUndefined()
    doc = run(run(base(), 'set_group', { name: 'g', bodies: ['shell'] }), 'delete_groups', { names: ['g'] })
    expect(doc.groups).toBeUndefined()
  })
})
