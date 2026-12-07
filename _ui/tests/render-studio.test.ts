// render isolate and section: the request passes them to the renderer, the
// answer says what was isolated and cut, and unknown bodies are refused.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Ctx, type Doc, type RenderOptions } from '../src/engine'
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

function twoBoxes(): Doc {
  let doc = run(emptyDoc(), 'box', { name: 'case', size: [40, 30, 20] })
  doc = run(doc, 'box', { name: 'lid', size: [40, 30, 2], translate: [0, 0, 25] })
  return doc
}

describe('render isolate and section', () => {
  it('passes isolate to the renderer and says what is ghosted', async () => {
    const r = await render(twoBoxes(), { views: ['iso'], isolate: ['lid'], shading: 'realistic' })
    expect(r.seen.isolate).toEqual(['lid'])
    expect(r.text).toMatch(/isolated lid \(the rest ghosted\)/)
    expect(r.text).toMatch(/Studio view: floor shadow/)
  }, 60_000)

  it('says where the section cuts', async () => {
    const r = await render(twoBoxes(), { views: ['front'], section: { axis: 'Y', at: 0 } })
    expect(r.seen.section).toEqual({ axis: 'Y', at: 0 })
    expect(r.text).toMatch(/cut at Y = 0 mm \(cut faces filled/)
  }, 60_000)

  it('refuses an unknown body to isolate', async () => {
    await expect(render(twoBoxes(), { isolate: ['nope'] })).rejects.toThrow(/nope is not a body; bodies are case, lid/)
  }, 60_000)
})
