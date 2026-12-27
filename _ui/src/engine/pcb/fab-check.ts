// Checks fabrication files against the design they were written from. The
// files are read back like a manufacturer reads them, so a mistake in the
// Gerber writer shows up here and not on the finished boards.

import { type P, type Pcb, copperLayersOf, viaLayers } from '../doc'
import { round } from '../vec3'
import { artworkRings } from './artwork'
import type { ResolvedBoard } from './board'
import { boardDrills } from './drills'
import { type FabLayer, type FabPackage, copperIslands, readFabPackage } from './fab-package'
import { type Poly, distPolyPoly, toWorld } from './geometry'
import { type DrillHit, boxOf, disk } from './gerber-read'
import { type Ring, area, difference, offset, pointIn, polygons, stroke, union, unionRegions } from './poly'
import type { Teardrop } from './teardrops'
import type { ZoneFill } from './zones'

export interface FabDesign {
  pcb: Pcb
  board: ResolvedBoard
  zones: ZoneFill[]
  drops: Teardrop[]
  /** Nets the design itself leaves open. */
  unrouted?: string[]
}

export interface FabIssue {
  rule: 'missing_layer' | 'missing' | 'extra' | 'mask' | 'paste' | 'drill' | 'short' | 'open' | 'net_name' | 'unreadable'
  layer?: string
  message: string
  at?: [number, number]
  /** Width × height of the area, mm. */
  size?: [number, number]
  objects?: string[]
}

export interface FabReport {
  ok: boolean
  issues: FabIssue[]
  checked: { layers: string[]; holes: number; nets: number }
  warnings: string[]
}

export interface Leftover {
  at: P
  size: [number, number]
  area: number
  rings: Ring[]
}

/** What is in a and not in b, without slivers narrower than width mm. Largest first. */
export function leftover(a: Ring[], b: Ring[], width: number): Leftover[] {
  if (!a.length) return []
  const out: Leftover[] = []
  for (const rings of polygons(b.length ? difference(a, b) : a)) {
    const net = rings.reduce((s, r) => s + area(r), 0)
    if (net < width * width) continue
    const edge = rings.reduce((s, r) => s + r.reduce((l, p, i) => l + Math.hypot(p.x - r[(i + 1) % r.length].x, p.y - r[(i + 1) % r.length].y), 0), 0)
    // Area over edge length is the mean width; a thin shape may still have a wide spot.
    if ((2 * net) / edge < width && !offset(rings, -width / 2).length) continue
    const box = boxOf(rings)
    const mid = { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 }
    const at = pointIn(mid, rings[0]) ? mid : rings[0][0]
    out.push({ at, size: [round(box.x1 - box.x0), round(box.y1 - box.y0)], area: net, rings })
  }
  return out.sort((x, y) => y.area - x.area)
}

/** The design's objects on a copper layer that touch an area, by name. */
export function objectsAt(d: FabDesign, layer: string, rings: Ring[]): string[] {
  const touch = (poly: Poly) => distPolyPoly(rings[0], poly) < 0.02
  const box = boxOf(rings)
  const near = (x: number, y: number, r: number) => x > box.x0 - r && x < box.x1 + r && y > box.y0 - r && y < box.y1 + r
  const out: string[] = []
  for (const p of d.board.pads) if (p.layers.includes(layer) && near(p.center.x, p.center.y, 10) && touch(p.outline)) out.push(`${p.ref}.${p.pin}`)
  d.pcb.vias.forEach((v, i) => {
    if ((viaLayers(v, d.board.layers) as string[]).includes(layer) && near(v.at[0], v.at[1], v.diameter) && touch(disk({ x: v.at[0], y: v.at[1] }, v.diameter))) out.push(`via ${i + 1} (${v.net})`)
  })
  d.pcb.tracks.forEach((t, i) => {
    if (t.layer === layer && stroke(t.points.map(([x, y]) => ({ x, y })), t.width).some((r) => area(r) > 0 && touch(r))) out.push(`track ${i + 1} (${t.net})`)
  })
  if (!out.length) for (const z of d.zones) if (z.layer === layer && z.regions.some((r) => distPolyPoly(rings[0], r[0]) < 0.02)) out.push(`zone ${z.index + 1} (${z.net})`)
  return out.slice(0, 6)
}

/** The copper the design wants on a layer. */
export function designCopper(d: FabDesign, layer: string): Ring[] {
  const solid: Ring[] = [
    ...d.board.pads.filter((p) => p.layers.includes(layer)).map((p) => p.outline),
    ...d.drops.filter((t) => t.layer === layer).map((t) => t.outline),
    ...d.pcb.vias.filter((v) => (viaLayers(v, d.board.layers) as string[]).includes(layer)).map((v) => disk({ x: v.at[0], y: v.at[1] }, v.diameter)),
  ]
  const strokes = d.pcb.tracks.filter((t) => t.layer === layer).flatMap((t) => stroke(t.points.map(([x, y]) => ({ x, y })), t.width))
  const pours = d.zones.filter((z) => z.layer === layer).flatMap((z) => z.regions.flat())
  return unionRegions([...union(solid), ...strokes, ...pours])
}

const pt = (p: P): [number, number] => [round(p.x), round(p.y)]
/** Differences narrower than this are rounding, not copper. */
const TOLERANCE = 0.01
const MAX_PER_LAYER = 10

export function verifyFab(files: Record<string, string>, d: FabDesign): FabReport {
  const issues: FabIssue[] = []
  let pkg: FabPackage
  try {
    pkg = readFabPackage(files)
  } catch (e) {
    return { ok: false, issues: [{ rule: 'unreadable', message: `the files cannot be read back: ${(e as Error).message}` }], checked: { layers: [], holes: 0, nets: 0 }, warnings: [] }
  }
  const { board, pcb } = d
  const image = (layer: FabLayer): Ring[] | undefined => {
    const l = pkg.layers.get(layer)
    if (!l) issues.push({ rule: 'missing_layer', layer, message: `there is no ${layer} file in the package` })
    return l?.image
  }
  const report = (rule: FabIssue['rule'], layer: FabLayer, list: Leftover[], what: (l: Leftover) => string, objects?: (l: Leftover) => string[]) => {
    for (const l of list.slice(0, MAX_PER_LAYER)) {
      const names = objects?.(l)
      issues.push({ rule, layer, message: `${what(l)}${names?.length ? ` (${names.join(', ')})` : ''}`, at: pt(l.at), size: l.size, ...(names?.length ? { objects: names } : {}) })
    }
    if (list.length > MAX_PER_LAYER) issues.push({ rule, layer, message: `${list.length - MAX_PER_LAYER} more places like this on ${layer}` })
  }
  const same = (layer: FabLayer, want: Ring[], noun: string, objects?: (l: Leftover) => string[]) => {
    const got = image(layer)
    if (!got) return
    report('missing', layer, leftover(want, got, TOLERANCE), () => `${noun} of the design is missing in the ${layer} file`, objects)
    report('extra', layer, leftover(got, want, TOLERANCE), () => `the ${layer} file has ${noun} the design does not have`, objects)
  }

  const copper = copperLayersOf(board.layers)
  for (const layer of copper) same(layer as FabLayer, designCopper(d, layer), 'copper', (l) => objectsAt(d, layer, l.rings))

  for (const side of ['F', 'B'] as const) {
    const pads = board.pads.filter((p) => p.layers.includes(`${side}.Cu`))
    const named = (l: Leftover) => objectsAt({ ...d, zones: [], pcb: { ...pcb, tracks: [], vias: [] } }, `${side}.Cu`, l.rings)
    // The opening is 0.05 mm wider than the pad all around: at least 0.04 and at most 0.06 is right.
    const mask = image(`${side}.Mask`)
    if (mask) {
      report('mask', `${side}.Mask`, leftover(pads.flatMap((p) => offset([p.outline], 0.04)), mask, 0.004), () => 'the solder mask covers part of a pad or leaves less than 0.04 mm around it', named)
      report('mask', `${side}.Mask`, leftover(mask, unionRegions(pads.flatMap((p) => offset([p.outline], 0.065))), 0.004), () => 'the solder mask is open where there is no pad', named)
    }
    const smd = pads.filter((p) => !p.drill)
    const paste = image(`${side}.Paste`)
    if (paste) {
      report('paste', `${side}.Paste`, leftover(paste, union(smd.map((p) => p.outline)), TOLERANCE), () => 'the stencil opens outside the SMD pads')
      const open = polygons(paste).map((r) => r[0])
      const dry = smd.filter((p) => !open.some((r) => pointIn(r[0], p.outline) || distPolyPoly(r, p.outline) === 0))
      if (dry.length) issues.push({ rule: 'paste', layer: `${side}.Paste`, message: `no stencil opening for ${dry.slice(0, 10).map((p) => `${p.ref}.${p.pin}`).join(', ')}${dry.length > 10 ? ` and ${dry.length - 10} more` : ''}`, at: pt(dry[0].center) })
    }
    const at = side === 'F' ? 'top' : 'bottom'
    const lines = board.components.filter((c) => c.side === at).flatMap((c) =>
      c.footprint.silk.flatMap(([x1, y1, x2, y2, w]) => stroke([toWorld(c, { x: x1, y: y1 }), toWorld(c, { x: x2, y: y2 })], Math.max(w, 0.12))))
    same(`${side}.Silk`, unionRegions([...artworkRings(board, at), ...lines]), 'silkscreen')
  }

  const routed = (board as ResolvedBoard & { panelRouted?: Poly[] }).panelRouted ?? []
  const loops = [board.outline, ...board.cutouts, ...routed].filter((l) => l.length > 2)
  same('Edge', unionRegions(loops.flatMap((l) => stroke([...l, l[0]], 0.1))), 'outline')

  checkDrills(pkg.drills, d, issues)
  const nets = checkNets(pkg, d, issues)

  return { ok: !issues.length, issues, checked: { layers: [...pkg.layers.keys()], holes: pkg.drills.length, nets }, warnings: pkg.warnings }
}

const gap = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y)

function checkDrills(hits: DrillHit[], d: FabDesign, issues: FabIssue[]) {
  const left = new Set(hits)
  for (const w of boardDrills(d.pcb, d.board)) {
    const near = [...left].filter((h) => (gap(h.from, w.from) < 0.005 && gap(h.to, w.to) < 0.005) || (gap(h.from, w.to) < 0.005 && gap(h.to, w.from) < 0.005))
    const right = near.find((h) => Math.abs(h.d - w.d) < 0.002 && h.plated === w.plated && (h.span ?? []).join() === (w.span ?? []).join())
    const h = right ?? near[0]
    if (h) left.delete(h)
    if (right) continue
    issues.push({
      rule: 'drill',
      message: h
        ? `${w.id} is drilled ${round(h.d)} mm ${h.plated ? 'plated' : 'unplated'}${h.span ? ` L${h.span.join('-L')}` : ''}; the design has ${round(w.d)} mm ${w.plated ? 'plated' : 'unplated'}${w.span ? ` L${w.span.join('-L')}` : ''}`
        : `the hole of ${w.id} (${round(w.d)} mm) is not in the drill files`,
      at: pt(w.at),
      objects: [w.id],
    })
  }
  for (const h of left) issues.push({ rule: 'drill', message: `the drill files have a ${round(h.d)} mm hole the design does not have`, at: pt(h.from) })
}

/** The files' copper as an electrical test sees it: every net in one piece, no two nets joined. */
function checkNets(pkg: FabPackage, d: FabDesign, issues: FabIssue[]): number {
  const islands = copperIslands(pkg, d.board.layers)
  const nets = new Map<string, Map<number, string>>()
  const owners = new Map<number, Map<string, { id: string; at: P }>>()
  const touch = (net: string | undefined, id: string, layer: string, p: P, ends: boolean) => {
    const i = islands.at(layer, p)
    if (i === undefined || !net) return
    if (ends) nets.set(net, (nets.get(net) ?? new Map<number, string>()).set(i, id))
    const o = owners.get(i) ?? new Map<string, { id: string; at: P }>()
    if (!o.has(net)) o.set(net, { id, at: p })
    owners.set(i, o)
  }
  for (const p of d.board.pads) {
    // An unplated pin joins nothing through the board: each side is its own copper.
    const at = pointIn(p.center, p.outline) ? p.center : middle(p.outline)
    for (const layer of p.drill && p.drillPlated === false ? p.layers : p.layers.slice(0, 1)) touch(p.net, `${p.ref}.${p.pin}`, layer, at, true)
  }
  d.pcb.vias.forEach((v, i) => touch(v.net, `via ${i + 1}`, viaLayers(v, d.board.layers)[0], { x: v.at[0], y: v.at[1] }, false))
  d.pcb.tracks.forEach((t, i) => touch(t.net, `track ${i + 1}`, t.layer, { x: t.points[0][0], y: t.points[0][1] }, false))

  for (const o of owners.values()) {
    if (o.size < 2) continue
    const list = [...o]
    issues.push({ rule: 'short', message: `in the files ${list.map(([n]) => n).join(', ')} are one piece of copper (${list.map(([n, x]) => `${n} at ${x.id}`).join(', ')})`, at: pt(list[1][1].at), objects: list.map(([, x]) => x.id) })
  }
  const known = new Set(d.unrouted ?? [])
  for (const [net, parts] of nets) {
    if (parts.size > 1 && !known.has(net)) issues.push({ rule: 'open', message: `${net} is in ${parts.size} separate pieces in the files (${[...parts.values()].slice(0, 6).join(' | ')})`, objects: [...parts.values()].slice(0, 6) })
  }

  // The names written next to the copper (X2) must be the design's.
  const pads = new Map(d.board.pads.map((p) => [`${p.ref}.${p.pin}`, p.net]))
  const wrong = new Set<string>()
  for (const l of pkg.layers.values()) {
    for (const o of l.objects) if (o.pin && o.net !== undefined && pads.has(o.pin) && pads.get(o.pin) !== o.net) wrong.add(`${o.pin} is marked ${o.net}, the design has ${pads.get(o.pin) ?? 'no net'}`)
  }
  for (const w of wrong) issues.push({ rule: 'net_name', message: w })
  return nets.size
}

/** A point inside a polygon whose centre lies outside it. */
function middle(poly: Poly): P {
  const inner = offset([poly], -0.02).find((r) => area(r) > 0)
  return inner?.[0] ?? poly[0]
}
