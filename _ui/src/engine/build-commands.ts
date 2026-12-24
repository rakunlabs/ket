// From design to object: how each part prints (plan_print), cut lists and
// paper templates for parts made by hand, and the assembly steps with the
// guide that goes to the workbench.

import { z } from 'zod'

import { bom } from './assembly-commands'
import { guideHtml, type GuideStep } from './build-guide'
import { compact } from './commands'
import { type CutPart, cutPlan } from './cut-plan'
import { type BuildStep, type Doc, bodies, cloneDoc, findFeature } from './doc'
import type { Line } from './drawing'
import type { FaceInfo } from './kernel'
import { requireHealthyHistory } from './operations'
import { DEFAULT_PRINTER, minRect, PRINTERS, type PrintPlan } from './print-plan'
import { command, type Ctx, define, type RenderOptions } from './registry'
import { featureRef, selector } from './schema'
import { boxOfLines, circlesOf, layoutTemplate, TEMPLATE_PAPER, templatePDF } from './template'
import type { V3 } from './vec3'

const r1 = (v: number) => Math.round(v * 10) / 10

/** Bodies someone makes: not bought parts, bricks or the board. */
export function madeBodies(doc: Doc): string[] {
  const made = bom(doc).made_parts as string[]
  return made.filter((n) => findFeature(doc, n)?.type !== 'brick')
}

function store(doc: Doc, b: NonNullable<Doc['build']>) {
  const next = compact({ ...b, steps: b.steps?.length ? b.steps : undefined })
  if (Object.keys(next).length) doc.build = next
  else delete doc.build
}

async function buildWith(ctx: Ctx, names: string[]) {
  const build = await ctx.kernel.build()
  const unknown = names.filter((n) => !build.bodies.includes(n))
  if (unknown.length) throw new Error(`${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not a visible body; bodies are ${build.bodies.join(', ') || '(none)'}`)
  return build
}

// ── Printing ────────────────────────────────────────────────────────────

define({
  name: 'set_printer',
  group: 'project',
  kind: 'mutate',
  description:
    `The 3D printer the parts are made on, for plan_print and the bed view, and which way down parts print. printer: one of ${Object.keys(PRINTERS).join(', ')}; or bed [width, depth, height] mm for another. down fixes the side that lies on the bed per body as a model direction ("-Z" as modelled, "+Z" upside down, "-X" on its left side); null goes back to automatic. Fix it when strength decides (layers along the load) or a face must be smooth. The geometry does not change.`,
  args: z
    .object({
      printer: z.string().optional(),
      bed: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).optional().describe('Another printer: usable width, depth, height in mm'),
      down: z.record(z.string(), z.enum(['+X', '-X', '+Y', '-Y', '+Z', '-Z']).nullable()).optional().describe('Per body, the model direction that faces the bed'),
    })
    .refine((x) => x.printer || x.bed || x.down, { message: 'give printer, bed or down' })
    .refine((x) => !(x.printer && x.bed), { message: 'give printer or bed, not both' }),
  examples: [{ printer: 'Bambu A1' }, { bed: [300, 300, 400] }, { down: { lid: '+Z' } }],
  apply(doc, a) {
    if (a.printer && !PRINTERS[a.printer]) throw new Error(`no printer "${a.printer}" in the list; use one of ${Object.keys(PRINTERS).join(', ')}, or bed: [width, depth, height]`)
    const next = cloneDoc(doc)
    const b = { ...(next.build ?? {}) }
    if (a.printer) {
      b.printer = a.printer
      delete b.bed
    }
    if (a.bed) {
      b.bed = a.bed
      delete b.printer
    }
    if (a.down) {
      const down = { ...(b.down ?? {}) }
      for (const [n, d] of Object.entries(a.down)) {
        if (!d) delete down[n]
        else if (!findFeature(next, n)) throw new Error(`down: no body "${n}"`)
        else down[n] = d
      }
      if (Object.keys(down).length) b.down = down
      else delete b.down
    }
    store(next, b)
    return { doc: next, summary: [a.printer ? `printer ${a.printer}` : '', a.bed ? `print bed ${a.bed.join(' × ')} mm` : '', a.down ? `print direction ${Object.entries(a.down).map(([n, d]) => `${n} ${d ?? 'automatic'}`).join(', ')}` : ''].filter(Boolean).join('; ') }
  },
})

const AXIS: Record<string, V3> = { '+X': [1, 0, 0], '-X': [-1, 0, 0], '+Y': [0, 1, 0], '-Y': [0, -1, 0], '+Z': [0, 0, 1], '-Z': [0, 0, -1] }

/** Plates stand side by side in pictures and in the 3D view. */
export const plateOffset = (plan: PrintPlan, plate: number): V3 => [plate * (plan.bed[0] + 30), 0, 0]

define({
  name: 'plan_print',
  group: 'query',
  kind: 'query',
  description:
    'Lay the printed parts on the printer\'s bed (set_printer; default Bambu A1, 256 mm) without changing the design: picks the side each part prints on (least support, wide foot), turns and packs them on as many plates as needed, and reports per part the plate, the size as it lies, bed contact and the overhang area that needs support, and parts too big for the printer (split them, or pick another). Default: every made body; bought parts, bricks and the board are left out. groups prints the bodies of a set_group as one object (a shell with clear windows). export: true downloads one 3MF per plate, ready for the slicer. image: true shows the plates. Use it instead of arrange unless the arrangement itself must be part of the design.',
  args: z.object({
    names: z.array(featureRef).min(1).optional().describe('Bodies to print (default every made body)'),
    groups: z.array(z.string()).optional().describe('Groups (set_group) to print as one object each'),
    gap: z.number().min(0).max(50).optional().describe('Space between parts, mm (default 5)'),
    export: z.boolean().optional().describe('Download a 3MF per plate'),
    filename: z.string().optional().describe('Name of the files without the extension (default "print")'),
    image: z.boolean().optional().describe('Return a picture of the plates'),
  }),
  examples: [{}, { names: ['case', 'lid'], image: true }, { export: true }],
  async run(ctx, a) {
    requireHealthyHistory(ctx)
    const groups = (a.groups ?? []).map((n) => {
      const g = ctx.doc.groups?.find((x) => x.name === n)
      if (!g) throw new Error(`no group "${n}"; groups are ${(ctx.doc.groups ?? []).map((x) => x.name).join(', ') || '(none; add one with set_group)'}`)
      return g
    })
    const grouped = new Set(groups.flatMap((g) => g.bodies))
    const single = (a.names ?? (a.groups?.length ? [] : madeBodies(ctx.doc))).filter((n) => !grouped.has(n))
    const all = [...single, ...grouped]
    if (!all.length) throw new Error('nothing to print: the design has no made bodies yet; give names')
    const build = await buildWith(ctx, all)
    const b = ctx.doc.build ?? {}
    const bed = b.bed ?? PRINTERS[b.printer ?? DEFAULT_PRINTER] ?? PRINTERS[DEFAULT_PRINTER]
    const down = (n: string) => (b.down?.[n] ? AXIS[b.down[n]] : undefined)
    const plan = await ctx.kernel.printPlan({
      items: [...single.map((n) => ({ name: n, bodies: [n], down: down(n) })), ...groups.map((g) => ({ name: g.name, bodies: g.bodies, down: g.bodies.map(down).find(Boolean) }))],
      bed,
      gap: a.gap,
    })
    const files: string[] = []
    if (a.export) {
      if (!ctx.download) throw new Error('export is only available in the browser')
      if (!plan.placements.length) throw new Error(`nothing fits the printer (${bed.join(' × ')} mm): ${plan.too_big.map((x) => `${x.item} is ${x.size.join(' × ')}`).join(', ')}`)
      for (let i = 0; i < plan.plates; i++) {
        const on = plan.placements.filter((p) => p.plate === i)
        const at = Object.fromEntries(on.flatMap((p) => p.bodies.map((n) => [n, { q: p.q, t: p.t }])))
        const file = `${a.filename ?? 'print'}${plan.plates > 1 ? `-plate${i + 1}` : ''}.3mf`
        await ctx.download(file, await ctx.kernel.export('3mf', Object.keys(at), undefined, at))
        files.push(file)
      }
    }
    let images: { mime: string; data: string }[] | undefined
    if (a.image) {
      if (!ctx.render) throw new Error('image is only available in the browser')
      const shown = new Set(plan.placements.flatMap((p) => p.bodies))
      const out = await ctx.render({
        views: ['iso'],
        size: 768,
        hide: [...build.bodies.filter((n) => !shown.has(n)), ...(ctx.doc.sketches ?? []).map((s) => s.name)],
        poses: Object.fromEntries(plan.placements.flatMap((p) => p.bodies.map((n) => [n, { q: p.q, t: p.t }]))),
        offsets: Object.fromEntries(plan.placements.flatMap((p) => p.bodies.map((n) => [n, plateOffset(plan, p.plate)]))),
        traces: Array.from({ length: plan.plates }, (_, i) => {
          const [x] = plateOffset(plan, i)
          return { name: `plate ${i + 1}`, color: '#4a7fc9', points: [[x, 0, 0], [x + bed[0], 0, 0], [x + bed[0], bed[1], 0], [x, bed[1], 0], [x, 0, 0]] as V3[] }
        }),
      })
      images = out.images
    }
    return {
      ok: !plan.too_big.length,
      printer: b.bed ? 'custom' : (b.printer ?? `${DEFAULT_PRINTER} (default; set_printer picks yours)`),
      bed,
      plates: plan.plates,
      parts: plan.placements.map((p) => ({ ...p, plate: p.plate + 1, ...(p.overhang > 1 ? { support: `${p.overhang} mm² is steeper than 45°: turn on supports, or change the shape or down` } : {}) })),
      ...(plan.too_big.length ? { too_big: plan.too_big.map((x) => ({ ...x, fix: 'split the part (cut it and join with pins or screws), or use a larger printer' })) } : {}),
      ...(files.length ? { files } : {}),
      ...(images ? { images } : {}),
    }
  },
})

// ── Cutting by hand ─────────────────────────────────────────────────────

interface FlatPart {
  loops: Line[]
  thickness: number
  area: number
  /** The part is this outline all the way through. */
  plain: boolean
}

/** The broadest flat side of a body with its outline: what is traced and cut. */
async function broadSide(ctx: Ctx, name: string, face?: z.infer<typeof selector>): Promise<FlatPart> {
  let faces: FaceInfo[]
  try {
    faces = (await ctx.kernel.faces(name, face)).filter((f) => f.type === 'plane')
  } catch (e) {
    throw new Error(`${name}: ${(e as Error).message}`)
  }
  const f = faces.sort((a, b) => b.area - a.area)[0]
  if (!f) throw new Error(`${name} has no flat side${face ? ' that the selector picks' : ''}; a template needs one (draw a sketch of the outline and use sketch)`)
  const e = 0.01
  const pick = { type: 'plane', inBox: [f.center.map((v) => v - e), f.center.map((v) => v + e)] as [V3, V3], ...(f.normal ? { where: axisTerm(f.normal) } : {}) }
  const { loops } = await ctx.kernel.profile({ feature: name, face: pick })
  const volume = Number((await ctx.kernel.measure(name)).volume)
  const thickness = volume / f.area
  // The same outline all through: the opposite side is as large.
  const twin = faces.some((g) => g !== f && Math.abs(g.area - f.area) < f.area * 0.002 && f.normal && Math.abs(Math.abs((g.center[0] - f.center[0]) * f.normal[0] + (g.center[1] - f.center[1]) * f.normal[1] + (g.center[2] - f.center[2]) * f.normal[2]) - thickness) < Math.max(0.05, thickness * 0.02))
  return { loops, thickness, area: f.area, plain: twin }
}

/** "+Z" for an axis-parallel normal: tells the two sides of a thin part apart. */
function axisTerm(n: V3): string | undefined {
  const i = n.findIndex((v) => Math.abs(v) > 0.999)
  return i < 0 ? undefined : `${n[i] > 0 ? '+' : '-'}${'XYZ'[i]}`
}

define({
  name: 'cut_list',
  group: 'query',
  kind: 'query',
  description:
    'Parts to cut from boards or sheets (wood, plywood, acrylic, foam board): length × width × thickness of every made body in whatever position it stands, equal parts counted together, with warnings for parts that are not one flat outline. With stock (what the shop sells) it also plans the cuts: how many boards to buy and which pieces come out of each, in strips a saw can cut, with the kerf. Model wooden parts at real sizes (a "1x10" board is 19 × 235 mm, a "3/4 in" plywood about 18 mm). Follow with export_template for curved or drilled parts, and set_build_steps.',
  args: z.object({
    names: z.array(featureRef).min(1).optional().describe('Bodies (default every made body)'),
    stock: z.array(z.object({ name: z.string().max(60), length: z.number().positive(), width: z.number().positive(), thickness: z.number().positive() })).min(1).max(20).optional().describe('Boards or sheets you can buy, mm; matched by thickness'),
    kerf: z.number().min(0).max(10).optional().describe('Width of the saw cut, mm (default 3)'),
    rotate: z.boolean().optional().describe('Pieces may turn across the grain (sheets without a grain: MDF, acrylic); default false'),
  }),
  examples: [{}, { stock: [{ name: 'pine 1x10, 8 ft', length: 2438, width: 235, thickness: 19 }] }],
  async run(ctx, a) {
    requireHealthyHistory(ctx)
    const names = a.names ?? madeBodies(ctx.doc)
    if (!names.length) throw new Error('no made bodies to cut; give names')
    await buildWith(ctx, names)
    const rows: (CutPart & { bodies: string[]; note?: string })[] = []
    const skipped: { name: string; reason: string }[] = []
    for (const n of names) {
      let f: FlatPart
      try {
        f = await broadSide(ctx, n)
      } catch (e) {
        skipped.push({ name: n, reason: (e as Error).message })
        continue
      }
      const r = minRect(f.loops.flat())
      const [length, width, thickness] = [r.length, r.width, f.thickness].map(r1)
      const holes = circlesOf(f.loops).length
      const straight = f.loops.length - holes === 1 && Math.abs(f.loops.reduce((s, l) => Math.max(s, areaOf(l)), 0) - r.length * r.width) < r.length * r.width * 0.002
      const note = !f.plain ? 'not one flat outline (pockets, bevels or more parts): the thickness is an average, check it' : [holes ? `${holes} hole${holes > 1 ? 's' : ''}` : '', straight ? '' : 'shaped outline'].filter(Boolean).join(', ') + (holes || !straight ? ': export_template gives a full-size paper template' : '')
      const same = rows.find((x) => Math.abs(x.length - length) < 0.15 && Math.abs(x.width - width) < 0.15 && Math.abs(x.thickness - thickness) < 0.15 && (x.note ?? '') === note)
      if (same) {
        same.count++
        same.bodies.push(n)
      } else rows.push({ name: n, length, width, thickness, count: 1, bodies: [n], ...(note ? { note } : {}) })
    }
    rows.sort((x, y) => y.thickness - x.thickness || y.length - x.length)
    return {
      parts: rows,
      ...(a.stock ? cutPlan(rows, a.stock, { kerf: a.kerf, rotate: a.rotate }) : { hint: 'give stock (length × width × thickness of the boards sold) for what to buy and how to cut it' }),
      ...(skipped.length ? { skipped } : {}),
    }
  },
})

const areaOf = (l: Line) => Math.abs(l.reduce((s, p, i) => { const q = l[(i + 1) % l.length]; return s + p[0] * q[1] - q[0] * p[1] }, 0) / 2)

define({
  name: 'export_template',
  group: 'query',
  kind: 'query',
  description:
    'Full-size (1:1) paper template as a PDF to print at home, tape together, trace and cut from wood, card, foam or sheet metal: the outline of a body\'s broadest flat side (or the face picked by face), of a sketch, or the unfolded flat pattern of a sheet metal body with dashed fold lines (flat: true). Large outlines run over several pages with a 10 mm overlap and page names (A1, B1...); round holes get a centre cross and their diameter for drilling; every page has a 50 mm line to check the printer did not scale. Returns the pages, size and holes to check.',
  args: z
    .object({
      body: featureRef.optional(),
      face: selector.optional().describe('With body: which flat side (default the broadest)'),
      flat: z.boolean().optional().describe('With body: unfold a sheet_metal body'),
      sketch: z.string().optional(),
      paper: z.enum(Object.keys(TEMPLATE_PAPER) as [keyof typeof TEMPLATE_PAPER, ...(keyof typeof TEMPLATE_PAPER)[]]).optional().describe('Default A4'),
      filename: z.string().optional(),
    })
    .refine((x) => !!x.body !== !!x.sketch, { message: 'give either body or sketch' }),
  examples: [{ body: 'side_panel' }, { body: 'bracket', flat: true, paper: 'Letter' }],
  async run(ctx, a) {
    requireHealthyHistory(ctx)
    if (a.body) await buildWith(ctx, [a.body])
    let cut: Line[]
    let fold: Line[] = []
    const notes: string[] = []
    if (a.sketch) cut = (await ctx.kernel.profile({ sketch: a.sketch })).loops
    else if (a.flat) {
      const r = await ctx.kernel.flat(a.body!)
      cut = r.loops.map((l) => [...l, l[0]])
      fold = r.bends.map((b) => b.line)
    } else {
      const f = await broadSide(ctx, a.body!, a.face)
      cut = f.loops
      if (!f.plain) notes.push('the part is not the same outline all through (pockets, bevels, bosses): the template shows only this side')
    }
    if (!cut.length) throw new Error('the outline has no closed loops')
    const title = a.body ?? a.sketch!
    const lay = layoutTemplate({ title, cut, fold }, a.paper ?? 'A4')
    const { min, max } = boxOfLines(cut)
    const out: Record<string, unknown> = {
      ok: true,
      scale: '1:1',
      paper: `${lay.paper} ${lay.page[0] > lay.page[1] ? 'landscape' : 'portrait'}`,
      pages: lay.cols * lay.rows,
      grid: `${lay.cols} × ${lay.rows}`,
      size: [r1(max[0] - min[0]), r1(max[1] - min[1])],
      holes: circlesOf(cut).map((c) => ({ d: c.d, at: [r1(c.at[0] - min[0]), r1(c.at[1] - min[1])] })),
      ...(fold.length ? { folds: fold.length } : {}),
      ...(notes.length ? { notes } : {}),
    }
    if (ctx.download) {
      const file = a.filename ?? `${title}-template.pdf`
      const blob = new Blob([templatePDF({ title, cut, fold }, lay) as BlobPart], { type: 'application/pdf' })
      await ctx.download(file, blob)
      Object.assign(out, { file, bytes: blob.size, print: 'print at 100 % and check the 50 mm line on the first page before cutting' })
    }
    return out
  },
})

// ── Assembly steps ──────────────────────────────────────────────────────

const hit = (pat: string, n: string) => (pat.endsWith('*') ? n.startsWith(pat.slice(0, -1)) : pat === n)

const step = z.object({
  title: z.string().min(1).max(80).describe('What to do, as a short instruction: "Screw the board to the base"'),
  text: z.string().max(1200).optional().describe('How: order, direction, tightness, glue, what to check'),
  adds: z.array(z.string().min(1)).max(100).optional().describe('Bodies put in place in this step ("lid", "part_*"); screws are the fasteners body'),
  hardware: z.array(z.string().max(80)).max(20).optional().describe('Things used that are not bodies: "wood glue", "4x wood screw 4 x 40"'),
  view: z.enum(['iso', 'iso_back', 'top', 'bottom', 'front', 'back', 'left', 'right']).optional().describe('Where the picture looks from (default iso); pick the side the work is seen from'),
})

define({
  name: 'set_build_steps',
  group: 'project',
  kind: 'mutate',
  description:
    'The assembly steps of the design, for the person who builds it: each step says what to do and which bodies it adds; the picture of a step shows what is there so far with the new parts in color. One action per step, in an order hands and tools can reach (inserts and glue first, boards before lids, every screw reachable). Put every body in exactly one step. tools lists what is needed. Replaces all steps; steps: [] removes them. Then get_build for bodies left out and pictures: true to look at every step.',
  args: z.object({ steps: z.array(step).max(60), tools: z.array(z.string().max(80)).max(30).optional().describe('Tools needed: "saw", "2 mm hex key", "soldering iron for the inserts"') }),
  examples: [{ steps: [{ title: 'Press the inserts into the base', adds: ['base'], hardware: ['4x M3 heat-set insert'] }, { title: 'Screw the board down', adds: ['board', 'part_*', 'board_screws'], view: 'top' }, { title: 'Close the lid', text: 'The arrow points to the USB side.', adds: ['lid'] }], tools: ['soldering iron', '2 mm hex key'] }],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const known = [...bodies(next).map((f) => f.name), ...(next.pcb ? ['board', ...next.pcb.components.map((c) => `part_${c.ref}`)] : [])]
    a.steps.forEach((s, i) => {
      for (const n of s.adds ?? []) if (!known.some((k) => hit(n, k))) throw new Error(`step ${i + 1} (${s.title}): no body "${n}"; bodies are ${known.slice(0, 40).join(', ')}`)
    })
    const b = { ...(next.build ?? {}), steps: a.steps.map((s) => compact({ ...s }) as BuildStep), tools: a.steps.length ? (a.tools ?? next.build?.tools) : undefined }
    store(next, b)
    return { doc: next, summary: a.steps.length ? `${a.steps.length} build steps: ${a.steps.map((s) => s.title).join('; ')}` : 'removed the build steps' }
  },
})

export interface ResolvedStep {
  title: string
  text?: string
  view?: BuildStep['view']
  hardware: string[]
  /** Bodies this step puts in place, and everything there after it. */
  adds: string[]
  present: string[]
}

/** The steps against the bodies as built: who comes when, and what does not add up. */
export function resolveSteps(doc: Doc, names: string[]): { steps: ResolvedStep[]; problems: string[] } {
  const problems: string[] = []
  const seen = new Map<string, number>()
  const steps = (doc.build?.steps ?? []).map((s, i) => {
    const adds: string[] = []
    for (const pat of s.adds ?? []) {
      const found = names.filter((n) => hit(pat, n))
      if (!found.length) problems.push(`step ${i + 1} (${s.title}) adds "${pat}", which is not a visible body any more`)
      for (const n of found) {
        const before = seen.get(n)
        // A pattern takes what no earlier step named.
        if (before === undefined) {
          seen.set(n, i)
          adds.push(n)
        } else if (before !== i && !pat.endsWith('*')) problems.push(`${n} is added in step ${before + 1} and again in step ${i + 1}`)
      }
    }
    return { title: s.title, text: s.text, view: s.view, hardware: s.hardware ?? [], adds, present: [...seen.keys()] }
  })
  if (steps.length) {
    const left = names.filter((n) => !seen.has(n) && !(n.startsWith('part_') && seen.has('board')))
    if (left.length) problems.push(`no step adds ${left.join(', ')}`)
    // Parts on the board come with it.
    const board = seen.get('board')
    if (board !== undefined) {
      const parts = names.filter((n) => n.startsWith('part_') && !seen.has(n))
      steps.forEach((s, i) => {
        if (i === board) s.adds.push(...parts)
        if (i >= board) s.present.push(...parts)
      })
    }
  }
  return { steps, problems }
}

/** The picture of a step: what is there so far, the new parts in color. */
function stepShot(doc: Doc, s: ResolvedStep, i: number, names: string[], size: number): RenderOptions {
  return {
    views: [s.view ?? 'iso'],
    size,
    hide: [...names.filter((n) => !s.present.includes(n)), ...(doc.sketches ?? []).map((x) => x.name)],
    // Board parts keep their real look: highlighting draws them as blocks.
    highlight: s.adds.filter((n) => !n.startsWith('part_')),
    title: `${i + 1}. ${s.title}`.slice(0, 48),
  }
}

async function shopping(ctx: Ctx) {
  const fasteners = ctx.doc.features.some((f) => f.type === 'fasteners') ? (await ctx.kernel.holes('')).fasteners : {}
  const b = bom(ctx.doc, fasteners) as { standard_parts: { designation: string; count: number }[]; made_parts: string[] }
  const extra = new Map<string, number>()
  for (const s of ctx.doc.build?.steps ?? []) for (const h of s.hardware ?? []) extra.set(h, (extra.get(h) ?? 0) + 1)
  return { buy: b.standard_parts.map((p) => ({ item: p.designation, count: p.count })), hardware: [...extra.keys()], make: b.made_parts }
}

define({
  name: 'get_build',
  group: 'query',
  kind: 'query',
  description:
    'How the design gets built: what to buy (standard parts and fasteners, counted), extra hardware from the steps, what to make, tools, the printer, and the assembly steps with the bodies each adds. problems lists bodies no step adds, steps that name bodies that are gone (the design changed after the steps were written: update them with set_build_steps) and bodies added twice. pictures: true returns one tile per step to check the order: the new parts in orange on what is already there.',
  args: z.object({ pictures: z.boolean().optional() }),
  async run(ctx, a) {
    const build = await ctx.kernel.build()
    const { steps, problems } = resolveSteps(ctx.doc, build.bodies)
    const list = await shopping(ctx)
    const out: Record<string, unknown> = {
      ok: !problems.length,
      ...list,
      tools: ctx.doc.build?.tools ?? [],
      printer: ctx.doc.build?.bed ? `custom ${ctx.doc.build.bed.join(' × ')} mm` : ctx.doc.build?.printer,
      steps: steps.map((s, i) => compact({ step: i + 1, title: s.title, text: s.text, adds: s.adds, hardware: s.hardware.length ? s.hardware : undefined, view: s.view })),
      problems,
      ...(steps.length ? {} : { hint: 'no assembly steps yet: write them with set_build_steps' }),
    }
    if (a.pictures && steps.length) {
      if (!ctx.renderSheet) throw new Error('pictures are only available in the browser with the 3D view open')
      const shown = steps.slice(0, 24)
      out.images = [await ctx.renderSheet(shown.map((s, i) => stepShot(ctx.doc, s, i, build.bodies, 360)), Math.min(4, shown.length))]
      if (steps.length > shown.length) out.note = `pictures of the first ${shown.length} steps`
    }
    return out
  },
})

define({
  name: 'export_build_guide',
  group: 'query',
  kind: 'query',
  description:
    'Download the build guide as one HTML page to print or open on a phone at the workbench: what to buy, what to make (with cut sizes when cut: true), tools, and every assembly step with its picture. Needs set_build_steps; refuses while get_build reports problems, so the guide matches the design.',
  args: z.object({
    title: z.string().max(80).optional(),
    cut: z.boolean().optional().describe('List the made parts with their cut sizes (cut_list), for wood and sheet parts'),
    filename: z.string().optional(),
  }),
  async run(ctx, a) {
    requireHealthyHistory(ctx)
    if (!ctx.download || !ctx.render) throw new Error('export_build_guide is only available in the browser with the 3D view open')
    const build = await ctx.kernel.build()
    const { steps, problems } = resolveSteps(ctx.doc, build.bodies)
    if (!steps.length) throw new Error('no assembly steps yet: write them with set_build_steps first')
    if (problems.length) throw new Error(`the steps do not match the design: ${problems.join('; ')}. Update them with set_build_steps`)
    const list = await shopping(ctx)
    const pages: GuideStep[] = []
    for (const [i, s] of steps.entries()) {
      const { images } = await ctx.render({ ...stepShot(ctx.doc, s, i, build.bodies, 640), title: ' ' })
      pages.push({ title: s.title, text: s.text, adds: s.adds.filter((n) => !n.startsWith('part_')), hardware: s.hardware, image: `data:${images[0].mime};base64,${images[0].data}` })
    }
    let make = list.make
    if (a.cut && make.length) {
      const cuts = command('cut_list')!
      const r = (await cuts.run!(ctx, {} as never)) as { parts: { bodies: string[]; count: number; length: number; width: number; thickness: number }[]; skipped?: { name: string }[] }
      make = [...r.parts.map((p) => `${p.count} × ${p.length} × ${p.width} × ${p.thickness} mm: ${p.bodies.join(', ')}`), ...(r.skipped ?? []).map((s) => s.name)]
    }
    const title = a.title ?? (ctx.doc.meta.description?.split(/[.\n]/)[0]?.slice(0, 80) || 'Build guide')
    const html = guideHtml({ title, buy: [...list.buy.map((b) => `${b.count} × ${b.item}`), ...list.hardware], make, tools: ctx.doc.build?.tools ?? [], steps: pages, notes: ['Sizes in mm. Made with Ket. Have a qualified person check anything that carries people or heavy loads.'] })
    const file = a.filename ?? 'build-guide.html'
    const blob = new Blob([html], { type: 'text/html' })
    await ctx.download(file, blob)
    return { ok: true, file, bytes: blob.size, steps: steps.length }
  },
})
