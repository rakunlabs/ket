// render board_only: the request asks the renderer for the PCB alone, and the
// answer lists and boxes only the board and its parts.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, prepareOperation, type Ctx, type Doc, type RenderOptions } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown) => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc

async function render(doc: Doc, args: unknown): Promise<{ text: string; seen: RenderOptions }> {
  let seen: RenderOptions | undefined
  const ctx: Ctx = {
    doc,
    kernel: localKernel(new Kernel(), doc),
    render: async (opts) => {
      seen = opts
      return { images: [], views: opts.views }
    },
  }
  const def = command('render')!
  const out = (await def.run!(ctx, parseArgs(def, args) as never)) as { text: string }
  return { text: out.text, seen: seen! }
}

async function boardInCase(): Promise<Doc> {
  const kernelFor = (d: Doc) => localKernel(new Kernel(), d)
  let doc = run(emptyDoc(), 'box', { name: 'case', size: [80, 50, 20], translate: [0, 0, -5] })
  const op = await prepareOperation({ doc, kernel: kernelFor(doc), kernelFor }, { cmd: 'batch', args: { steps: [
    { cmd: 'set_board', args: { outline: { rect: { w: 30, h: 20 } } } },
    { cmd: 'add_component', args: { ref: 'R1', footprint_name: '0603', at: [0, 0] } },
  ] } }, kernelFor)
  doc = applyOp(doc, op).doc
  return doc
}

describe('render board_only', () => {
  it('asks for the PCB alone and reports only its bodies', async () => {
    const doc = await boardInCase()
    const all = await render(doc, { views: ['iso'] })
    expect(all.seen.boardOnly).toBeUndefined()
    expect(all.text).toMatch(/Bodies: case, board, part_R1/)

    const pcb = await render(doc, { views: ['iso'], board_only: true })
    expect(pcb.seen.boardOnly).toBe(true)
    expect(pcb.text).toMatch(/\(PCB only\)\. Bodies: board, part_R1\./)
    // The box is the board's (30 × 20), not the case's (80 × 50).
    expect(pcb.text).toMatch(/Overall box \[-15, -10, /)
  }, 60_000)

  it('says what to do when there is no board', async () => {
    const doc = run(emptyDoc(), 'box', { name: 'case', size: [10, 10, 10] })
    await expect(render(doc, { board_only: true })).rejects.toThrow(/board_only needs a board.*set_board/)
  })
})

describe('render focus and labels', () => {
  it('passes focus and labels to the renderer and says what it framed', async () => {
    const doc = await boardInCase()
    const r = await render(doc, { views: ['top'], focus: ['part_R1'], labels: true })
    expect(r.seen.focus).toEqual(['part_R1'])
    expect(r.seen.labels).toBe(true)
    expect(r.text).toMatch(/framed on part_R1/)

    const named = await render(doc, { views: ['top'], labels: ['case', 'part_R1'] })
    expect(named.seen.labels).toEqual(['case', 'part_R1'])
  }, 60_000)

  it('names the bodies when focus asks for one that does not exist', async () => {
    const doc = await boardInCase()
    await expect(render(doc, { focus: ['part_J9'] })).rejects.toThrow(/part_J9 is not a body; bodies are case, board, part_R1/)
  }, 60_000)
})
