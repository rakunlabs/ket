// Brick commands: LEGO-compatible parts from the official LDraw library.
// add_brick fetches a part with all its files once (prepare), stores them in
// the document, and places it free or attached to another brick's
// connector. The queries read what the model is made of: the parts list,
// how bricks connect, what turns and what floats.

import { z } from 'zod'

import { BRICK_CATALOG, BRICK_CATEGORIES, searchCatalog } from './brick-catalog'
import { brickColor, codeColor } from './brick-colors'
import { assemblies, bundleOf, connectorNames, connects, findJoints, ldrModel, readMechanism, type Placed } from './bricks'
import { type Doc, type Feature, findFeature, inputsOf, normalizeDoc } from './doc'
import { LDRAW_ATTRIBUTION, cleanRef, connectorSummary, ldrawPart } from './ldraw'
import type { Connector, LDrawPart } from './ldraw'
import { pruneLDrawFiles } from './ldraw-files'
import { define } from './registry'
import { common, expr, featureRef, placement, vec3 } from './schema'
import { compact, upsert } from './commands'

function clone(doc: Doc): Doc {
  return normalizeDoc(JSON.parse(JSON.stringify(doc)) as Doc)
}

const partNumber = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,24}(\.dat)?$/i, 'an LDraw part number such as "3001" or "32524"')
  .describe('LDraw part number (the number molded on the part; find_bricks lists common ones), e.g. "3001" Brick 2 x 4, "32524" Technic Beam 7')

const colorArg = z.union([z.number().int().min(0), z.string()]).describe('Color: an LDraw code or name, e.g. 4 or "Red", "Light Bluish Grey", "Black" (default Light Bluish Grey 71)')

const attachSchema = z
  .object({
    to: featureRef.describe('The brick (or brick_interface) to attach to'),
    at: z.string().describe('Its connector, e.g. "stud 3", "pin_hole 0", "axle_hole 0" (brick_connectors lists them with positions)'),
    with: z.string().optional().describe('This brick\'s connector to put there (default: the first that fits: an antistud on a stud, a pin or axle into a hole, a hole onto a pin or axle)'),
    side: z.enum(['+', '-']).optional().describe('Holes: enter from the face the hole\'s dir points to (+, default) or the other (-). Axles: with side, flush at that end of the hole'),
    offset: expr.optional().describe('Slide along the connection axis, mm (an axle further through, a wheel out along its axle)'),
    angle: expr.optional().describe('Turn about the connection axis, degrees (a beam swung on its pin, a brick turned on a single stud, 90 to cross a plate)'),
    flip: z.boolean().optional().describe('Axles and holes: turn the part end for end on the axis (a wheel with its hub out instead of in)'),
  })
  .describe('Attach one of this brick\'s connectors to a connector of another brick: the place follows that brick')

const fileKey = (p: string) => cleanRef(p)

define({
  name: 'find_bricks',
  group: 'bricks',
  kind: 'query',
  description:
    'List LEGO-compatible parts to build with (LDraw part numbers): bricks, plates, tiles, Technic bricks, beams, pins, axles, connectors, wheels, gears, treads, steering. Search by words ("beam 7", "wheel", "axle pin", "plate 2 x 4") or a category. Any official LDraw part number works in add_brick, also ones not listed here; with part, it fetches that part and reports its size and connectors.',
  args: z.object({
    query: z.string().optional().describe('Words that must all appear, e.g. "beam", "2 x 4", "gear 24"'),
    category: z.enum(BRICK_CATEGORIES as [string, ...string[]]).optional(),
    part: partNumber.optional().describe('Look up one part by number: its title, size and connectors (fetched from the LDraw library)'),
  }),
  examples: [{ query: 'beam' }, { category: 'wheel' }, { part: '32524' }],
  async run(ctx, a) {
    if (a.part) {
      const p = await fetchPart(ctx, a.part)
      return describePart(p)
    }
    const list = a.query ? searchCatalog(a.query, a.category) : BRICK_CATALOG.filter((p) => !a.category || p.category === a.category)
    return {
      parts: list.slice(0, 80),
      ...(list.length > 80 ? { more: list.length - 80 } : {}),
      categories: BRICK_CATEGORIES,
      note: 'Sizes: a stud pitch is 8 mm, a brick 9.6 mm tall, a plate 3.2 mm; Technic holes are 8 mm apart. Use find_bricks part: "<number>" to see a part\'s connectors before attaching.',
    }
  },
})

/** A part, from the design's files when it is there, else from the server (not stored). */
async function fetchPart(ctx: { doc: Doc; services?: { getLDraw?: (p: string) => Promise<{ part: string; main: string; files: Record<string, string> }> } }, raw: string): Promise<LDrawPart> {
  const part = raw.toLowerCase().replace(/\.dat$/, '')
  if (ctx.doc.ldraw?.files[`parts/${part}.dat`] !== undefined) return ldrawPart(bundleOf(ctx.doc, part))
  if (!ctx.services?.getLDraw) throw new Error('fetching LDraw parts needs the Ket server (open the project in Ket)')
  const b = await ctx.services.getLDraw(part)
  return ldrawPart({ part: b.part, main: b.main, files: b.files })
}

function describePart(p: LDrawPart) {
  const [lo, hi] = p.bbox
  const names = connectorNames(p.connectors)
  return {
    part: p.part,
    title: p.title,
    size_mm: [0, 1, 2].map((i) => Math.round((hi[i] - lo[i]) * 100) / 100),
    bbox: p.bbox,
    connectors: p.connectors.map((c, i) => ({ name: names[i], ...c })),
    summary: connectorSummary(p.connectors),
    note: 'Part coordinates, mm, Z up; the origin is the LDraw part origin (for bricks and plates: the middle of the top face, under the studs). Connectors: studs and pins at their base pointing out, holes and axles at their middle along their axis.',
  }
}

define({
  name: 'add_brick',
  group: 'bricks',
  kind: 'mutate',
  description:
    'Add a LEGO-compatible part (official LDraw library) as a body: a brick, plate, Technic beam, pin, axle, wheel, gear... Place it free (translate, rotate; the part origin is the middle of its top face for bricks and plates), or attach it: one of its connectors onto a connector of an earlier brick (a brick onto studs, a pin into a beam hole, an axle through holes, a wheel onto an axle). Attached bricks follow their parent when it moves. Connections are read from where the connectors end up (get_bricks), so a brick placed by translate onto studs is connected too. Studs: anti-studs under a brick go onto studs; attach a brick\'s "antistud 0" to "stud k" and the brick covers studs from k on. The part files are fetched once and kept in the project.',
  args: z
    .object({
      ...common,
      part: partNumber,
      color: colorArg.optional(),
      attach: attachSchema.optional(),
      ...placement,
      replace: z.boolean().optional().describe('Replace the brick with this name (keeps its place in the list)'),
      files: z.record(z.string(), z.string()).optional().describe('(filled in automatically)'),
    })
    .superRefine((a, c) => {
      if (a.attach && (a.translate || a.rotate)) c.addIssue({ code: 'custom', message: 'give attach, or translate/rotate, not both: an attached brick is placed by its connector (use attach.offset and attach.angle to adjust it)' })
    }),
  internal: ['files'],
  examples: [
    { name: 'base', part: '3020', color: 'Dark Bluish Grey' },
    { name: 'wall_1', part: '3001', color: 'Red', attach: { to: 'base', at: 'stud 0' } },
    { name: 'frame_l', part: '32524', translate: [0, -12, 4], rotate: [90, 0, 0] },
    { name: 'pin_1', part: '2780', attach: { to: 'frame_l', at: 'pin_hole 0' } },
    { name: 'front_axle', part: '3706', attach: { to: 'frame_l', at: 'pin_hole 0', side: '+', offset: -12 } },
    { name: 'wheel_fl', part: '56145c01', color: 'Black', attach: { to: 'front_axle', at: 'axle 0', offset: 20 } },
  ],
  async prepare(ctx, a) {
    if (a.files) return a
    const part = a.part.toLowerCase().replace(/\.dat$/, '')
    const have = ctx.doc.ldraw?.files ?? {}
    if (have[`parts/${part}.dat`] !== undefined) return { ...a, part, files: {} }
    if (!ctx.services?.getLDraw) throw new Error('adding bricks needs the Ket server (the LDraw library is fetched through it); open the project in Ket')
    const b = await ctx.services.getLDraw(part)
    // Only the files the design does not have yet go into the op.
    const files: Record<string, string> = {}
    for (const [k, v] of Object.entries(b.files)) if (have[fileKey(k)] === undefined) files[fileKey(k)] = v
    // Check the part reads before it is stored.
    ldrawPart({ part, main: b.main, files: { ...have, ...files } })
    return { ...a, part, files }
  },
  apply(doc, a) {
    const next = clone(doc)
    const part = a.part.toLowerCase().replace(/\.dat$/, '')
    if (a.files && Object.keys(a.files).length) next.ldraw = { files: { ...(next.ldraw?.files ?? {}), ...a.files } }
    if (next.ldraw?.files[`parts/${part}.dat`] === undefined) throw new Error(`add_brick needs the part files of ${part}; call it through Ket so the part is fetched`)
    const color = brickColor(a.color)
    if (a.attach) {
      const to = findFeature(next, a.attach.to)
      if (!to || (to.type !== 'brick' && to.type !== 'brick_interface')) throw new Error(`attach.to "${a.attach.to}" is not a brick or brick_interface; bricks are: ${next.features.filter((f) => f.type === 'brick' || f.type === 'brick_interface').map((f) => f.name).join(', ') || '(none yet)'}`)
    }
    const f = compact({
      name: a.name,
      type: 'brick',
      part,
      ldraw_color: color.code,
      attach: a.attach ? (compact({ ...a.attach }) as Extract<Feature, { type: 'brick' }>['attach']) : undefined,
      translate: a.translate,
      rotate: a.rotate,
      note: a.note,
      opacity: a.opacity,
      hidden: a.hidden,
    }) as unknown as Feature
    const out = upsert(next, f, a.replace)
    pruneLDrawFiles(out.doc)
    const title = ldrawTitle(out.doc, part)
    return { doc: out.doc, summary: `${out.summary} (${part} ${title}, ${color.name.replace(/_/g, ' ')})${a.attach ? ` on ${a.attach.to} ${a.attach.at}` : ''}` }
  },
})

function ldrawTitle(doc: Doc, part: string): string {
  const t = doc.ldraw?.files[`parts/${part}.dat`]
  return (t?.split('\n', 1)[0] ?? '').replace(/^0\s*/, '').replace(/\s+/g, ' ').trim()
}

define({
  name: 'update_brick',
  group: 'bricks',
  kind: 'mutate',
  description: 'Change a brick: its color, where it is attached (attach, or null to free it), its turn or slide on the connection (attach.angle, attach.offset), or its free place (translate, rotate). Bricks attached to it follow. To change the part number, use add_brick with replace: true.',
  args: z.object({
    name: featureRef,
    color: colorArg.optional(),
    attach: attachSchema.partial().nullable().optional().describe('Fields to change in attach (merged), or null to place it free'),
    translate: vec3.nullable().optional(),
    rotate: vec3.nullable().optional(),
  }),
  examples: [
    { name: 'arm', attach: { angle: 45 } },
    { name: 'wall_1', color: 'Blue' },
  ],
  apply(doc, a) {
    const next = clone(doc)
    const i = next.features.findIndex((f) => f.name === a.name)
    const f = next.features[i]
    if (!f || f.type !== 'brick') throw new Error(`no brick "${a.name}"; bricks are: ${next.features.filter((x) => x.type === 'brick').map((x) => x.name).join(', ') || '(none)'}`)
    const g = { ...f } as Extract<Feature, { type: 'brick' }>
    if (a.color !== undefined) g.ldraw_color = brickColor(a.color).code
    if (a.attach === null) delete g.attach
    else if (a.attach) {
      const merged = compact({ ...(g.attach ?? {}), ...a.attach }) as NonNullable<typeof g.attach>
      if (!merged.to || !merged.at) throw new Error('attach needs to and at (the brick and its connector)')
      g.attach = merged
      delete g.translate
      delete g.rotate
    }
    for (const k of ['translate', 'rotate'] as const) {
      if (a[k] === null) delete g[k]
      else if (a[k] !== undefined) {
        if (g.attach) throw new Error(`${a.name} is attached to ${g.attach.to}; set attach: null to place it free with ${k}, or change attach.offset / attach.angle`)
        g[k] = a[k]!
      }
    }
    next.features[i] = g
    return { doc: next, summary: `updated brick ${a.name}` }
  },
})

define({
  name: 'brick_interface',
  group: 'bricks',
  kind: 'mutate',
  description:
    'Make a printed (or any modelled) part LEGO-compatible: studs on a face, anti-stud pockets that press onto studs, Technic pin holes or axle holes. With target, the part gets them (studs fused on, holes cut); without, they are a body of their own (a tool). Positions are the stud bases or hole openings on the surface; axis the way out of the surface. Bricks attach to them like to any brick ("stud 0", "pin_hole 2"). Sizes: stud 4.8 mm × 1.7 mm on an 8 mm grid; pin hole 4.8 mm; axle cross 4.8 × 1.8 mm; clearance (default 0.2 mm on holes) opens them for printing: print a test piece, FDM fits vary.',
  args: z.object({
    ...common,
    kind: z.enum(['studs', 'antistuds', 'pin_holes', 'axle_holes']),
    at: z.array(vec3).min(1).max(400).describe('Stud bases or hole openings on the surface, mm'),
    axis: z.enum(['X', 'Y', 'Z', '-X', '-Y', '-Z']).optional().describe('Out of the surface (default Z)'),
    depth: expr.optional().describe('Holes: depth into the part, mm (default 8)'),
    clearance: expr.optional().describe('Extra diameter for printed fits, mm (default 0.2 for holes and pockets, 0 for studs)'),
    target: featureRef.optional().describe('The part to put them on (consumed, like a boolean)'),
    replace: z.boolean().optional(),
  }),
  examples: [
    { name: 'case_top_studs', kind: 'studs', at: [[-4, -4, 20], [4, -4, 20], [-4, 4, 20], [4, 4, 20]], target: 'case_top' },
    { name: 'mount_holes', kind: 'pin_holes', axis: 'Y', at: [[-8, 15, 10], [8, 15, 10]], target: 'bracket' },
  ],
  apply(doc, a) {
    const { replace: r, ...rest } = a
    return upsert(doc, compact({ ...rest, type: 'brick_interface' }) as unknown as Feature, r)
  },
})

define({
  name: 'brick_connectors',
  group: 'bricks',
  kind: 'query',
  description:
    'List the connectors of placed bricks (and brick_interface parts) in world coordinates, with the names attach uses ("stud 3", "pin_hole 0", "axle 0"), and whether each is taken by another brick. Use it to pick where the next part goes: a free stud, a hole at the right place, the axle end.',
  args: z.object({
    names: z.array(featureRef).min(1).optional().describe('Bricks to list (default all, which can be long)'),
    free_only: z.boolean().optional().describe('Only connectors nothing is attached to'),
    kind: z.enum(['stud', 'antistud', 'pin_hole', 'axle_hole', 'pin', 'axle']).optional(),
  }),
  examples: [{ names: ['frame_l'], kind: 'pin_hole' }],
  async run(ctx, a) {
    const report = await ctx.kernel.bricks()
    const placed = report.filter((b) => !b.error && b.connectors)
    // A connector is taken when a connector of another brick joins it.
    const taken = (name: string, c: Connector) => placed.some((o) => o.name !== name && o.connectors!.some((x) => connects(c, x)))
    const want = a.names ? new Set(a.names) : undefined
    const out = report
      .filter((b) => !want || want.has(b.name))
      .map((b) => {
        if (b.error) return { name: b.name, error: b.error }
        const names = connectorNames(b.connectors!)
        const conns = b.connectors!.map((c, i) => ({ name: names[i], kind: c.kind, at: c.at, dir: c.dir, length: c.length, ...(taken(b.name, c) ? { taken: true } : {}) })).filter((c) => (!a.free_only || !c.taken) && (!a.kind || c.kind === a.kind))
        return { name: b.name, part: b.part, title: b.title, connectors: conns }
      })
    if (a.names) for (const n of a.names) if (!report.some((b) => b.name === n)) throw new Error(`"${n}" is not a brick or brick_interface`)
    return { bricks: out, note: 'World mm. Studs: at = base, dir = up out of the stud. Holes and axles: at = middle, dir = along the axis (either way), length = the whole hole or axle.' }
  },
})

define({
  name: 'get_bricks',
  group: 'bricks',
  kind: 'query',
  description:
    'Read the brick build: the parts list (part number, name, color, count: what to buy or take from the box), how bricks connect (studs, pins, axles), what holds together, what turns (wheels on an axle in round holes, a beam on a single pin) and about which axis, and what is not attached to anything. Connections are found from where the connectors are, so it also checks bricks placed by hand. Run it after building, and fix floating parts and unintended hinges.',
  args: z.object({ joints: z.boolean().optional().describe('Also list every joint (long for big models)') }),
  async run(ctx, a) {
    const report = await ctx.kernel.bricks()
    const errors = report.filter((b) => b.error).map((b) => ({ name: b.name, error: b.error }))
    const bricks = report.filter((b) => !b.error && b.part)
    const list = report.filter((b) => !b.error).map((b) => ({ name: b.name, pose: b.pose, connectors: b.connectors })) as unknown as Placed[]
    const joints = findJoints(list)
    const parts = new Map<string, LDrawPart | undefined>()
    for (const b of bricks) parts.set(b.name, ldrawPart(bundleOf(ctx.doc, b.part!)))
    // Printed parts take part as the body their brick_interface ends up in (a later cut or union consumes it).
    const consumer = new Map<string, string>()
    for (const f of ctx.doc.features) for (const i of inputsOf(f)) consumer.set(i, f.name)
    const bodyOf = (n: string) => {
      for (let guard = 0; consumer.has(n) && guard < 1000; guard++) n = consumer.get(n)!
      return n
    }
    const printedOf = new Map<string, string>()
    for (const b of report) if (!b.error && !b.part) printedOf.set(b.name, bodyOf(b.name))
    const printed = [...new Set(printedOf.values())]
    // Printed parts first: when both sides of a single-line joint are free, the later one turns, so the printed frame stays.
    const names = [...printed, ...bricks.map((b) => b.name)]
    const brickJoints = joints
      .filter((j) => (parts.has(j.a) || printedOf.has(j.a)) && (parts.has(j.b) || printedOf.has(j.b)))
      .map((j) => ({ ...j, a: printedOf.get(j.a) ?? j.a, b: printedOf.get(j.b) ?? j.b }))
      .filter((j) => j.a !== j.b)
    const mech = readMechanism(names, brickJoints, parts)
    const groups = assemblies(names, brickJoints)
    // Parts list by part and color.
    const bom = new Map<string, { part: string; title: string; color: string; ldraw_color: number; count: number; bodies: string[] }>()
    for (const f of ctx.doc.features) {
      if (f.type !== 'brick' || !names.includes(f.name)) continue
      const key = `${f.part}|${f.ldraw_color}`
      const c = codeColor(f.ldraw_color)
      const row = bom.get(key) ?? { part: f.part, title: parts.get(f.name)?.title.replace(/\s+/g, ' ') ?? f.part, color: c?.name.replace(/_/g, ' ') ?? String(f.ldraw_color), ldraw_color: f.ldraw_color, count: 0, bodies: [] }
      row.count++
      row.bodies.push(f.name)
      bom.set(key, row)
    }
    const counts = { stud: 0, pin: 0, axle_locked: 0, axle_free: 0 }
    for (const j of brickJoints) counts[j.kind]++
    // The main build is the largest group; a group held by a printed part is placed by it (a wheel on a printed motor coupler).
    // Only other groups of bricks alone float.
    const anchored = groups.filter((g) => g.some((n) => printed.includes(n)))
    const main = groups.find((g) => !anchored.includes(g) && g.some((n) => parts.has(n)))
    const floating = groups.filter((g) => g !== main && !anchored.includes(g) && g.some((n) => parts.has(n)))
    const warnings: string[] = []
    if (floating.length) warnings.push(`${floating.length} group(s) are not attached to the main build: ${floating.map((g) => g.join(', ')).join(' | ')}`)
    for (const b of bricks) {
      const p = parts.get(b.name)!
      if (/^Technic (Pin|Axle Pin)/i.test(p.title) && !brickJoints.some((j) => (j.a === b.name || j.b === b.name) && j.kind === 'pin')) warnings.push(`${b.name} (${p.title}) is in no hole`)
    }
    const hinges = mech.hinges.map((h) => ({ turns: h.moving, against: h.frame, axis: h.axis, through_point: h.origin, via: h.through }))
    return {
      parts: [...bom.values()].sort((x, y) => x.part.localeCompare(y.part, undefined, { numeric: true }) || x.color.localeCompare(y.color)),
      total_pieces: bricks.length,
      ...(printed.length ? { printed_parts: anchored.map((g) => ({ bodies: g.filter((n) => printed.includes(n)), bricks: g.filter((n) => parts.has(n)) })) } : {}),
      connections: counts,
      rigid_groups: mech.groups.length,
      turning: hinges,
      ...(warnings.length ? { warnings } : {}),
      ...(errors.length ? { errors } : {}),
      ...(a.joints ? { joints: brickJoints } : {}),
      limitations:
        'Joints come from connector positions (studs on anti-studs, pins and axles in holes); clutch strength, part interference inside holes, and whether the build can be assembled in this order are not checked. Run no_overlap checks between bricks that must not collide, and sweep_motion for moving parts.',
      attribution: LDRAW_ATTRIBUTION,
    }
  },
})

define({
  name: 'export_ldraw',
  group: 'bricks',
  kind: 'query',
  description:
    'Download the bricks as an LDraw model (.ldr: part numbers, colors and positions) to open in LDraw tools such as BrickLink Studio, LDCad or LeoCAD (building instructions, rendering, ordering parts). Only brick features go in; printed parts do not.',
  args: z.object({ filename: z.string().optional(), as_text: z.boolean().optional().describe('Return the text instead of downloading it') }),
  async run(ctx, a) {
    const report = await ctx.kernel.bricks()
    const placed = new Map(report.map((b) => [b.name, (b.error ? new Error(b.error) : { name: b.name, pose: b.pose!, connectors: b.connectors! }) as Placed | Error]))
    const n = ctx.doc.features.filter((f) => f.type === 'brick').length
    if (!n) throw new Error('the design has no bricks; add them with add_brick')
    const title = (ctx.doc.meta.description?.split('\n', 1)[0] || 'Ket model').slice(0, 80)
    const text = ldrModel(ctx.doc, placed, title)
    if (a.as_text) return { ok: true, bricks: n, data: text }
    if (!ctx.download) throw new Error('export_ldraw downloads in the browser; pass as_text: true to get the text')
    const file = a.filename ?? 'model.ldr'
    await ctx.download(file, new Blob([text], { type: 'text/plain' }))
    return { ok: true, file, bricks: n, attribution: LDRAW_ATTRIBUTION }
  },
})
