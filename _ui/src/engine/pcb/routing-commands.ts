// PCB commands: tracks, vias, pours, mounting holes, autoroute and tidy.

import { z } from 'zod'

import { type CopperLayer, type Pcb, type Track, type Via, COPPER_LAYERS, copperLayersOf } from '../doc'
import { define } from '../registry'
import { expr, ident, vec2 } from '../schema'
import { tidyTracks } from './autoroute'
import type { RouteQuality } from './route-metrics'
import { DEFAULT_CLASS } from './board'
import { fillZones, stitchPoints } from './zones'
import { blockerAt, routeLeg } from './leg'
import { type FanoutPlan, planFanout } from './fanout'
import { insideXY } from './geom2d'
import { CREEPAGE_NOTES, boardSurface, creepageNeed, netCopper, slotPoly, suggestSlot, surfacePath } from './creepage'
import { NO_BOARD, clone, netOf, notPrepared, pcbOf, requireNets } from './shared'

const vec2n = z.tuple([z.number(), z.number()])

// ── Copper ─────────────────────────────────────────────────────────────

define({
  name: 'add_track',
  group: 'pcb',
  kind: 'mutate',
  description: 'Draw a track by hand: a polyline on one copper layer for a net. Width defaults to the net class. Usually autoroute does this; use add_track for short fixes.',
  args: z.object({
    net: z.string(),
    layer: z.enum(COPPER_LAYERS).optional(),
    points: z.array(z.tuple([z.number(), z.number()])).min(2),
    width: z.number().positive().optional(),
  }),
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    const net = netOf(pcb, a.net)
    if (a.layer && !copperLayersOf(pcb.layers).includes(a.layer)) throw new Error(`${a.layer} is not on a ${pcb.layers}-layer board; layers are ${copperLayersOf(pcb.layers).join(', ')}`)
    const cls = pcb.classes.find((c) => c.name === net.class) ?? DEFAULT_CLASS
    pcb.tracks.push({ net: a.net, layer: a.layer ?? 'F.Cu', width: a.width ?? cls.track, points: a.points })
    return { doc: next, summary: `track on ${a.net}` }
  },
})

define({
  name: 'add_via',
  group: 'pcb',
  kind: 'mutate',
  description:
    'Add a via for a net at [x, y]; size defaults to the net class (drill/diameter set it, e.g. to restore a via exactly). A through via joins every layer; span: [from, to] makes a blind (from an outer layer) or buried (inner layers only) via on 4- and 6-layer boards. Blind and buried vias cost extra and not every fab makes them: export_manufacturing says so.',
  args: z.object({
    net: z.string(),
    at: z.tuple([z.number(), z.number()]),
    span: z.tuple([z.enum(COPPER_LAYERS), z.enum(COPPER_LAYERS)]).optional(),
    drill: z.number().positive().max(5).optional().describe('Hole mm (default the net class via_drill)'),
    diameter: z.number().positive().max(10).optional().describe('Copper ring mm (default the net class via_diameter)'),
    in_pad: z.boolean().optional().describe('The via is in a pad of its net on purpose (a BGA ball with no room around it): the fab fills and caps it (POFV). Needs set_board rules jlcpcb-multilayer; size it to the pad with drill/diameter'),
  }),
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    const net = netOf(pcb, a.net)
    const named = pcb.classes.find((c) => c.name === net.class) ?? pcb.classes.find((c) => c.name === 'default') ?? DEFAULT_CLASS
    const cls = { ...named, via_drill: a.drill ?? named.via_drill, via_diameter: a.diameter ?? named.via_diameter }
    if (cls.via_drill >= cls.via_diameter) throw new Error(`via drill ${cls.via_drill} mm must be smaller than its diameter ${cls.via_diameter} mm`)
    if (a.in_pad && pcb.rules !== 'jlcpcb-multilayer') throw new Error('in_pad needs filled and capped vias: set_board rules jlcpcb-multilayer first (JLCPCB fills and caps vias on 6+ layer boards); check it with your fab')
    let span: [CopperLayer, CopperLayer] | undefined
    if (a.span) {
      const all = copperLayersOf(pcb.layers)
      const bad = a.span.filter((l) => !all.includes(l))
      if (bad.length) throw new Error(`span: ${bad.join(', ')} is not on a ${pcb.layers}-layer board; layers are ${all.join(', ')}`)
      if (a.span[0] === a.span[1]) throw new Error('span: a via joins two different layers')
      const [i, j] = a.span.map((l) => all.indexOf(l)).sort((x, y) => x - y)
      // A span over every layer is a through via.
      if (!(i === 0 && j === all.length - 1)) span = [all[i], all[j]]
    }
    pcb.vias.push({ net: a.net, at: a.at, drill: cls.via_drill, diameter: cls.via_diameter, ...(span ? { span } : {}), ...(a.in_pad ? { in_pad: true } : {}) })
    return { doc: next, summary: `${span ? (span[0] === 'F.Cu' || span[1] === 'B.Cu' ? 'blind' : 'buried') : ''} via on ${a.net}${span ? ` (${span.join('–')})` : ''}`.trim() }
  },
})

define({
  name: 'commit_route',
  group: 'pcb',
  kind: 'mutate',
  description:
    'Lay a hand-routed connection in one step: the legs planned with route_leg (each on one layer, in order) and the vias where the route changes layer. Consecutive legs on one layer join into one track. Width defaults to the net class; vias take the net class size. The board view commits interactive routing with this; check with run_drc.',
  args: z.object({
    net: z.string(),
    legs: z.array(z.object({ layer: z.enum(COPPER_LAYERS), points: z.array(vec2n).min(2) })).min(1).max(1000),
    vias: z.array(vec2n).max(1000).default([]),
    width: z.number().positive().optional(),
  }),
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    const net = netOf(pcb, a.net)
    const all = copperLayersOf(pcb.layers)
    const bad = [...new Set(a.legs.map((l) => l.layer).filter((l) => !all.includes(l)))]
    if (bad.length) throw new Error(`${bad.join(', ')} is not on a ${pcb.layers}-layer board; layers are ${all.join(', ')}`)
    const cls = pcb.classes.find((c) => c.name === net.class) ?? pcb.classes.find((c) => c.name === 'default') ?? DEFAULT_CLASS
    const tracks = joinLegs(a.legs)
    for (const t of tracks) pcb.tracks.push({ net: a.net, layer: t.layer, width: a.width ?? cls.track, points: t.points })
    for (const at of a.vias) pcb.vias.push({ net: a.net, at, drill: cls.via_drill, diameter: cls.via_diameter })
    return { doc: next, summary: `${tracks.length} track(s)${a.vias.length ? ` and ${a.vias.length} via(s)` : ''} on ${a.net}` }
  },
})

/** Consecutive legs on one layer as one polyline (the shared point once). */
export function joinLegs<L extends string>(legs: { layer: L; points: [number, number][] }[]): { layer: L; points: [number, number][] }[] {
  const out: { layer: L; points: [number, number][] }[] = []
  for (const l of legs) {
    const last = out[out.length - 1]
    if (last && last.layer === l.layer) last.points = [...last.points, ...l.points.slice(1)]
    else out.push({ layer: l.layer, points: [...l.points] })
  }
  return out
}

define({
  name: 'stitch_vias',
  group: 'pcb',
  kind: 'mutate',
  description:
    "Stitch a net's copper pours together with vias: on a grid (pitch, default 5 mm) wherever the net's fill is on two or more layers, plus one via in each small fill island the grid misses (a pour around a decoupling cap, fenced in by tracks), keeping clearance to other nets on every layer, pads, holes and existing vias. Use after add_zone on F.Cu and B.Cu (usually GND), so the two pours become one ground and pads that only one layer reaches join the net. Replaces earlier stitching vias of the net. Check with get_board (routing) and run_drc.",
  args: z.object({
    net: z.string().optional().describe('Default GND'),
    pitch: z.number().min(1).max(30).optional().describe('Grid spacing, mm (default 5)'),
    points: z.array(z.tuple([z.number(), z.number()])).optional().describe('(filled in automatically)'),
  }),
  internal: ['points'],
  async prepare(ctx, a) {
    if (a.points) return a
    const pcb = pcbOf(ctx.doc)
    const net = a.net ?? 'GND'
    netOf(pcb, net)
    // Fill the pours without this net's old stitching vias.
    const st = await ctx.kernel.board()
    if (!st) throw new Error(NO_BOARD)
    const cls = pcb.classes.find((c) => c.name === pcb.nets.find((n) => n.name === net)!.class) ?? DEFAULT_CLASS
    const mine = pcb.vias.filter((v) => v.net === net && v.stitch)
    const rest = { ...pcb, vias: pcb.vias.filter((v) => !mine.includes(v)) }
    const fills = mine.length ? fillZones(rest, st.board) : st.zones
    const points = stitchPoints(rest, st.board, fills, net, { pitch: a.pitch ?? 5, diameter: cls.via_diameter, drill: cls.via_drill, clearance: Math.max(...pcb.classes.map((c) => c.clearance), cls.clearance) })
    if (!points.length) throw new Error(`no room for stitching vias on ${net}: it needs pours on two layers (add_zone on F.Cu and B.Cu) with free copper; try a smaller pitch`)
    return { ...a, points }
  },
  apply(doc, a) {
    if (!a.points) throw notPrepared('stitch_vias')
    const next = clone(doc)
    const pcb = pcbOf(next)
    const net = a.net ?? 'GND'
    const n = netOf(pcb, net)
    const cls = pcb.classes.find((c) => c.name === n.class) ?? DEFAULT_CLASS
    const before = pcb.vias.length
    pcb.vias = pcb.vias.filter((v) => !(v.net === net && v.stitch))
    for (const at of a.points) pcb.vias.push({ net, at, drill: cls.via_drill, diameter: cls.via_diameter, stitch: true })
    return { doc: next, summary: `${a.points.length} stitching vias on ${net}${before - (pcb.vias.length - a.points.length) ? ` (replaced ${before - (pcb.vias.length - a.points.length)})` : ''}` }
  },
})

define({
  name: 'unroute',
  group: 'pcb',
  kind: 'mutate',
  description: 'Remove tracks and vias: of the listed nets, or all of them.',
  args: z.object({ nets: z.array(z.string()).optional() }),
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    const drop = a.nets ? new Set(a.nets) : undefined
    const before = pcb.tracks.length + pcb.vias.length
    pcb.tracks = pcb.tracks.filter((t) => drop && !drop.has(t.net))
    pcb.vias = pcb.vias.filter((v) => drop && !drop.has(v.net))
    return { doc: next, summary: `removed ${before - pcb.tracks.length - pcb.vias.length} tracks/vias` }
  },
})

define({
  name: 'add_zone',
  group: 'pcb',
  kind: 'mutate',
  description:
    'Add a copper pour for a net on a layer, usually GND on B.Cu (and/or F.Cu), or a power rail on an inner layer of a 4- or 6-layer board (a plane, or a polygon of it per rail): autoroute then joins the pins of the net to it with short stubs and vias. Without polygon it covers the whole board. The fill keeps clearance to other nets, ties same-net pads with thermal spokes and drops islands that reach no pad of the net. Add pours after placing parts; autoroute routes the other nets and leaves the pour net to the pour, so add GND vias next to F.Cu GND pads when pouring only on B.Cu.',
  args: z.object({
    net: z.string(),
    layer: z.enum(COPPER_LAYERS),
    polygon: z.array(z.tuple([z.number(), z.number()])).min(3).optional().describe('Board coordinates; default the whole board'),
    clearance: z.number().positive().optional().describe('To other nets; default the net class clearance'),
    edge: z.number().min(0).optional().describe('To the board edge; default 0.3'),
    thermal: z.union([z.literal(false), z.object({ gap: z.number().positive(), spoke: z.number().positive() })]).optional(),
    priority: z.number().int().optional(),
  }),
  examples: [{ net: 'GND', layer: 'B.Cu' }, { net: 'GND', layer: 'F.Cu' }],
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    netOf(pcb, a.net)
    if (!copperLayersOf(pcb.layers).includes(a.layer)) throw new Error(`${a.layer} is not on a ${pcb.layers}-layer board (set_board layers: 4 or 6); layers are ${copperLayersOf(pcb.layers).join(', ')}`)
    pcb.zones = [...(pcb.zones ?? []), Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined)) as never]
    return { doc: next, summary: `pour ${a.net} on ${a.layer}` }
  },
})

const layerEnum = z.enum(COPPER_LAYERS)

define({
  name: 'add_keepout',
  group: 'pcb',
  kind: 'mutate',
  description:
    'Mark an area of the board where tracks, vias, pours and/or parts may not go: the antenna end of an ESP32 module (no copper on any layer under and beside it), under a crystal or a switching inductor (no pours), the area a connector body or a mounting screw head covers (no parts). Give the polygon (board coordinates) or rect: { at, w, h } (center), the layers it applies to (default all; parts follow the side: F.Cu top, B.Cu bottom), and what it forbids. autoroute routes around it, pours leave it empty, auto_place keeps parts out and run_drc reports anything inside. Replaces a keep-out with the same name.',
  args: z
    .object({
      name: ident,
      polygon: z.array(z.tuple([z.number(), z.number()])).min(3).optional(),
      rect: z.object({ at: z.tuple([z.number(), z.number()]), w: z.number().positive(), h: z.number().positive() }).optional(),
      layers: z.array(layerEnum).min(1).optional(),
      forbid: z.array(z.enum(['tracks', 'vias', 'pours', 'parts'])).min(1).default(['tracks', 'vias', 'pours']),
      note: z.string().optional(),
    })
    .refine((x) => !!x.polygon !== !!x.rect, { message: 'give polygon or rect (one of them)' }),
  examples: [{ name: 'antenna', rect: { at: [0, 22], w: 18, h: 6 }, forbid: ['tracks', 'vias', 'pours', 'parts'], note: 'ESP32-C3 antenna' }],
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    const missing = a.layers?.filter((l) => !copperLayersOf(pcb.layers).includes(l)) ?? []
    if (missing.length) throw new Error(`${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not on a ${pcb.layers}-layer board (inner layers need set_board layers: 4 or 6)`)
    const polygon: [number, number][] = a.polygon ?? (() => {
      const [x, y] = a.rect!.at
      const [w, h] = [a.rect!.w / 2, a.rect!.h / 2]
      return [[x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]]
    })()
    const k = { name: a.name, polygon, ...(a.layers ? { layers: a.layers } : {}), forbid: [...new Set(a.forbid)], ...(a.note ? { note: a.note } : {}) }
    const list = (pcb.keepouts ?? []).filter((x) => x.name !== a.name)
    const replaced = list.length !== (pcb.keepouts ?? []).length
    pcb.keepouts = [...list, k]
    return { doc: next, summary: `${replaced ? 'replaced' : 'added'} keep-out ${a.name} (no ${k.forbid.join(', ')}${a.layers ? ` on ${a.layers.join(', ')}` : ''})` }
  },
})

define({
  name: 'add_isolation_slot',
  group: 'pcb',
  kind: 'mutate',
  description:
    'Mill a slot through the board (a board cutout) to lengthen the creepage path between high-voltage and low-voltage copper (mains L/N vs. SELV, across an optocoupler or relay). Give from/to (board mm, the slot centre line), or between: two nets and the slot is placed across the gap between their nearest pads, length long (default 8 mm). Width default 1 mm (JLCPCB mills 1 mm minimum). The router, pours and DRC treat it as board edge (copper_to_edge keeps copper off it); kernel 3D, Gerber Edge_Cuts and KiCad export include it. Check run_drc afterwards. A slot does not replace the clearance the safety standard asks for; a human must check creepage. Replaces a slot with the same name.',
  args: z.object({
    name: ident,
    from: z.tuple([z.number(), z.number()]).optional(),
    to: z.tuple([z.number(), z.number()]).optional(),
    between: z.tuple([z.string(), z.string()]).optional().describe('Two nets: the slot goes across the gap between their nearest pads'),
    long: z.number().positive().optional().describe('Slot length mm when placed by between (default 8)'),
    width: z.number().min(1).max(5).default(1),
  }),
  examples: [{ name: 'iso1', between: ['L', 'GND'] }, { name: 'iso2', from: [0, -5], to: [0, 5], width: 1 }],
  async prepare(ctx, a) {
    if (!a.between || (a.from && a.to)) return a
    const st = await ctx.kernel.board()
    if (!st) throw new Error(NO_BOARD)
    const [na, nb] = a.between
    const pa = st.board.pads.filter((p) => p.net === na)
    const pb = st.board.pads.filter((p) => p.net === nb)
    if (!pa.length || !pb.length) throw new Error(`${!pa.length ? na : nb} has no pads on the board; between takes two nets with pads (connect them first)`)
    let best: { a: { x: number; y: number }; b: { x: number; y: number }; d: number } | undefined
    for (const p of pa) for (const q of pb) {
      for (const u of p.outline) for (const w of q.outline) {
        const d = Math.hypot(u.x - w.x, u.y - w.y)
        if (!best || d < best.d) best = { a: u, b: w, d }
      }
    }
    const { a: u, b: w, d } = best!
    if (d < a.width + 0.6) throw new Error(`the nearest pads of ${na} and ${nb} are only ${d.toFixed(2)} mm apart: no room for a ${a.width} mm slot with 0.3 mm copper to edge; move the parts apart or give from/to`)
    const mx = (u.x + w.x) / 2
    const my = (u.y + w.y) / 2
    const half = (a.long ?? 8) / 2
    const [tx, ty] = [-(w.y - u.y) / d, (w.x - u.x) / d]
    const r = (v: number) => Math.round(v * 1000) / 1000
    return { ...a, from: [r(mx - tx * half), r(my - ty * half)] as [number, number], to: [r(mx + tx * half), r(my + ty * half)] as [number, number] }
  },
  apply(doc, a) {
    if (!a.from || !a.to) throw new Error('give from and to (the slot centre line), or between: two nets')
    if (Math.hypot(a.to[0] - a.from[0], a.to[1] - a.from[1]) < 1e-6) throw new Error('from and to are the same point; a slot needs a length (for a round hole use add_mounting_hole)')
    const next = clone(doc)
    const pcb = pcbOf(next)
    const list = (pcb.slots ?? []).filter((s) => s.name !== a.name)
    const replaced = list.length !== (pcb.slots ?? []).length
    pcb.slots = [...list, { name: a.name, from: a.from, to: a.to, width: a.width }]
    const len = Math.hypot(a.to[0] - a.from[0], a.to[1] - a.from[1])
    return { doc: next, summary: `${replaced ? 'replaced' : 'added'} isolation slot ${a.name}: ${a.width} × ${(len + a.width).toFixed(2)} mm from [${a.from.join(', ')}] to [${a.to.join(', ')}]${a.between ? ` across ${a.between.join(' / ')}` : ''}; run_drc (copper_to_edge) to check copper keeps off it` }
  },
})

define({
  name: 'remove_isolation_slots',
  group: 'pcb',
  kind: 'mutate',
  description: 'Remove milled isolation slots by name.',
  args: z.object({ names: z.array(z.string()).min(1) }),
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    const missing = a.names.filter((n) => !pcb.slots?.some((s) => s.name === n))
    if (missing.length) throw new Error(`no isolation slot ${missing.join(', ')}; slots are: ${pcb.slots?.map((s) => s.name).join(', ') || '(none)'}`)
    pcb.slots = pcb.slots!.filter((s) => !a.names.includes(s.name))
    if (!pcb.slots.length) delete pcb.slots
    return { doc: next, summary: `removed isolation slots ${a.names.join(', ')}` }
  },
})

define({
  name: 'creepage',
  group: 'pcb',
  kind: 'query',
  description:
    'Measure creepage between two nets: the shortest path along the board surface of an outer layer between their copper (pads, tracks, vias, pours), around milled slots, cutouts, unplated holes and the board edge, next to the straight clearance. Returns per layer the path points (board mm) and the objects at its ends, plus the required creepage from the classes (set_net_class creepage) and a slot suggestion when it falls short. try_slot measures with a slot that is not on the board yet (to compare positions before add_isolation_slot). A design aid: a human must verify creepage against the safety standard.',
  args: z.object({
    a: z.string().min(1).describe('First net, e.g. "L"'),
    b: z.string().min(1).describe('Second net, e.g. "GND" or "VCC"'),
    layer: z.enum(['F.Cu', 'B.Cu']).optional().describe('One outer layer (default both that carry copper of both nets)'),
    required: z.number().positive().optional().describe('Creepage to compare with, mm (default from the classes)'),
    try_slot: z.object({ from: vec2n, to: vec2n, width: z.number().min(0.5).max(5).default(1) }).optional().describe('A slot to measure with, as add_isolation_slot would mill it'),
  }),
  examples: [{ a: 'L', b: 'GND' }, { a: 'L', b: 'VCC', try_slot: { from: [0, -5], to: [0, 5] } }],
  async run(ctx, a) {
    const st = await ctx.kernel.board()
    if (!st) throw new Error(NO_BOARD)
    const pcb = pcbOf(ctx.doc)
    const known = new Set([...pcb.nets.map((n) => n.name), ...pcb.tracks.map((t) => t.net), ...(pcb.zones ?? []).map((z) => z.net)])
    for (const n of [a.a, a.b]) if (!known.has(n)) netOf(pcb, n)
    if (a.a === a.b) throw new Error('give two different nets')
    const b = st.board
    const extra = a.try_slot ? [slotPoly(a.try_slot.from, a.try_slot.to, a.try_slot.width)] : []
    const surface = boardSurface(b, extra)
    const ca = b.netClass.get(a.a)
    const cb = b.netClass.get(a.b)
    const need = a.required !== undefined ? { mm: a.required, basis: 'given' } : creepageNeed(ca, cb)
    const r3 = (v: number) => Math.round(v * 1000) / 1000
    const xy = (p: { x: number; y: number }) => [r3(p.x), r3(p.y)]
    const layers = a.layer ? [a.layer] : (['F.Cu', 'B.Cu'] as const)
    const results: Record<string, unknown>[] = []
    for (const layer of layers) {
      const A = netCopper(pcb, b, st.zones, st.teardrops, a.a, layer)
      const B = netCopper(pcb, b, st.zones, st.teardrops, a.b, layer)
      if (!A.length || !B.length) {
        if (a.layer) results.push({ layer, note: `${!A.length ? a.a : a.b} has no copper on ${layer}` })
        continue
      }
      const res = surfacePath(A, B, surface)!
      const ok = need && !need.error ? res.creepage >= need.mm - 0.005 : undefined
      const slot = ok === false && !a.try_slot ? suggestSlot(b, A, B, res, need!.mm) : undefined
      results.push({
        layer,
        clearance: r3(res.clearance),
        clearance_between: res.near_ids,
        creepage: Number.isFinite(res.creepage) ? r3(res.creepage) : null,
        ...(Number.isFinite(res.creepage) ? { path: res.path.map(xy), between: res.ids } : { note: 'no path along this layer\'s surface: the copper is on separate pieces of board' }),
        ...(ok !== undefined ? { ok } : {}),
        ...(slot ? { suggest_slot: 'from' in slot ? { from: slot.from, to: slot.to, width: 1, creepage_with_it: r3(slot.creepage) } : { note: slot.reason } } : {}),
      })
    }
    if (!results.length) throw new Error(`${a.a} and ${a.b} have no copper on a common outer layer (F.Cu, B.Cu); creepage is measured on the surface: place and route them first`)
    const worst = results.filter((r) => typeof r.creepage === 'number').sort((x, y) => (x.creepage as number) - (y.creepage as number))[0]
    return {
      nets: [a.a, a.b],
      voltages: { [a.a]: ca?.voltage ?? 0, [a.b]: cb?.voltage ?? 0 },
      ...(need ? { required: need.error ? null : need.mm, basis: need.error ?? need.basis } : { required: null, basis: 'neither class asks for creepage (set_net_class creepage) or both are at the same voltage; pass required to compare' }),
      ...(worst ? { creepage: worst.creepage, clearance: worst.clearance, ...(need && !need.error ? { ok: results.every((r) => r.ok !== false) } : {}) } : {}),
      ...(a.try_slot ? { with_slot: a.try_slot } : {}),
      layers: results,
      notes: CREEPAGE_NOTES,
    }
  },
})

define({
  name: 'remove_keepouts',
  group: 'pcb',
  kind: 'mutate',
  description: 'Remove keep-out areas by name.',
  args: z.object({ names: z.array(z.string()).min(1) }),
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    const missing = a.names.filter((n) => !pcb.keepouts?.some((k) => k.name === n))
    if (missing.length) throw new Error(`no keep-out ${missing.join(', ')}; keep-outs are: ${pcb.keepouts?.map((k) => k.name).join(', ') || '(none)'}`)
    pcb.keepouts = pcb.keepouts!.filter((k) => !a.names.includes(k.name))
    if (!pcb.keepouts.length) delete pcb.keepouts
    return { doc: next, summary: `removed keep-outs ${a.names.join(', ')}` }
  },
})

define({
  name: 'remove_mounting_holes',
  group: 'pcb',
  kind: 'mutate',
  description: 'Remove mounting holes by number (1-based, in the order get_board lists the board holes; part holes like hot-swap pins belong to their part), or all of them.',
  args: z.object({ numbers: z.array(z.number().int().positive()).optional(), all: z.boolean().optional() }),
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    if (!a.all && !a.numbers?.length) throw new Error('give numbers (from get_board holes) or all: true')
    const bad = (a.numbers ?? []).filter((n) => n > pcb.holes.length)
    if (bad.length) throw new Error(`no mounting hole ${bad.join(', ')}; there are ${pcb.holes.length}`)
    const before = pcb.holes.length
    pcb.holes = a.all ? [] : pcb.holes.filter((_, i) => !a.numbers!.includes(i + 1))
    return { doc: next, summary: `removed ${before - pcb.holes.length} mounting hole(s)` }
  },
})

define({
  name: 'remove_zones',
  group: 'pcb',
  kind: 'mutate',
  description: 'Remove copper pours by number (1-based, as get_board lists them), or all of a net, or all of them.',
  args: z.object({ numbers: z.array(z.number().int().positive()).optional(), net: z.string().optional(), all: z.boolean().optional() }),
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    const zones = pcb.zones ?? []
    if (!a.all && !a.numbers?.length && !a.net) throw new Error('give numbers (from get_board zones), net, or all: true')
    const bad = (a.numbers ?? []).filter((n) => n > zones.length)
    if (bad.length) throw new Error(`no pour ${bad.join(', ')}; there are ${zones.length}`)
    const before = zones.length
    pcb.zones = a.all ? [] : zones.filter((zn, i) => !(a.numbers?.includes(i + 1) || (a.net && zn.net === a.net)))
    const removed = before - pcb.zones.length
    if (!removed && a.net) {
      const nets = [...new Set(zones.map((zn) => zn.net))]
      return { doc: next, summary: `no pour on net "${a.net}"; pours are on: ${nets.join(', ') || '(none)'}` }
    }
    return { doc: next, summary: `removed ${removed} pour(s)` }
  },
})

define({
  name: 'add_mounting_hole',
  group: 'pcb',
  kind: 'mutate',
  description: 'Add non-plated mounting holes (e.g. d 2.7 for M2.5 screws). Use the same parameters as the enclosure standoffs so they line up.',
  args: z.object({ holes: z.array(z.object({ at: vec2, d: expr })).min(1) }),
  apply(doc, a) {
    const next = clone(doc)
    const pcb = pcbOf(next)
    pcb.holes.push(...a.holes)
    return { doc: next, summary: `added ${a.holes.length} mounting hole(s)` }
  },
})

/** Nets with copper or pads inside a box [[x0, y0], [x1, y1]]. */
function netsIn(pcb: Pcb, box: [[number, number], [number, number]], pads: { center: { x: number; y: number }; net?: string }[]): string[] {
  const [[x0, y0], [x1, y1]] = box
  const lo = [Math.min(x0, x1), Math.min(y0, y1)]
  const hi = [Math.max(x0, x1), Math.max(y0, y1)]
  const inBox = (x: number, y: number) => x >= lo[0] && x <= hi[0] && y >= lo[1] && y <= hi[1]
  const out = new Set<string>()
  for (const t of pcb.tracks) if (t.points.some((p, i) => inBox(p[0], p[1]) || (i > 0 && inBox((p[0] + t.points[i - 1][0]) / 2, (p[1] + t.points[i - 1][1]) / 2)))) out.add(t.net)
  for (const v of pcb.vias) if (inBox(v.at[0], v.at[1])) out.add(v.net)
  for (const p of pads) if (p.net && inBox(p.center.x, p.center.y)) out.add(p.net)
  return [...out]
}

const region = z
  .tuple([vec2n, vec2n])
  .describe('A box [[x0, y0], [x1, y1]] on the board, mm: the nets with copper or pads in it')

define({
  name: 'autoroute',
  group: 'pcb',
  kind: 'mutate',
  description:
    "Route the board with Ket's autorouter (runs in the browser): every net with 2+ pins. Tracks are 0/45/90° only, leave pads along their long side, keep each net class's width and clearance (power nets wide; they neck down only to reach fine-pitch pads; a class with current routes at least at its IPC-2221 width and stays off layers too thin for it; nets of a class with voltage keep the IPC-2221 spacing to nets of other voltages) and use few vias; crowded nets are rerouted until they fit. Nets poured on every layer are left to the pour. A net with a pour on some layer (GND or a power rail on an inner plane: add_zone first) is routed to that pour: every pin gets a short stub and a via into it instead of a track to the other pins, which frees the outer layers around fine-pitch parts. Without nets/region on a board that has copper it routes the nets without a pour that still miss a connection (their copper is replaced) and keeps all other copper (poured nets: fanout); with nets (or region) it reroutes just those: their old tracks and vias are replaced, everything else stays as an obstacle. Use it for \"redo this part of the board\": e.g. the user points at an area, pass region. When some pins cannot be reached, keeps the connected branches and names the missing pins; these nets remain unrouted, not complete. For a pin with no way out it says which pin is walled in, how much free area is around it and which nets fence it (after 'blocked:'): move or reroute that copper instead of trying again. Takes seconds. Then run_drc. If it fails or nets stay unrouted, give parts more room, move connectors to the edge or use 4 layers.",
  args: z.object({
    nets: z.array(z.string()).optional().describe('Reroute only these nets'),
    region: region.optional(),
    timeout: z.number().int().min(10).max(600).optional().describe('Seconds, default 180'),
    optimize: z
      .union([z.boolean(), z.number().int().min(0).max(300)])
      .optional()
      .describe('Optimizer pass after routing: each net with vias or a long detour is ripped up and routed again alone, kept only with fewer vias (else ≥3% shorter) and no new DRC problem. true = 30 s, a number = seconds, false = off; default a short 5 s pass'),
    result: z.record(z.string(), z.unknown()).optional().describe('(filled in automatically)'),
  }),
  internal: ['result'],
  async prepare(ctx, a) {
    if (a.result) return a
    const pcb = ctx.doc.pcb
    if (!pcb) throw new Error(NO_BOARD)
    if (!pcb.nets.some((n) => n.pins.length >= 2)) throw new Error('nothing to route: connect pins into nets first')
    let nets = a.nets
    if (a.region) {
      const st = await ctx.kernel.board()
      // Nets with a pour are reached through it from every pin on the board: rerouting them for one area
      // would replace all their copper, so a region takes them only when they are listed in nets.
      const poured = new Set((pcb.zones ?? []).map((zn) => zn.net))
      const found = netsIn(pcb, a.region, st?.board.pads ?? []).filter((n) => !poured.has(n))
      if (!found.length && !nets?.length) throw new Error(`no net without a pour has copper or pads in [[${a.region[0]}], [${a.region[1]}]]; get_board shows the outline (x right, y up); poured nets go in nets (or use fanout)`)
      nets = [...new Set([...(nets ?? []), ...found])]
    }
    requireNets(pcb, nets ?? [])
    // Without nets or region the board's copper is kept and added to: route only the nets that still
    // miss a connection, replacing their copper (the router treats a net it routes as having none, so
    // routing a complete net again would lay a second copy over the first). Nets with a pour are left
    // out: rerouting one would drop every stub and via that joins its pins to the plane.
    let leftToPour: string[] = []
    if (!nets && pcb.tracks.length + pcb.vias.length) {
      const st = await ctx.kernel.board()
      const poured = new Set((pcb.zones ?? []).map((zn) => zn.net))
      const open = [...new Set((st?.ratsnest.lines ?? []).map((l) => l.net))].filter((n) => !pourOnlyNets(pcb).has(n))
      leftToPour = open.filter((n) => poured.has(n))
      nets = open.filter((n) => !poured.has(n))
      if (!nets.length) throw new Error(`every net without a pour is routed${leftToPour.length ? `; ${leftToPour.join(', ')} still miss connections to their pour: use fanout (or autoroute with nets to redo one)` : ''}`)
    }
    const optimize = a.optimize === undefined ? undefined : a.optimize === true ? 30 : a.optimize === false ? 0 : a.optimize
    const r = await ctx.kernel.autoroute({ timeout: a.timeout, skip: [...pourOnlyNets(pcb)], nets, optimize })
    return { ...a, nets, result: { ...(r as unknown as Record<string, unknown>), replaced: nets ?? null, ...(leftToPour.length ? { left_to_pour: leftToPour } : {}) } }
  },
  apply(doc, a) {
    if (!a.result) throw notPrepared('autoroute')
    const next = clone(doc)
    const pcb = pcbOf(next)
    const r = a.result as unknown as { tracks: Track[]; vias: Via[]; seconds?: number; unrouted?: string[]; partial?: Record<string, string[]>; blocked?: Record<string, string[]>; violations?: string[]; replaced?: string[] | null; left_to_pour?: string[]; quality?: RouteQuality; cleaned?: { vias: number; stubs: number; optimized: string[] } }
    if (r.replaced?.length) {
      const drop = new Set(r.replaced)
      pcb.tracks = pcb.tracks.filter((t) => !drop.has(t.net))
      pcb.vias = pcb.vias.filter((v) => !drop.has(v.net))
    }
    pcb.tracks.push(...r.tracks)
    pcb.vias.push(...r.vias)
    const which = r.replaced?.length ? ` (rerouted ${r.replaced.join(', ')})` : ''
    const miss = r.unrouted?.length ? `; not routed: ${r.unrouted.join(', ')}` : ''
    const part = Object.entries(r.partial ?? {})
    const some = part.length ? `; routed except ${part.map(([n, pins]) => `${n} (${pins.join(', ')})`).join('; ')}: no path reaches those pins, connect them by hand (route_leg, add_via) or give them room` : ''
    const why = Object.entries(r.blocked ?? {})
    const walls = why.length ? `; blocked: ${why.slice(0, 6).map(([n, notes]) => `${n}: ${notes.join('; ')}`).join(' | ')} (move that copper or part, or use edit_copper)` : ''
    const bad = r.violations?.length ? `; ${r.violations.length} DRC problem(s) left in the new copper (run_drc; fix by hand or move parts and route again): ${r.violations.slice(0, 3).join('; ')}` : ''
    const pour = r.left_to_pour?.length ? `; left to their pours: ${r.left_to_pour.join(', ')} (fanout joins those pins)` : ''
    const q = r.quality
    const opt = r.cleaned?.optimized.length ? `, optimizer rerouted ${r.cleaned.optimized.join(', ')}` : ''
    const quality = q ? `; quality: ${q.length} mm, ${q.corners} corners (${q.right} at 90°, ${q.acute} acute), ${q.stubs} stubs, worst detour ×${q.detour_max}${q.detour_net ? ` (${q.detour_net})` : ''}${opt}` : ''
    return { doc: next, summary: `autorouted${which}: ${r.tracks.length} tracks, ${r.vias.length} vias${r.seconds !== undefined ? ` in ${r.seconds} s` : ''}${quality}${miss}${some}${walls}${bad}${pour}` }
  },
})

define({
  name: 'tidy_tracks',
  group: 'pcb',
  kind: 'mutate',
  description:
    'Clean up existing tracks without rerouting: straighten them (drop wiggles, stair steps and tiny back-and-forth segments, pulling each track tight while it keeps clearance to other copper and the board edge) and widen them to their net class width where it fits (a class with current: at least the IPC-2221 width it needs, so run_drc current_capacity passes where there is room). Optionally set a new width first (e.g. "make GND thicker": nets ["GND"], width 0.6, or set_net_class). Limit it with nets or region; default all tracks. Connections stay as they are; run_drc after.',
  args: z.object({
    nets: z.array(z.string()).optional(),
    region: region.optional(),
    width: z.number().positive().optional().describe('New width for these nets, mm: they move to a net class of that width; where it does not fit the track is as wide as fits'),
    result: z.record(z.string(), z.unknown()).optional().describe('(filled in automatically)'),
  }),
  internal: ['result'],
  async prepare(ctx, a) {
    if (a.result) return a
    const pcb = ctx.doc.pcb
    if (!pcb?.tracks.length) throw new Error('there are no tracks to tidy; autoroute or add_track first')
    const st = await ctx.kernel.board()
    if (!st) throw new Error(NO_BOARD)
    let nets = a.nets
    if (a.region) nets = [...new Set([...(nets ?? []), ...netsIn(pcb, a.region, st.board.pads)])]
    const pick = (t: Track) => !nets || nets.includes(t.net)
    const mine = pcb.tracks.filter(pick)
    if (!mine.length) throw new Error(nets ? `no tracks on ${nets.join(', ')}` : 'no tracks')
    const rest = pcb.tracks.filter((t) => !pick(t))
    const board = a.width ? { ...st.board, netClass: new Map([...st.board.netClass, ...(nets ?? pcb.nets.map((n) => n.name)).map((n) => [n, { ...(st.board.netClass.get(n) ?? DEFAULT_CLASS), track: a.width!, current: undefined }] as const)]) } : st.board
    // Start each at the narrowest it may be, so widening decides the width.
    const start = mine.map((t) => ({ ...t, width: Math.min(t.width, (board.netClass.get(t.net) ?? DEFAULT_CLASS).track, DEFAULT_CLASS.track) }))
    const tidy = tidyTracks(start, rest, pcb.vias, pcb, board)
    const changed = tidy.stats.vias + tidy.stats.hops > 0
    return { ...a, nets, result: { tracks: tidy.tracks, nets: nets ?? null, ...(changed ? { vias: tidy.vias } : {}), cleaned: tidy.stats } }
  },
  apply(doc, a) {
    if (!a.result) throw notPrepared('tidy_tracks')
    const next = clone(doc)
    const pcb = pcbOf(next)
    const r = a.result as unknown as { tracks: Track[]; nets: string[] | null; vias?: Via[]; cleaned?: { vias: number; stubs: number; hops: number; joined: number } }
    const pick = (t: Track) => !r.nets || r.nets.includes(t.net)
    const before = pcb.tracks.filter(pick)
    const corners = (ts: Track[]) => ts.reduce((s, t) => s + Math.max(0, t.points.length - 2), 0)
    pcb.tracks = [...pcb.tracks.filter((t) => !pick(t)), ...r.tracks]
    // Redundant vias of these nets went (stitching vias stay).
    if (r.vias) {
      const tidied = new Set(before.map((t) => t.net))
      pcb.vias = [...pcb.vias.filter((v) => v.stitch || !tidied.has(v.net)), ...r.vias]
    }
    // A new width becomes the nets' class: one class per width, so DRC and later routes keep it.
    let cls = ''
    if (a.width) {
      cls = `w${String(a.width).replace('.', '_')}`
      const base = pcb.classes.find((c) => c.name === pcb.nets.find((n) => pick({ net: n.name } as Track))?.class) ?? DEFAULT_CLASS
      if (!pcb.classes.some((c) => c.name === cls)) pcb.classes.push({ ...base, name: cls, track: a.width })
      for (const n of pcb.nets) if (pick({ net: n.name } as Track)) n.class = cls
    }
    const thin = r.tracks.filter((t) => a.width && t.width < a.width - 1e-9).length
    const c = r.cleaned
    const cleaned = c && c.vias + c.stubs ? `; removed ${c.vias ? `${c.vias} redundant via(s)` : ''}${c.vias && c.stubs ? ', ' : ''}${c.stubs ? `${c.stubs} dangling stub segment(s)` : ''}` : ''
    return {
      doc: next,
      summary: `tidied ${r.nets ? r.nets.join(', ') : 'all tracks'}: ${corners(before)} → ${corners(r.tracks)} corners, ${before.length} → ${r.tracks.length} tracks${cleaned}${cls ? `; nets now in class ${cls} (${a.width} mm)${thin ? `, ${thin} piece(s) narrower where ${a.width} mm does not fit` : ''}` : ''}`,
    }
  },
})

/**
 * Nets poured on every copper layer are left to the pour: routing them
 * would only cut it up. Nets poured on one layer are still routed.
 */
function pourOnlyNets(pcb: Pcb): Set<string> {
  const layers = copperLayersOf(pcb.layers)
  const out = new Set<string>()
  for (const n of pcb.nets) {
    const poured = new Set((pcb.zones ?? []).filter((zn) => zn.net === n.name && !zn.polygon).map((zn) => zn.layer))
    if (layers.every((l) => poured.has(l as never))) out.add(n.name)
  }
  return out
}

define({
  name: 'fanout',
  group: 'pcb',
  kind: 'mutate',
  description:
    'Fan pins out to their plane: for each pad of net (default every pad with no copper of the net on it yet; or just pins), the shortest short stub that ends in a via inside the pour of the net (add_zone on an inner layer first: a plane, or a polygon of one for a rail). Stubs leave along the pad axis or diagonally between BGA balls and keep every clearance on every layer the via crosses; no via in a pad unless via_in_pad (filled and capped, multilayer rules). Use it for decoupling caps and the supply and ground pins of QFN/BGA parts before autoroute, so the outer layers stay free for signals. Reports each pin it could not fan out and why (move the copper named there). Check with get_board and run_drc.',
  args: z.object({
    net: z.string(),
    pins: z.array(z.string()).min(1).optional().describe('REF.PIN to fan out (default every pad of the net that has none of its copper on it)'),
    reach: z.number().min(0.5).max(5).optional().describe('Longest stub, mm (default 1.6)'),
    via_in_pad: z.boolean().optional().describe('Where no stub fits, put the via in the pad itself (center, via inside the pad). The fab must fill and cap it (POFV): needs set_board rules jlcpcb-multilayer, where JLCPCB does that on 6+ layer boards'),
    result: z.record(z.string(), z.unknown()).optional().describe('(filled in automatically)'),
  }),
  internal: ['result'],
  async prepare(ctx, a) {
    if (a.result) return a
    const pcb = pcbOf(ctx.doc)
    if (a.via_in_pad && pcb.rules !== 'jlcpcb-multilayer') throw new Error('via_in_pad needs filled and capped vias: set_board rules jlcpcb-multilayer first (JLCPCB fills and caps vias on 6+ layer boards); check it with your fab')
    netOf(pcb, a.net)
    const st = await ctx.kernel.board()
    if (!st) throw new Error(NO_BOARD)
    // Pads that already have a track or via of the net on them are joined by that copper.
    const joined = new Set<string>()
    if (!a.pins)
      for (const p of st.board.pads) {
        if (p.net !== a.net) continue
        const touches = pcb.tracks.some((t) => t.net === a.net && p.layers.includes(t.layer) && t.points.some((q) => insideXY(q[0], q[1], p.outline))) || pcb.vias.some((v) => v.net === a.net && insideXY(v.at[0], v.at[1], p.outline))
        if (touches) joined.add(`${p.ref}.${p.pin}`)
      }
    // A plane nothing touches yet is a floating island to the fill: fan out to it all the same.
    const plan = planFanout(pcb, st.board, fillZones(pcb, st.board, { floating: true }), a.net, { pins: a.pins, reach: a.reach, joined, viaInPad: a.via_in_pad })
    if (!plan.placed.length) throw new Error(`no pin of ${a.net} could be fanned out: ${plan.skipped.slice(0, 8).map((s) => `${s.pin}: ${s.why}`).join('; ')}`)
    return { ...a, result: plan as unknown as Record<string, unknown> }
  },
  apply(doc, a) {
    if (!a.result) throw notPrepared('fanout')
    const next = clone(doc)
    const pcb = pcbOf(next)
    const plan = a.result as unknown as FanoutPlan
    for (const p of plan.placed) {
      if (p.track) pcb.tracks.push(p.track)
      pcb.vias.push(p.via)
    }
    const inPad = plan.placed.filter((p) => p.via.in_pad).length
    const skipped = plan.skipped.length ? `; not fanned out: ${plan.skipped.slice(0, 10).map((s) => `${s.pin} (${s.why})`).join('; ')}${plan.skipped.length > 10 ? ` and ${plan.skipped.length - 10} more` : ''}` : ''
    return { doc: next, summary: `fanned out ${plan.placed.length} pin(s) of ${a.net} to its pour${inPad ? ` (${inPad} with a via in the pad: order filled and capped vias)` : ''}${skipped}` }
  },
})

define({
  name: 'route_leg',
  group: 'pcb',
  kind: 'query',
  description:
    'Plan one leg of a track for net on layer from a to b (board mm), around everything on the board, as the autorouter would: straight when clear, else 0/45/90° around obstacles. Returns the points (nothing is changed); commit the legs with commit_route. The board view uses it for interactive routing: click a pad (route_start), click on, double-click to finish.',
  args: z.object({ net: z.string(), layer: z.enum(COPPER_LAYERS), a: vec2n, b: vec2n, width: z.number().positive().optional() }),
  async run(ctx, a) {
    const st = await ctx.kernel.board()
    if (!st || !ctx.doc.pcb) throw new Error(NO_BOARD)
    netOf(ctx.doc.pcb, a.net)
    if (!copperLayersOf(ctx.doc.pcb.layers).includes(a.layer)) throw new Error(`${a.layer} is not on a ${ctx.doc.pcb.layers}-layer board`)
    const r = routeLeg(ctx.doc.pcb, st.board, a.net, a.layer, a.a, a.b, a.width)
    if (!r) {
      // Say why when it is one end: a track cannot even start or finish there.
      const at = (q: [number, number], which: string) => {
        const pad = st.board.pads.find((p) => p.net === a.net && p.layers.includes(a.layer) && insideXY(q[0], q[1], p.outline))
        if (pad) return undefined
        const hit = blockerAt(ctx.doc.pcb!, st.board, a.net, a.layer, q, a.width)
        return hit ? `${which} [${q}] is too close to ${hit} on ${a.layer}` : undefined
      }
      const ends = [at(a.a, 'the start'), at(a.b, 'the end')].filter(Boolean)
      return { ok: false, note: ends.length ? `no way for ${a.net}: ${ends.join('; ')}; move that point or that copper` : `no way for ${a.net} from [${a.a}] to [${a.b}] on ${a.layer}: both ends are clear but copper closes every path between them; try another layer (a via), or a point in between` }
    }
    return { ok: true, ...r }
  },
})

define({
  name: 'route_start',
  group: 'pcb',
  kind: 'query',
  description:
    'Where a hand route starting at [x, y] begins: the pad with a net there (preferring one on layer), its net, the layer to route on (layer when the pad is on it, else side\'s outer layer, else the pad\'s first) and the net class track width. ok false with a note when no pad with a net is there. Plan the legs with route_leg and lay them with commit_route.',
  args: z.object({
    at: vec2n,
    layer: z.enum(COPPER_LAYERS).optional().describe('The layer in front (default the side\'s outer layer)'),
    side: z.enum(['top', 'bottom']).optional().describe('The side the board is seen from (default top)'),
  }),
  async run(ctx, a) {
    const st = await ctx.kernel.board()
    if (!st || !ctx.doc.pcb) throw new Error(NO_BOARD)
    const outer = a.side === 'bottom' ? 'B.Cu' : 'F.Cu'
    const front = a.layer ?? outer
    const under = st.board.pads.filter((p) => p.net && insideXY(a.at[0], a.at[1], p.outline))
    const pad = under.find((p) => p.layers.includes(outer)) ?? under[0]
    if (!pad?.net) return { ok: false, note: `no pad with a net at [${a.at}]; start on a pad that has a net` }
    const layer = pad.layers.includes(front) ? front : pad.layers.includes(outer) ? outer : pad.layers[0]
    const cls = st.board.netClass.get(pad.net) ?? st.board.classes.get('default')
    return { ok: true, net: pad.net, pad: `${pad.ref}.${pad.pin}`, at: [pad.center.x, pad.center.y], layer, width: cls?.track ?? DEFAULT_CLASS.track }
  },
})
