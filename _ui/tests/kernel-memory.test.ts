import { readFileSync } from 'node:fs'

import * as R from 'replicad'
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Ctx, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'

import './setup'

const fixture = (c: string) => JSON.parse(readFileSync(new URL(`./fixtures/${c}.json`, import.meta.url), 'utf8'))
const services: Ctx['services'] = { searchParts: async () => [], getPart: async (l) => fixture(l) }

async function run(doc: Doc, k: Kernel, cmd: string, args: unknown): Promise<Doc> {
  const def = command(cmd)!
  let a = parseArgs(def, args)
  if (def.prepare) a = await def.prepare({ doc, kernel: localKernel(k, doc), services }, a as never)
  return applyOp(doc, { cmd, args: a }).doc
}

async function board(k: Kernel) {
  let doc = emptyDoc()
  doc = await run(doc, k, 'set_board', { outline: { rect: { w: 40, h: 25 } } })
  doc = await run(doc, k, 'add_component', { lcsc: 'C6186', at: [5, 0] })
  doc = await run(doc, k, 'add_component', { lcsc: 'C25804', at: [-8, 4] })
  doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['U1.1', 'R1.1'] }] })
  return doc
}

const heap = () => (R.getOC() as unknown as { wasmMemory: WebAssembly.Memory }).wasmMemory.buffer.byteLength
const settle = async () => {
  // Let replicad's FinalizationRegistry free what the GC collected, as it does between worker messages.
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 5))
    ;(globalThis as { gc?: () => void }).gc?.()
  }
}

describe('kernel memory over many revisions', () => {
  it('builds the board with drills that overlap (vias on top of each other)', async () => {
    const k = new Kernel()
    let doc = await run(emptyDoc(), k, 'set_board', { outline: { rect: { w: 30, h: 20 } } })
    doc = await run(doc, k, 'add_component', { footprint_name: '0402', ref: 'R1', at: [8, -6] })
    doc = await run(doc, k, 'connect', { nets: [{ name: 'A', pins: ['R1.1'] }, { name: 'B', pins: ['R1.2'] }] })
    // Many vias so the drills go in as one compound, two of them overlapping.
    for (let i = 0; i < 12; i++) doc = await run(doc, k, 'add_via', { net: 'A', at: [-10 + i * 1.5, 0] })
    doc = await run(doc, k, 'add_via', { net: 'B', at: [-9.8, 0.05] })
    doc = await run(doc, k, 'add_via', { net: 'A', at: [3, 5] })
    doc = await run(doc, k, 'add_via', { net: 'A', at: [3.3, 5] })
    const r = k.build(doc)
    expect(r.features.filter((f) => !f.ok).map((f) => f.error)).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('rebuilds only the board solid when copper changes, not every part block', async () => {
    const k = new Kernel()
    let doc = await board(k)
    k.meshes(k.build(doc))
    const parts = [...k.cache].filter(([n]) => n.startsWith('part_')).map(([n, c]) => [n, c.shape] as const)
    const before = k.cache.get('board')!.shape
    doc = await run(doc, k, 'add_via', { net: 'A', at: [0, 5] })
    k.meshes(k.build(doc))
    expect(k.cache.get('board')!.shape).not.toBe(before)
    for (const [n, shape] of parts) expect(k.cache.get(n)!.shape).toBe(shape)
    expect(k.build(doc).bodies.filter((n) => n.startsWith('part_'))).toHaveLength(parts.length)
  })

  it('reuses ratsnest and DRC for a revision it has seen, also after a preview of another one', async () => {
    const k = new Kernel()
    const doc = await board(k)
    const other = await run(doc, k, 'add_track', { net: 'A', points: [[5, 0], [-8, 4]] })
    k.build(doc)
    const first = k.boardState(doc, { drc: true })!
    expect(k.boardState(doc)!.ratsnest).toBe(first.ratsnest)
    expect(k.boardState(doc)!.drc).toBeUndefined()
    k.build(other)
    const changed = k.boardState(other, { drc: true })!
    expect(changed.ratsnest).not.toBe(first.ratsnest)
    k.build(doc)
    const back = k.boardState(doc, { drc: true })!
    expect(back.ratsnest).toBe(first.ratsnest)
    expect(back.drc).toBe(first.drc)
    expect(back.zones).toBe(first.zones)
  })

  it('keeps the OpenCascade heap bounded while undo/preview alternate two routed revisions', async () => {
    const k = new Kernel()
    const a = await board(k)
    const vias = Array.from({ length: 200 }, (_, i) => ({ net: 'A', at: [-18 + (i % 20) * 1.8, -10 + Math.floor(i / 20) * 2.1] as [number, number], drill: 0.3, diameter: 0.6 }))
    const b: Doc = { ...a, pcb: { ...a.pcb!, vias } }
    for (let i = 0; i < 2; i++) {
      for (const d of [a, b]) {
        k.meshes(k.build(d))
        k.boardState(d)
      }
    }
    await settle()
    const start = heap()
    for (let i = 0; i < 12; i++) {
      for (const d of [a, b]) {
        k.meshes(k.build(d))
        k.boardState(d)
      }
      await settle()
    }
    // Without freeing the board's triangulation this grows by ~2 MB per rebuild (~50 MB here).
    expect(heap() - start).toBeLessThanOrEqual(24 * 1024 * 1024)
  }, 120_000)
})
