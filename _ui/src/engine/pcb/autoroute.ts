// Autorouting: Ket's own grid router (router.ts) lays the copper, then
// every track is cleaned up to 0/45/90° against the exact geometry
// (octilinear.ts), widened to its class width where it fits, and checked
// with Ket's DRC. Runs in the kernel worker, in the browser and in Node.

import { type LayerCount, type Pcb, type Track, type Via, viaLayers } from '../doc'
import type { ResolvedBoard } from './board'
import { DEFAULT_CLASS } from './board'
import { JLCPCB, type Violation } from './drc'
import { octilinear } from './octilinear'
import { type RouterOptions, routeBoard } from './router'
import { routePair } from './pairroute'
import { type XY, distPS, distSS, distSegEdges, insidePoly } from './geom2d'
import { routingClass, voltageGap } from './current'
import { type CleanStats, cleanCopper, netIslands } from './route-clean'
import { type RouteQuality, routeQuality } from './route-metrics'

/** Whether a via has copper on a layer: blind and buried ones only on their span. */
const onVia = (v: Via, layer: string, layers: LayerCount) => !v.span || viaLayers(v, layers).includes(layer as never)

/**
 * Brings tracks to their net class width, segment by segment, as wide as
 * fits (class width, then down in 0.05 mm steps) with clearance to every
 * pad, via, hole and other net's track. A segment that cannot get wider
 * stays as it is (a neck between fine-pitch pads).
 */
export function widenTracks(tracks: Track[], b: ResolvedBoard, existing: Track[] = [], vias: Via[] = []): Track[] {
  const def = b.classes.get('default') ?? DEFAULT_CLASS
  type Seg = { a: [number, number]; b: [number, number]; w: number; layer: string; net: string }
  const segs: Seg[] = [...existing, ...tracks].flatMap((t) => t.points.slice(1).map((p, i) => ({ a: t.points[i], b: p, w: t.width, layer: t.layer, net: t.net })))
  // Board edge and keep-outs: widening must not push copper into either.
  const edges: [[number, number], [number, number]][] = []
  for (const poly of [b.outline, ...b.cutouts]) for (let i = 0; i < poly.length; i++) edges.push([[poly[i].x, poly[i].y], [poly[(i + 1) % poly.length].x, poly[(i + 1) % poly.length].y]])
  const edgeGap = Math.max(0.3, def.clearance)
  const padDist = (s: Seg, pad: ResolvedBoard['pads'][number]) => {
    return distSegEdges(s.a, s.b, pad.outline)
  }
  const out: Track[] = []
  for (const t of tracks) {
    const cls = routingClass(b, b.netClass.get(t.net) ?? def)
    const gap = (other?: string, withOther = false) => pairGap(b, t.net, other, t.layer, withOther)
    // This track's own segments in segs (they get the new width as it is decided).
    const mine = segs.filter((sg) => sg.net === t.net && sg.layer === t.layer && t.points.some((p) => p === sg.a))
    // Widths to try, widest first: the class width, then down in 0.05 mm steps. A track narrower than
    // its class never gets narrower; one at class width may neck down to the default width where the
    // grid let it pass a few µm too close to a fine-pitch pad.
    const atClass = t.width >= cls.track - 1e-9
    const floor = atClass ? Math.min(cls.track, def.track) : Math.max(t.width, Math.min(cls.track, def.track))
    const ladder: number[] = [cls.track]
    for (let w = Math.floor((cls.track - 1e-9) / 0.05) * 0.05; w > floor + 1e-9; w -= 0.05) ladder.push(Math.round(w * 1000) / 1000)
    const fitsAt = (s: Seg, w: number): boolean => {
      for (const pad of b.pads) {
        if (pad.net === t.net || !pad.layers.includes(t.layer)) continue
        if (padDist(s, pad) < w / 2 + gap(pad.net, true) - 1e-6) return false
      }
      for (const v of vias) if (v.net !== t.net && onVia(v, t.layer, b.layers) && distPS(v.at, s.a, s.b) < w / 2 + v.diameter / 2 + gap(v.net, true) - 1e-6) return false
      for (const h of b.holes) if (distPS([h.at.x, h.at.y], s.a, s.b) < w / 2 + h.d / 2 + Math.max(cls.clearance, JLCPCB.holeToCopper) - 1e-6) return false
      for (const [e0, e1] of edges) if (distSS(s.a, s.b, e0, e1) < w / 2 + edgeGap - 1e-6) return false
      for (const k of b.keepouts ?? []) {
        if (!k.forbid.has('tracks') || !k.layers.includes(t.layer)) continue
        if (distSegEdges(s.a, s.b, k.polygon) < w / 2 + cls.clearance - 1e-6) return false
      }
      for (const o of segs) {
        if (o.net === t.net || o.layer !== t.layer) continue
        const c = gap(o.net, true)
        if (distSS(s.a, s.b, o.a, o.b) < w / 2 + o.w / 2 + c - 1e-6) return false
      }
      return true
    }
    // The width each segment gets.
    const widths = t.points.slice(1).map((p, i) => {
      const s: Seg = { a: t.points[i], b: p, w: 0, layer: t.layer, net: t.net }
      const w = ladder.find((x) => fitsAt(s, x)) ?? floor
      const own = mine.find((sg) => sg.a === t.points[i])
      if (own) own.w = w
      return w
    })
    let start = 0
    for (let i = 1; i <= widths.length; i++) {
      if (i < widths.length && Math.abs(widths[i] - widths[start]) < 1e-9) continue
      out.push({ ...t, width: widths[start], points: t.points.slice(start, i + 1) })
      start = i
    }
  }
  return out
}

/**
 * The spacing copper of net on layer keeps from copper of other (undefined: no net): the larger class
 * clearance and, when either class gives a voltage, the IPC-2221 spacing for their difference (as DRC
 * hv_clearance measures it). Without voltages this is just the routing net's class clearance.
 */
export function pairGap(b: ResolvedBoard, net: string, other: string | undefined, layer: string, withOther = false): number {
  const def = b.classes.get('default') ?? DEFAULT_CLASS
  const cls = b.netClass.get(net) ?? def
  const oc = other ? b.netClass.get(other) ?? def : undefined
  const base = withOther && oc ? Math.max(cls.clearance, oc.clearance) : cls.clearance
  if (!cls.voltage && !oc?.voltage) return base
  return Math.max(base, voltageGap(cls.voltage, oc?.voltage ?? 0, layer, b.coated))
}

/** Drops vias of a net placed where that net already has one (two branches of a tree changing layer at one point). */
function dedupeVias(vias: Via[], kept: Via[]): Via[] {
  const out: Via[] = []
  for (const v of vias)
    if (![...kept, ...out].some((o) => o.net === v.net && Math.hypot(o.at[0] - v.at[0], o.at[1] - v.at[1]) < 0.01)) out.push(v)
  return out
}

/** Routes the board (only: just these nets; skip: nets left to pours; optimize: seconds for the optimizer pass, 0 = off). */
export async function autorouteBoard(
  pcb: Pcb,
  b: ResolvedBoard,
  opts: { skip?: Set<string>; only?: Set<string>; timeout?: number; optimize?: number; check?: (r: { tracks: Track[]; vias: Via[] }) => Violation[]; pours?: RouterOptions['pours']; numbers?: RouterOptions['numbers'] } = {},
): Promise<{ tracks: Track[]; vias: Via[]; nets: number; seconds: number; unrouted: string[]; partial: Record<string, string[]>; blocked: Record<string, string[]>; rounds: number; violations: string[]; quality: RouteQuality; cleaned: CleanStats & { optimized: string[] } }> {
  const started = Date.now()
  const nets = pcb.nets.filter((n) => n.pins.length >= 2 && !opts.skip?.has(n.name) && (!opts.only || opts.only.has(n.name))).length
  if (!nets) throw new Error(opts.only ? `nothing to route among ${[...opts.only].join(', ')}: they need 2+ pins and must not be left to a pour` : 'nothing to route: every net with 2+ pins is routed or left to a pour')
  const budget = (opts.timeout ?? 180) * 1000
  // Differential pairs first, coupled (one follows the other at the pair pitch); the rest route around them.
  const pairs = (pcb.diff_pairs ?? []).filter((d) => !opts.skip?.has(d.p) && !opts.skip?.has(d.n) && (!opts.only || (opts.only.has(d.p) && opts.only.has(d.n))) && !pcb.tracks.some((t) => t.net === d.p || t.net === d.n))
  const pairTracks: Track[] = []
  const pairVias: Via[] = []
  const notes: string[] = []
  for (const d of pairs) {
    const pr = routePair({ ...pcb, tracks: [...pcb.tracks, ...pairTracks], vias: [...pcb.vias, ...pairVias] }, b, d, budget / 4)
    pairTracks.push(...pr.tracks)
    pairVias.push(...pr.vias)
    if (pr.note) notes.push(pr.note)
  }
  const paired = new Set(pairs.flatMap((d) => [d.p, d.n]))
  const rest = pcb.nets.some((n) => n.pins.length >= 2 && !paired.has(n.name) && !opts.skip?.has(n.name) && (!opts.only || opts.only.has(n.name)))
  const base = { ...pcb, tracks: [...pcb.tracks, ...pairTracks], vias: [...pcb.vias, ...pairVias] }
  const r = rest ? routeBoard(base, b, { only: opts.only, skip: new Set([...(opts.skip ?? []), ...paired]), budget, pours: opts.pours, numbers: opts.numbers }) : { tracks: [], vias: [], unrouted: [], partial: new Map<string, string[]>(), blocked: new Map<string, string[]>(), iterations: 0 }
  // Nets that end in a pour keep their stubs and vias into it.
  const poured = new Set([...(opts.pours ?? []).map((p) => p.net), ...(pcb.zones ?? []).map((z) => z.net)])
  // Pair tracks keep their exact geometry (the clean-up would move them apart); the rest is cleaned and tidied around them.
  let routed = finish(r.tracks, dedupeVias(r.vias, base.vias), base, b, poured)
  const stats = { ...routed.stats, optimized: [] as string[] }
  const optimize = (opts.optimize ?? 5) * 1000
  if (optimize > 0 && r.tracks.length) {
    const until = Math.min(started + budget, Date.now() + optimize)
    const better = optimizeNets(routed, base, b, poured, until, r.unrouted, opts.check ? (c) => opts.check!({ tracks: [...pairTracks, ...c.tracks], vias: [...pairVias, ...c.vias] }).length : undefined)
    routed = { ...better, stats: routed.stats }
    stats.optimized = better.optimized
  }
  const out = { tracks: [...pairTracks, ...routed.tracks], vias: [...pairVias, ...routed.vias] }
  const violations = opts.check ? opts.check(out) : []
  const unrouted = [...r.unrouted, ...pairs.flatMap((d) => [d.p, d.n]).filter((n) => !pairTracks.some((t) => t.net === n))]
  const partial = Object.fromEntries(r.partial)
  const quality = routeQuality(out.tracks, out.vias, b.pads, b.layers, { zoneNets: poured })
  return { ...out, nets, unrouted, partial, blocked: Object.fromEntries(r.blocked), seconds: Math.round((Date.now() - started) / 100) / 10, rounds: r.iterations, violations: [...notes, ...violations.map((v) => v.message)].slice(0, 10), quality, cleaned: stats }
}

/** Clean-up, octilinear tidy and widening of freshly routed copper against the fixed copper in base. */
function finish(tracks: Track[], vias: Via[], base: Pcb, b: ResolvedBoard, poured: Set<string>): { tracks: Track[]; vias: Via[]; stats: CleanStats } {
  const c = cleanCopper(tracks, vias, { tracks: base.tracks, vias: base.vias }, b.pads, b.layers, (o, v) => clearance(b, o, v), poured)
  const tidy = tidyRouted(c.tracks, c.vias, base, b)
  return { tracks: widenTracks(tidy, b, base.tracks, [...base.vias, ...c.vias]), vias: c.vias, stats: c.stats }
}

/**
 * freeRouting's optimizer pass: each net with vias or a long detour is ripped
 * up and routed again alone against everything else. The new route is kept
 * when it has fewer vias, or as many and is at least 3% shorter, and brings
 * no new DRC problem. Stops at until (ms).
 */
export function optimizeNets(
  cur: { tracks: Track[]; vias: Via[] },
  base: Pcb,
  b: ResolvedBoard,
  poured: Set<string>,
  until: number,
  unrouted: string[],
  violations?: (c: { tracks: Track[]; vias: Via[] }) => number,
): { tracks: Track[]; vias: Via[]; optimized: string[] } {
  let { tracks, vias } = cur
  const optimized: string[] = []
  const q = (net: string, ts: Track[], vs: Via[]) => routeQuality(ts, vs, b.pads, b.layers, { nets: new Set([net]) })
  // Worst first: most vias, then the longest detour.
  const nets = [...new Set(tracks.map((t) => t.net))]
    .filter((n) => !poured.has(n) && !unrouted.includes(n))
    .map((n) => ({ n, m: q(n, tracks, vias) }))
    .filter(({ m }) => m.vias > 0 || m.detour_max > 1.3)
    .sort((x, y) => y.m.vias - x.m.vias || y.m.detour_max - x.m.detour_max)
  let bad = violations?.({ tracks, vias }) ?? 0
  for (const { n, m } of nets) {
    if (Date.now() >= until) break
    const others = { ...base, tracks: [...base.tracks, ...tracks.filter((t) => t.net !== n)], vias: [...base.vias, ...vias.filter((v) => v.net !== n)] }
    let r: ReturnType<typeof routeBoard>
    try {
      r = routeBoard(others, b, { only: new Set([n]), budget: Math.max(1, until - Date.now()), iterations: 1 })
    } catch {
      continue
    }
    if (r.unrouted.length || !r.tracks.length) continue
    const f = finish(r.tracks, dedupeVias(r.vias, others.vias), others, b, poured)
    const nm = q(n, f.tracks, f.vias)
    if (!(nm.vias < m.vias || (nm.vias === m.vias && nm.length < m.length * 0.97))) continue
    const next = { tracks: [...tracks.filter((t) => t.net !== n), ...f.tracks], vias: [...vias.filter((v) => v.net !== n), ...f.vias] }
    // The kept route must not add DRC problems (nor leave the net open).
    if (netIslands(n, [...base.tracks, ...next.tracks], [...base.vias, ...next.vias], b.pads, b.layers) > 1) continue
    const nb = violations?.(next) ?? 0
    if (nb > bad) continue
    bad = nb
    tracks = next.tracks
    vias = next.vias
    optimized.push(n)
  }
  return { tracks, vias, optimized }
}

/**
 * Cleans existing tracks: redundant vias and dangling ends of the nets go
 * (only of nets whose pads are all joined, and none of nets with a pour),
 * then octilinear and as wide as fits, against all other copper.
 */
export function tidyTracks(tracks: Track[], others: Track[], vias: Via[], pcb: Pcb, b: ResolvedBoard): { tracks: Track[]; vias: Via[]; stats: CleanStats } {
  const nets = new Set(tracks.map((t) => t.net))
  const mine = vias.filter((v) => nets.has(v.net) && !v.stitch)
  const fixed = vias.filter((v) => !mine.includes(v))
  const poured = new Set((pcb.zones ?? []).map((z) => z.net))
  const c = cleanCopper(tracks, mine, { tracks: others, vias: fixed }, b.pads, b.layers, (o, v) => clearance(b, o, v), poured)
  const all = [...fixed, ...c.vias]
  const tidy = tidyRouted(c.tracks, [], { ...pcb, tracks: others, vias: all }, b)
  return { tracks: widenTracks(tidy, b, others, all), vias: c.vias, stats: c.stats }
}

/**
 * Exact clearance test for a straight piece of a track of net/width on a
 * layer against everything else: pads, holes, vias, other tracks, edge.
 */
export function clearance(b: ResolvedBoard, others: Track[], vias: Via[]) {
  const def = b.classes.get('default') ?? DEFAULT_CLASS
  const edges: [XY, XY][] = []
  for (const poly of [b.outline, ...b.cutouts]) for (let i = 0; i < poly.length; i++) edges.push([[poly[i].x, poly[i].y], [poly[(i + 1) % poly.length].x, poly[(i + 1) % poly.length].y]])
  const edgeGap = Math.max(0.3, def.clearance)
  const onBoard = (p: XY) => insidePoly(p, b.outline) && !b.cutouts.some((c) => insidePoly(p, c))
  const hv = [...b.classes.values()].some((c) => c.voltage)
  return (net: string, layer: string, width: number, a: XY, c: XY, skipTrack?: Track): boolean => {
    const cls = b.netClass.get(net) ?? def
    const half = width / 2
    // Spacing to copper of another net: the larger of both classes' clearances (as DRC measures it).
    const gapTo = (other: string | undefined) => (hv ? pairGap(b, net, other, layer, true) : Math.max(cls.clearance, other ? (b.netClass.get(other) ?? def).clearance : 0))
    if (!onBoard(a) || !onBoard(c)) return false
    for (const [e0, e1] of edges) if (distSS(a, c, e0, e1) < half + edgeGap - 1e-6) return false
    for (const p of b.pads) {
      if (p.net === net || !p.layers.includes(layer)) continue
      const o = p.outline
      if (insidePoly(a, o) || insidePoly(c, o)) return false
      if (distSegEdges(a, c, o) < half + gapTo(p.net) - 1e-6) return false
    }
    for (const p of b.pads) if (p.drill && p.net !== net && distPS([p.center.x, p.center.y], a, c) < half + p.drill / 2 + cls.clearance) return false
    for (const v of vias) if (v.net !== net && onVia(v, layer, b.layers) && distPS(v.at, a, c) < half + v.diameter / 2 + gapTo(v.net) - 1e-6) return false
    for (const h of b.holes) if (distPS([h.at.x, h.at.y], a, c) < half + h.d / 2 + Math.max(cls.clearance, JLCPCB.holeToCopper) - 1e-6) return false
    // Keep-outs that forbid tracks on this layer: the segment must stay clear of them.
    for (const k of b.keepouts ?? []) {
      if (!k.forbid.has('tracks') || !k.layers.includes(layer)) continue
      const o = k.polygon
      if (insidePoly(a, o) || insidePoly(c, o)) return false
      if (distSegEdges(a, c, o) < half + cls.clearance - 1e-6) return false
    }
    for (const o of others) {
      if (o === skipTrack || o.net === net || o.layer !== layer) continue
      const cc = hv ? pairGap(b, net, o.net, layer, true) : Math.max(cls.clearance, (b.netClass.get(o.net) ?? def).clearance)
      for (let i = 1; i < o.points.length; i++) if (distSS(a, c, o.points[i - 1], o.points[i]) < half + o.width / 2 + cc - 1e-6) return false
    }
    return true
  }
}

/** Octilinear clean-up of freshly routed tracks, each against all other copper. */
function tidyRouted(tracks: Track[], vias: Via[], pcb: Pcb, b: ResolvedBoard): Track[] {
  const out = tracks.map((t) => ({ ...t, points: [...t.points] }))
  const allVias = [...pcb.vias, ...vias]
  // A branch ends somewhere along another track of its net: put that point
  // into the other track, so the clean-up keeps the joint there.
  for (const t of out)
    for (const e of [t.points[0], t.points[t.points.length - 1]])
      for (const o of out) {
        if (o === t || o.net !== t.net || o.layer !== t.layer) continue
        for (let i = 1; i < o.points.length; i++) {
          const a = o.points[i - 1]
          const c = o.points[i]
          if (Math.hypot(e[0] - a[0], e[1] - a[1]) < 0.01 || Math.hypot(e[0] - c[0], e[1] - c[1]) < 0.01) break
          if (distPS(e, a, c) < 0.01) {
            o.points.splice(i, 0, e)
            break
          }
        }
      }
  for (let pass = 0; pass < 2; pass++) {
    for (const t of out) {
      const clear = clearance(b, [...pcb.tracks, ...out], allVias)
      // Points where other copper of the net joins stay.
      const keep = (p: XY) =>
        allVias.some((v) => v.net === t.net && Math.hypot(v.at[0] - p[0], v.at[1] - p[1]) < 0.01) ||
        [...pcb.tracks, ...out].some((o) => o !== t && o.net === t.net && o.layer === t.layer && o.points.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.01))
      t.points = octilinear(t.points, (a, c) => clear(t.net, t.layer, t.width, a, c, t), keep)
    }
  }
  return out
}
