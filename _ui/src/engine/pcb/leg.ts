// Interactive routing: one leg of a track from a point to a point (or a pad)
// on a layer, around everything already on the board, by the autorouter's
// grid search. The two ends become tiny pads of the net, so the search, its
// clearances and the exact clean-up are exactly the autorouter's.

import { type Pcb, viaLayers } from '../doc'
import { clearance, pairGap } from './autoroute'
import { routingClass } from './current'
import type { ResolvedBoard } from './board'
import type { WorldPad } from './geometry'
import { octilinear } from './octilinear'
import { routeBoard } from './router'
import { type XY, distPS, distSegEdges, insidePoly, joinPieces } from './geom2d'

export interface LegResult {
  points: XY[]
  layer: string
  width: number
  /** The straight segment was clear (no search needed). */
  straight: boolean
}

function dot(x: number, y: number, layer: string, net: string, k: number): WorldPad {
  const r = 0.01
  return { ref: `_leg${k}`, pin: '1', center: { x, y }, outline: [{ x: x - r, y: y - r }, { x: x + r, y: y - r }, { x: x + r, y: y + r }, { x: x - r, y: y + r }], layers: [layer], net }
}

/**
 * What a track of net and width sitting at q on layer would come too close to: the nearest
 * other-net copper, pad, hole, keep-out or the board edge, by name. Undefined when q is clear.
 */
export function blockerAt(pcb: Pcb, b: ResolvedBoard, net: string, layer: string, q: XY, width?: number): string | undefined {
  const def = b.classes.get('default')!
  const cls = b.netClass.get(net) ?? def
  const half = (width ?? routingClass(b, cls).track) / 2
  const clr = (other?: string) => Math.max(cls.clearance, (other ? b.netClass.get(other)?.clearance : undefined) ?? def.clearance, pairGap(b, net, other, layer))
  const found: { d: number; what: string }[] = []
  if (!insidePoly(q, b.outline)) return 'outside the board'
  for (const p of b.pads) {
    if (p.net === net || !p.layers.includes(layer)) continue
    const d = insidePoly(q, p.outline) ? 0 : distSegEdges(q, q, p.outline)
    if (d < half + clr(p.net)) found.push({ d, what: `pad ${p.ref}.${p.pin}${p.net ? ` (${p.net})` : ''}` })
  }
  pcb.tracks.forEach((t, i) => {
    if (t.net === net || t.layer !== layer) return
    for (let k = 1; k < t.points.length; k++) {
      const d = distPS(q, t.points[k - 1], t.points[k]) - t.width / 2
      if (d < half + clr(t.net)) found.push({ d, what: `track ${i + 1} (${t.net})` })
    }
  })
  pcb.vias.forEach((v, i) => {
    if (v.net === net || (v.span && !viaLayers(v, b.layers).includes(layer as never))) return
    const d = Math.hypot(q[0] - v.at[0], q[1] - v.at[1]) - v.diameter / 2
    if (d < half + clr(v.net)) found.push({ d, what: `via ${i + 1} (${v.net})` })
  })
  for (const h of b.holes) {
    const d = Math.hypot(q[0] - h.at.x, q[1] - h.at.y) - h.d / 2
    if (d < half + 0.25) found.push({ d, what: `the hole at [${h.at.x.toFixed(2)}, ${h.at.y.toFixed(2)}]` })
  }
  for (const k of b.keepouts) if (k.forbid.has('tracks') && k.layers.includes(layer as never) && (insidePoly(q, k.polygon) || distSegEdges(q, q, k.polygon) < half)) found.push({ d: 0, what: `keepout ${k.name}` })
  found.sort((x, y) => x.d - y.d)
  return found.length ? found.slice(0, 2).map((f) => f.what).join(' and ') : undefined
}

/**
 * A route for net from a to c on layer: straight if that is clear, else the
 * grid search, cleaned to 0/45/90°. Undefined when there is no way through.
 */
export function routeLeg(pcb: Pcb, b: ResolvedBoard, net: string, layer: string, a: XY, c: XY, width?: number, budget = 4000): LegResult | undefined {
  const cls = b.netClass.get(net) ?? b.classes.get('default')!
  const w = width ?? routingClass(b, cls).track
  const ok = clearance(b, pcb.tracks, pcb.vias)
  if (ok(net, layer, w, a, c)) return { points: [a, c], layer, width: w, straight: true }
  // Route only between the two ends: the net's own pads stay its copper (free to cross), but are
  // not targets, so they get a twin net name of the same class; the ends are the net's only pads.
  // A pad of the net under an end is that end itself.
  const under = (q: XY) => b.pads.find((p) => p.net === net && p.layers.includes(layer) && insidePoly(q, p.outline))
  const [pa, pc] = [under(a), under(c)]
  const twin = `${net}\u0000own`
  const pads = b.pads.map((p) => (p.net === net && p !== pa && p !== pc ? { ...p, net: twin } : p))
  if (!pa) pads.push(dot(a[0], a[1], layer, net, 0))
  if (!pc) pads.push(dot(c[0], c[1], layer, net, 1))
  const board: ResolvedBoard = { ...b, pads, netClass: new Map(b.netClass) }
  board.netClass.set(twin, cls)
  // The twin pads are the net's copper: keep them in the netlist so they block only other nets.
  const sub: Pcb = { ...pcb, nets: [...pcb.nets, { name: twin, pins: [] }] }
  const r = routeBoard(sub, board, { only: new Set([net]), budget, iterations: 1 })
  if (r.unrouted.length || r.vias.length) return undefined
  const legs = r.tracks.filter((t) => t.net === net && t.layer === layer)
  if (!legs.length) return undefined
  // Join the pieces from a to c, then clean them up like the autorouter.
  const pts = joinPieces(legs, a, 0.15)
  if (!pts) return undefined
  pts[0] = a
  pts[pts.length - 1] = c
  const tidy = octilinear(pts, (p, q) => ok(net, layer, w, p, q))
  return { points: tidy, layer, width: w, straight: false }
}

