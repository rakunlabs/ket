import { describe, expect, it } from 'vitest'

import { type Ctx, type Doc, applyOp, command, emptyDoc, localKernel, parseArgs } from '../src/engine'
import { resolveSteps } from '../src/engine/build-commands'
import { cutPlan } from '../src/engine/cut-plan'
import { Kernel } from '../src/engine/kernel'
import { read3MF } from '../src/engine/model-files'
import { minRect, planPrint, qrot } from '../src/engine/print-plan'
import { layoutTemplate, templatePDF } from '../src/engine/template'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
async function query(doc: Doc, cmd: string, args: unknown = {}, extra: Partial<Ctx> = {}) {
  const files: { name: string; blob: Blob }[] = []
  const ctx: Ctx = { doc, kernel: localKernel(new Kernel(), doc), download: async (name, blob) => (files.push({ name, blob }), name), ...extra }
  const def = command(cmd)!
  return { out: (await def.run!(ctx, parseArgs(def, args) as never)) as any, files }
}
const boxMesh = (w: number, d: number, h: number) => ({
  positions: new Float32Array([0, 0, 0, w, 0, 0, w, d, 0, 0, d, 0, 0, 0, h, w, 0, h, w, d, h, 0, d, h]),
  triangles: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]),
})

describe('plan_print', () => {
  it('lays a tray open side up, inside the bed, and says what needs support', async () => {
    // Modelled upside down: open at the bottom.
    let doc = run(emptyDoc(), 'box', { name: 'block', size: [80, 50, 30] })
    doc = run(doc, 'shell', { name: 'tray', target: 'block', thickness: 2, open: { where: '<Z' } })
    const { out } = await query(doc, 'plan_print')
    expect(out).toMatchObject({ ok: true, plates: 1, bed: [256, 256, 256] })
    expect(out.parts[0].down).toEqual([0, 0, 1])
    expect(out.parts[0].overhang).toBe(0)
    expect(out.parts[0].contact).toBeCloseTo(4000, 0)
    doc = run(doc, 'set_printer', { down: { tray: '-Z' } })
    const forced = (await query(doc, 'plan_print')).out.parts[0]
    expect(forced.overhang).toBeCloseTo(76 * 46, 0)
    expect(forced.support).toMatch(/supports/)
    expect(run(doc, 'set_printer', { down: { tray: null } }).build).toBeUndefined()
  })

  it('writes one 3MF per plate with the parts where the plan puts them', async () => {
    let doc = run(emptyDoc(), 'set_printer', { bed: [100, 100, 50] })
    for (const n of ['a', 'b', 'c']) doc = run(doc, 'box', { name: n, size: [80, 40, 10], translate: [500, 0, 7] })
    const { out, files } = await query(doc, 'plan_print', { export: true })
    expect(out.plates).toBe(2)
    expect(files.map((f) => f.name)).toEqual(['print-plate1.3mf', 'print-plate2.3mf'])
    const m = await read3MF(await files[0].blob.arrayBuffer())
    expect(m.objects).toHaveLength(2)
    // Placing parts for the printer leaves the design alone.
    expect(doc.features.map((f) => f.name)).toEqual(['a', 'b', 'c'])
  })

  it('keeps every part on its plate without overlaps, and reports what is too big', () => {
    const items = [[90, 20, 5], [60, 60, 5], [30, 30, 5], [30, 30, 5], [95, 40, 5], [140, 10, 5]].map(([w, d, h], i) => ({ name: `p${i}`, bodies: [`p${i}`], mesh: boxMesh(w, d, h) }))
    const plan = planPrint(items, [120, 120, 100])
    expect(plan.too_big.map((x) => x.item)).toEqual(['p5'])
    const boxes = plan.placements.map((p) => {
      const m = items.find((i) => i.name === p.item)!.mesh.positions
      const pts = Array.from({ length: 8 }, (_, i) => qrot(p.q, [m[i * 3], m[i * 3 + 1], m[i * 3 + 2]]).map((v, k) => v + p.t[k]))
      return { plate: p.plate, lo: [0, 1, 2].map((k) => Math.min(...pts.map((q) => q[k]))), hi: [0, 1, 2].map((k) => Math.max(...pts.map((q) => q[k]))) }
    })
    for (const [i, b] of boxes.entries()) {
      expect(b.lo[2]).toBeCloseTo(0, 3)
      for (const k of [0, 1]) {
        expect(b.lo[k]).toBeGreaterThan(4.9)
        expect(b.hi[k]).toBeLessThan(115.1)
      }
      for (const o of boxes.slice(i + 1)) if (o.plate === b.plate) expect([0, 1].some((k) => b.hi[k] <= o.lo[k] + 1e-3 || o.hi[k] <= b.lo[k] + 1e-3)).toBe(true)
    }
  })

  it('prints a group as one object and refuses unknown printers', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'shell', size: [40, 40, 5] })
    doc = run(doc, 'box', { name: 'window', size: [10, 10, 2], translate: [0, 0, 5] })
    doc = run(doc, 'set_group', { name: 'top', bodies: ['shell', 'window'] })
    const { out } = await query(doc, 'plan_print', { groups: ['top'] })
    expect(out.parts).toHaveLength(1)
    expect(out.parts[0]).toMatchObject({ item: 'top', bodies: ['shell', 'window'], size: [40, 40, 7] })
    expect(() => run(doc, 'set_printer', { printer: 'Nope 3000' })).toThrow(/use one of Bambu/)
  })

  it('knows that two nozzles together reach less of the bed than one', async () => {
    const doc = run(emptyDoc(), 'box', { name: 'bar', size: [240, 240, 5] })
    const one = (await query(run(doc, 'set_printer', { printer: 'Bambu X2D' }), 'plan_print')).out
    expect(one).toMatchObject({ ok: true, printer: 'Bambu X2D', bed: [256, 256, 260] })
    const both = (await query(run(doc, 'set_printer', { printer: 'Bambu X2D (both nozzles)' }), 'plan_print')).out
    expect(both).toMatchObject({ ok: false, bed: [235.5, 256, 256], too_big: [{ item: 'bar' }] })
  })
})

describe('cut_list', () => {
  it('measures boards in any position and plans the cuts', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'shelf_a', size: [800, 235, 19] })
    doc = run(doc, 'box', { name: 'shelf_b', size: [800, 235, 19], translate: [0, 0, 300] })
    doc = run(doc, 'box', { name: 'side', size: [19, 235, 700], rotate: [0, 20, 0], translate: [600, 0, 0] })
    doc = run(doc, 'sphere', { name: 'knob', r: 10, translate: [0, 500, 0] })
    const { out } = await query(doc, 'cut_list', { stock: [{ name: 'pine', length: 2438, width: 235, thickness: 19 }] })
    expect(out.parts).toMatchObject([{ length: 800, width: 235, thickness: 19, count: 2 }, { name: 'side', length: 700, width: 235, thickness: 19, count: 1 }])
    expect(out.buy).toEqual([{ stock: 'pine', count: 1 }])
    expect(out.skipped[0].name).toBe('knob')
  })

  it('counts the kerf, and names parts no stock fits', () => {
    const part = { name: 'p', length: 500, width: 100, thickness: 18, count: 2 }
    const s = { name: 's', length: 1000, width: 100, thickness: 18 }
    expect(cutPlan([part], [s], { kerf: 0 }).buy[0].count).toBe(1)
    expect(cutPlan([part], [s], { kerf: 3 }).buy[0].count).toBe(2)
    expect(cutPlan([{ ...part, thickness: 12 }], [s]).no_stock[0].reason).toMatch(/12 mm thick/)
    const tall = [{ name: 't', length: 300, width: 200, thickness: 3, count: 1 }]
    const sheet = [{ name: 'm', length: 200, width: 300, thickness: 3 }]
    expect(cutPlan(tall, sheet).no_stock).toHaveLength(1)
    expect(cutPlan(tall, sheet, { rotate: true }).buy).toEqual([{ stock: 'm', count: 1 }])
  })

  it('squares up a turned outline', () => {
    const a = 0.3
    const pts = [[0, 0], [100, 0], [100, 40], [0, 40]].map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)] as [number, number])
    const r = minRect(pts)
    expect([r.length, r.width].map((v) => Math.round(v * 1000) / 1000)).toEqual([100, 40])
  })
})

describe('export_template', () => {
  it('tiles a panel over pages in true size with its holes', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'panel', size: [400, 250, 6] })
    doc = run(doc, 'cylinder', { name: 'drill', r: 4, h: 20, translate: [100, 50, -5] })
    doc = run(doc, 'boolean', { name: 'side', op: 'cut', target: 'panel', tools: ['drill'] })
    const { out, files } = await query(doc, 'export_template', { body: 'side' })
    expect(out).toMatchObject({ scale: '1:1', size: [400, 250], holes: [{ d: 8 }] })
    expect(out.pages).toBeGreaterThan(1)
    const pdf = await files[0].blob.text()
    expect(pdf.match(/\/Type \/Page /g)).toHaveLength(out.pages)
    expect(pdf).toContain('/PrintScaling /None')
    expect(pdf).toContain('(D8)')
  })

  it('covers the whole outline and keeps the scale', () => {
    const cut = [[[0, 0], [300, 0], [300, 100], [0, 100], [0, 0]]] as [number, number][][]
    const lay = layoutTemplate({ title: 't', cut }, 'A4')
    expect(lay.origin[0]).toBeLessThanOrEqual(0)
    expect(lay.origin[0] + lay.area[0] + (lay.cols - 1) * lay.step[0]).toBeGreaterThanOrEqual(300)
    // The bottom edge as drawn: 300 mm in points, whatever page it starts on.
    const m = new TextDecoder().decode(templatePDF({ title: 't', cut }, lay)).match(/([-\d.]+) ([-\d.]+) m ([-\d.]+) \2 l/)!
    expect(((Number(m[3]) - Number(m[1])) * 25.4) / 72).toBeCloseTo(300, 1)
    expect(() => layoutTemplate({ title: 't', cut: [[[0, 0], [5000, 5000]]] }, 'A4')).toThrow(/larger paper/)
  })
})

describe('build steps', () => {
  const base = () => {
    let doc = run(emptyDoc(), 'box', { name: 'base', size: [40, 40, 5] })
    doc = run(doc, 'box', { name: 'lid', size: [40, 40, 2], translate: [0, 0, 5] })
    return run(doc, 'set_build_steps', { steps: [{ title: 'Start with the base', adds: ['base'], hardware: ['wood glue'] }, { title: 'Glue the lid on', adds: ['lid'] }], tools: ['clamp'] })
  }

  it('tracks what is there after each step and follows renames', async () => {
    const { out } = await query(base(), 'get_build')
    expect(out).toMatchObject({ ok: true, make: ['base', 'lid'], hardware: ['wood glue'], tools: ['clamp'] })
    const doc = run(base(), 'rename_feature', { name: 'lid', to: 'cover' })
    expect(resolveSteps(doc, ['base', 'cover']).steps[1]).toMatchObject({ adds: ['cover'], present: ['base', 'cover'] })
  })

  it('says when the design moved on', async () => {
    let doc = run(base(), 'box', { name: 'foot', size: [5, 5, 5], translate: [0, 0, -5] })
    expect((await query(doc, 'get_build')).out.problems).toEqual(['no step adds foot'])
    doc = run(doc, 'delete_features', { names: ['lid'] })
    expect((await query(doc, 'get_build')).out.problems[0]).toMatch(/adds "lid", which is not a visible body/)
    expect(() => run(doc, 'set_build_steps', { steps: [{ title: 'x', adds: ['nope'] }] })).toThrow(/no body "nope"/)
  })

  it('draws one tile per step and writes the guide', async () => {
    const tiles: any[] = []
    const image = { mime: 'image/png', data: 'AAAA' }
    const extra = { renderSheet: async (t: any[]) => (tiles.push(...t), image), render: async () => ({ images: [image], views: ['iso'] }) } as unknown as Partial<Ctx>
    await query(base(), 'get_build', { pictures: true }, extra)
    expect(tiles.map((t) => [t.hide, t.highlight])).toEqual([[['lid'], ['base']], [[], ['lid']]])
    const { files } = await query(base(), 'export_build_guide', { cut: true }, extra)
    const html = await files[0].blob.text()
    expect(html).toContain('2. Glue the lid on')
    expect(html).toContain('1 × 40 × 40 × 5 mm: base')
  })
})
