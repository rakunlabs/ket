// Fan-out: a short stub and a via from each pin of a net down to its plane.

import { type CopperLayer, type Pcb, type Track, type Via, viaLayers } from '../doc'
import type { ResolvedBoard } from './board'
import type { WorldPad } from './geometry'
import { DEFAULT_CLASS } from './board'
import { JLCPCB, fabRules } from './drc'
import { distPS, distSS, distSegEdges, insidePoly, type XY } from './geom2d'
import type { ZoneFill } from './zones'
import { inRegion } from './poly'
import { routingClass, voltageGap } from './current'

/** JLCPCB drill to drill, edge to edge. */
const HOLE_TO_HOLE = JLCPCB.holeToHole
/** Copper to an unplated hole. */
const HOLE_TO_COPPER = 0.25

export interface FanoutPlan {
  /** Pin → its stub and via. */
  placed: { pin: string; track?: Track; via: Via }[]
  /** Pins that got nothing, and why. */
  skipped: { pin: string; why: string }[]
}

/**
 * For each pad of net (or of pins), the shortest stub that ends in a via which lands inside the
 * net's fill on some inner (or other) layer and keeps every clearance: other nets' pads, tracks
 * and vias on all layers the via goes through, drill spacing, holes and the board edge. Pours of
 * other nets refill around it.
 * Candidates are tried outward from the pad along its long axis first (out of a QFN row, between
 * BGA balls diagonally), so stubs stay short. Pads already joined to the fill are left alone.
 */
export function planFanout(pcb: Pcb, b: ResolvedBoard, fills: ZoneFill[], net: string, opts: { pins?: string[]; reach?: number; joined?: Set<string>; viaInPad?: boolean } = {}): FanoutPlan {
  const cls = routingClass(b, b.netClass.get(net) ?? DEFAULT_CLASS)
  const def = b.classes.get('default') ?? DEFAULT_CLASS
  let vr = cls.via_diameter / 2
  let drill = cls.via_drill / 2
  const reach = opts.reach ?? 1.6
  const plane = fills.filter((f) => f.net === net)
  const out: FanoutPlan = { placed: [], skipped: [] }
  if (!plane.length) return { placed: [], skipped: [{ pin: net, why: `${net} has no pour: add_zone for it on an inner layer first (a plane or a polygon of one)` }] }

  const pads = b.pads.filter((p) => p.net === net && (!opts.pins || opts.pins.includes(`${p.ref}.${p.pin}`)))
  if (opts.pins) for (const pin of opts.pins) if (!pads.some((p) => `${p.ref}.${p.pin}` === pin)) out.skipped.push({ pin, why: `not a pad of ${net}` })

  const edges: [XY, XY][] = []
  for (const poly of [b.outline, ...b.cutouts]) for (let i = 0; i < poly.length; i++) edges.push([[poly[i].x, poly[i].y], [poly[(i + 1) % poly.length].x, poly[(i + 1) % poly.length].y]])
  const edgeGap = Math.max(0.3, def.clearance)
  // As run_drc measures it: the larger class clearance, never under the fab minimum.
  const R = fabRules(pcb)
  const clr = (other?: string, layer?: string) => {
    const base = Math.max(cls.clearance, (other ? b.netClass.get(other)?.clearance : undefined) ?? def.clearance, R.minClearance)
    const ov = other ? b.netClass.get(other)?.voltage : undefined
    if (!cls.voltage && !ov) return base
    // Voltage spacing (IPC-2221): on the layer when known, else the strictest copper layer (a via is on all).
    const layers = layer ? [layer] : ['F.Cu', 'B.Cu', 'In1.Cu']
    return Math.max(base, ...layers.map((l) => voltageGap(cls.voltage, ov ?? 0, l, b.coated)))
  }
  const tracks: Track[] = [...pcb.tracks]
  const vias: Via[] = [...pcb.vias]
  // Pours of other nets are no obstacle: they are filled again around the new copper.

  /** The via fits on every layer at c. */
  const viaFits = (c: XY, ownPad?: WorldPad): string | undefined => {
    if (!insidePoly(c, b.outline) || b.cutouts.some((k) => insidePoly(c, k))) return 'off the board'
    for (const [e0, e1] of edges) if (distPS(c, e0, e1) < vr + edgeGap) return 'too close to the board edge'
    for (const h of b.holes) {
      const d = Math.hypot(c[0] - h.at.x, c[1] - h.at.y)
      if (d - h.d / 2 - drill < HOLE_TO_HOLE || d - h.d / 2 - vr < HOLE_TO_COPPER) return 'too close to a hole'
    }
    for (const p of b.pads) {
      if (p.drill && Math.hypot(c[0] - p.center.x, c[1] - p.center.y) - p.drill / 2 - drill < HOLE_TO_HOLE) return `too close to the drill of ${p.ref}.${p.pin}`
      if (p.net === net) {
        // No via in a pad of the net (solder wicks into an open via): just clear of it. A filled and
        // capped via-in-pad is allowed when asked, and only at the pad's own center (planned below).
        if (insidePoly(c, p.outline) && p !== ownPad) return `in pad ${p.ref}.${p.pin}`
        continue
      }
      if (insidePoly(c, p.outline) || distSegEdges(c, c, p.outline) < vr + clr(p.net)) return `too close to ${p.ref}.${p.pin}`
    }
    for (const v of vias) {
      const d = Math.hypot(c[0] - v.at[0], c[1] - v.at[1])
      if (d - drill - v.drill / 2 < R.holeToHole) return `too close to the via at [${v.at.map((x) => x.toFixed(2))}]`
      if (v.net !== net && d < vr + v.diameter / 2 + clr(v.net)) return `too close to a ${v.net} via`
    }
    for (const t of tracks) {
      if (t.net === net) continue
      for (let i = 1; i < t.points.length; i++) if (distPS(c, t.points[i - 1], t.points[i]) < vr + t.width / 2 + clr(t.net)) return `too close to a ${t.net} track on ${t.layer}`
    }
    for (const k of b.keepouts) if (k.forbid.has('vias') && (insidePoly(c, k.polygon) || distSegEdges(c, c, k.polygon) < vr)) return `in keepout ${k.name}`
    // It must land in the net's own fill somewhere, or it joins nothing.
    if (!plane.some((f) => f.regions.some((reg) => inRegion({ x: c[0], y: c[1] }, reg)))) return `not over the ${net} pour`
    return undefined
  }

  /** The stub from the pad centre to c fits on the pad's layer. */
  const stubFits = (layer: string, a: XY, c: XY, w: number): boolean => {
    for (const [e0, e1] of edges) if (distSS(a, c, e0, e1) < w / 2 + edgeGap) return false
    for (const p of b.pads) {
      if (p.net === net || !p.layers.includes(layer)) continue
      if (distSegEdges(a, c, p.outline) < w / 2 + clr(p.net, layer) - 1e-9) return false
    }
    for (const h of b.holes) if (distPS([h.at.x, h.at.y], a, c) < w / 2 + h.d / 2 + HOLE_TO_COPPER) return false
    for (const v of vias) if (v.net !== net && (!v.span || viaLayers(v, b.layers).includes(layer as never)) && distPS(v.at, a, c) < w / 2 + v.diameter / 2 + clr(v.net, layer)) return false
    for (const t of tracks) {
      if (t.net === net || t.layer !== layer) continue
      for (let i = 1; i < t.points.length; i++) if (distSS(a, c, t.points[i - 1], t.points[i]) < w / 2 + t.width / 2 + clr(t.net, layer) - 1e-9) return false
    }
    for (const k of b.keepouts) if (k.forbid.has('tracks') && k.layers.includes(layer as never) && distSegEdges(a, c, k.polygon) < w / 2) return false
    return true
  }

  for (const pad of pads) {
    const id = `${pad.ref}.${pad.pin}`
    if (opts.joined?.has(id)) continue
    const layer = pad.layers.find((l) => l === 'F.Cu' || l === 'B.Cu') ?? pad.layers[0]
    const a: XY = [pad.center.x, pad.center.y]
    // Directions: the pad's long axis first (out of a row), then the diagonals (between balls), then the rest.
    const o = pad.outline
    const e1 = o.length === 4 ? Math.hypot(o[1].x - o[0].x, o[1].y - o[0].y) : 0
    const e2 = o.length === 4 ? Math.hypot(o[2].x - o[1].x, o[2].y - o[1].y) : 0
    const axis = o.length === 4 && Math.abs(e1 - e2) > 0.05 ? (e1 > e2 ? Math.atan2(o[1].y - o[0].y, o[1].x - o[0].x) : Math.atan2(o[2].y - o[1].y, o[2].x - o[1].x)) : undefined
    const angles: number[] = []
    if (axis !== undefined) angles.push(axis, axis + Math.PI)
    for (let k = 0; k < 16; k++) angles.push(Math.PI / 4 + (k * Math.PI) / 8)
    // The class width where it fits, else the default width (a neck at a fine-pitch pad).
    const widths = [...new Set([cls.track, Math.min(cls.track, def.track)])]
    let best: { c: XY; d: number; width: number; knee?: XY } | undefined
    const whys = new Map<string, number>()
    for (let d = vr + 0.1; d <= reach + 1e-9 && !best; d += 0.05)
      for (const t of angles) {
        const c: XY = [Math.round((a[0] + Math.cos(t) * d) * 1000) / 1000, Math.round((a[1] + Math.sin(t) * d) * 1000) / 1000]
        const bad = viaFits(c)
        if (bad) {
          whys.set(bad, (whys.get(bad) ?? 0) + 1)
          continue
        }
        // Narrower than the class only where the class width would come within clearance of another
        // net's pad (a neck, which run_drc accepts); elsewhere the class width or nothing.
        const nearPad = (w: number) => b.pads.some((p) => p.net !== net && p.layers.includes(layer) && distSegEdges(a, c, p.outline) < w / 2 + clr(p.net, layer))
        const width = widths.find((w) => stubFits(layer, a, c, w) && (w >= cls.track - 1e-9 || nearPad(cls.track)))
        if (width === undefined) {
          const w = `no clear stub on ${layer}`
          whys.set(w, (whys.get(w) ?? 0) + 1)
          continue
        }
        best = { c, d, width }
        break
      }
    // A dogleg: straight out of the pad along its axis first (out of a QFN row, where the
    // neighbours leave no room for a via), then on at 45° or 90° to a free spot.
    if (!best && axis !== undefined)
      knees: for (const dir of [axis, axis + Math.PI])
        for (let k = 0.3; k <= reach - 0.3 + 1e-9; k += 0.1) {
          const knee: XY = [Math.round((a[0] + Math.cos(dir) * k) * 1000) / 1000, Math.round((a[1] + Math.sin(dir) * k) * 1000) / 1000]
          const width = widths.find((w) => stubFits(layer, a, knee, w))
          if (width === undefined) break
          for (let d2 = vr + 0.05; d2 <= reach - k + 1e-9; d2 += 0.05)
            for (const turn of [Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, 0]) {
              const t = dir + turn
              const c: XY = [Math.round((knee[0] + Math.cos(t) * d2) * 1000) / 1000, Math.round((knee[1] + Math.sin(t) * d2) * 1000) / 1000]
              if (viaFits(c) || !stubFits(layer, knee, c, width)) continue
              best = { c, d: k + d2, width, knee }
              break knees
            }
        }
    if (!best && opts.viaInPad && pad.layers.length === 1 && !pad.drill) {
      // Via-in-pad: at the pad's center, no wider than the pad (the land keeps its size): the class
      // via if it fits, else the smallest the fab drills, with its minimum annular ring.
      const inPad = insidePoly(a, pad.outline) ? distSegEdges(a, a, pad.outline) : 0
      const dia = Math.min(cls.via_diameter, Math.floor(inPad * 2 * 1000 + 1e-6) / 1000)
      const dr = Math.max(R.minViaDrill, Math.round((dia - 2 * Math.max(R.minAnnular, 0.05)) * 1000) / 1000)
      let bad: string | undefined
      if (dia < R.minViaDiameter - 1e-9) bad = `pad ${id} is ${(inPad * 2).toFixed(2)} mm across, under the fab's ${R.minViaDiameter} mm smallest via`
      else if (dia - dr < 2 * R.minAnnular - 1e-9) bad = `a ${dia} mm via in pad ${id} leaves no annular ring`
      else {
        const [vr0, d0] = [vr, drill]
        ;[vr, drill] = [dia / 2, dr / 2]
        bad = viaFits(a, pad)
        ;[vr, drill] = [vr0, d0]
      }
      if (bad) whys.set(`via in pad: ${bad}`, 1)
      else {
        const via: Via = { net, at: a, drill: dr, diameter: dia, in_pad: true }
        vias.push(via)
        out.placed.push({ pin: id, via })
        continue
      }
    }
    if (!best) {
      // The reasons that stopped most candidates, most common first: what to move. A via-in-pad
      // that was asked for and refused says why first.
      const vip = [...whys.keys()].find((w) => w.startsWith('via in pad: '))
      const top = [...(vip ? [vip] : []), ...[...whys].filter(([w]) => w !== vip).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([w]) => w)]
      out.skipped.push({ pin: id, why: `no via within ${reach} mm: ${top.join(', ') || 'no room'}` })
      continue
    }
    const via: Via = { net, at: best.c, drill: cls.via_drill, diameter: cls.via_diameter }
    const track: Track = { net, layer: layer as CopperLayer, width: best.width, points: best.knee ? [a, best.knee, best.c] : [a, best.c] }
    vias.push(via)
    tracks.push(track)
    out.placed.push({ pin: id, track, via })
  }
  return out
}
