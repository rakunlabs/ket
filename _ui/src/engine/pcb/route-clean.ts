// Copper clean-up after routing (and in tidy_tracks), after freeRouting's
// "clean-up" and "optimizer" stages: vias that join nothing new go, dangling
// ends are cut back, a track hopping between two vias moves to the layer of
// its neighbours (both vias go), and tracks that meet end to end with
// nothing else there become one, so the octilinear pass can straighten
// across the joint. Every change keeps the pads of each net joined (an
// island count, the same rules as the ratsnest) and every moved piece is
// checked with the exact clearance test.

import { type LayerCount, type Track, type Via, copperLayersOf, viaLayers } from '../doc'
import type { WorldPad } from './geometry'
import { type XY, distPS, distSS, distSegEdges, insidePoly } from './geom2d'
import { endTouches } from './route-metrics'

/** Exact clearance test for a straight piece (autoroute.ts clearance()). */
export type ClearFn = (net: string, layer: string, width: number, a: XY, c: XY, skipTrack?: Track) => boolean

const EPS = 0.01
const near = (p: XY, q: XY) => Math.hypot(p[0] - q[0], p[1] - q[1]) < EPS

function padTouchesSeg(p: WorldPad, layer: string, a: XY, c: XY, w: number): boolean {
  if (!p.layers.includes(layer)) return false
  return insidePoly(a, p.outline) || insidePoly(c, p.outline) || distSegEdges(a, c, p.outline) <= w / 2 + EPS
}

/** Groups the pads of a net fall into through its tracks and vias (1 = fully joined). */
export function netIslands(net: string, tracks: Track[], vias: Via[], pads: WorldPad[], layers: LayerCount): number {
  const ps = pads.filter((p) => p.net === net)
  if (ps.length < 2) return ps.length
  const segs: { a: XY; c: XY; w: number; layer: string }[] = []
  for (const t of tracks) if (t.net === net) for (let i = 1; i < t.points.length; i++) segs.push({ a: t.points[i - 1], c: t.points[i], w: t.width, layer: t.layer })
  const vs = vias.filter((v) => v.net === net)
  const n = ps.length + segs.length + vs.length
  const parent = Array.from({ length: n }, (_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]]
    return i
  }
  const union = (i: number, j: number) => {
    parent[find(i)] = find(j)
  }
  const S = ps.length
  const V = S + segs.length
  for (let i = 0; i < ps.length; i++)
    for (let j = i + 1; j < ps.length; j++) if (ps[i].ref === ps[j].ref && ps[i].pin === ps[j].pin) union(i, j)
  for (let i = 0; i < ps.length; i++) for (let j = 0; j < segs.length; j++) if (padTouchesSeg(ps[i], segs[j].layer, segs[j].a, segs[j].c, segs[j].w)) union(i, S + j)
  for (let i = 0; i < segs.length; i++)
    for (let j = i + 1; j < segs.length; j++)
      if (segs[i].layer === segs[j].layer && distSS(segs[i].a, segs[i].c, segs[j].a, segs[j].c) <= (segs[i].w + segs[j].w) / 2 + EPS) union(S + i, S + j)
  vs.forEach((v, k) => {
    const vl = viaLayers(v, layers) as string[]
    segs.forEach((s, j) => {
      if (vl.includes(s.layer) && distPS(v.at, s.a, s.c) <= v.diameter / 2 + s.w / 2 + EPS) union(V + k, S + j)
    })
    ps.forEach((p, i) => {
      if (p.layers.some((l) => vl.includes(l)) && padTouchesSeg(p, p.layers.find((l) => vl.includes(l))!, v.at, v.at, v.diameter)) union(V + k, i)
    })
    vs.forEach((o, j) => {
      if (j > k && Math.hypot(o.at[0] - v.at[0], o.at[1] - v.at[1]) <= (o.diameter + v.diameter) / 2 + EPS) union(V + k, V + j)
    })
  })
  return new Set(ps.map((_, i) => find(i))).size
}

export interface CleanStats {
  vias: number
  stubs: number
  hops: number
  joined: number
}

/**
 * Cleans the copper of the routed nets in place of the given arrays (new
 * arrays are returned). fixed: copper that stays (other nets, existing
 * copper); only tracks/vias in the routed lists change. skipNets: nets
 * whose copper ends in a pour (their stubs and vias are wanted).
 */
export function cleanCopper(
  tracks: Track[],
  vias: Via[],
  fixed: { tracks: Track[]; vias: Via[] },
  pads: WorldPad[],
  layers: LayerCount,
  clearFor: (others: Track[], vias: Via[]) => ClearFn,
  skipNets: Set<string> = new Set(),
): { tracks: Track[]; vias: Via[]; stats: CleanStats } {
  let ts = tracks.map((t) => ({ ...t, points: [...t.points] as XY[] }))
  let vs = [...vias]
  const stats: CleanStats = { vias: 0, stubs: 0, hops: 0, joined: 0 }
  const nets = [...new Set([...ts.map((t) => t.net), ...vs.map((v) => v.net)])].filter((n) => !skipNets.has(n))
  const allTracks = () => [...fixed.tracks, ...ts]
  const allVias = () => [...fixed.vias, ...vs]
  const islands = (net: string) => netIslands(net, allTracks(), allVias(), pads, layers)

  for (const net of nets) {
    const base = islands(net)
    // A net that is not joined yet may hold copper laid toward the missing pins (by hand, or a
    // partial route): its ends and vias stay.
    const complete = base <= 1
    for (let round = 0; round < 4; round++) {
      let changed = false
      // Vias that join nothing the net needs.
      for (const v of complete ? vs.filter((x) => x.net === net) : []) {
        const without = vs.filter((x) => x !== v)
        if (netIslands(net, allTracks(), [...fixed.vias, ...without], pads, layers) <= base) {
          vs = without
          stats.vias++
          changed = true
        }
      }
      // Dangling ends (touching no pad, via or track of the net): cut back one segment at a time
      // while the end still dangles and the pads stay joined.
      for (const t of complete ? ts.filter((x) => x.net === net) : []) {
        for (const end of [0, 1]) {
          for (;;) {
            if (!ts.includes(t)) break
            const e = end === 0 ? t.points[0] : t.points[t.points.length - 1]
            if (endTouches(e, t, allTracks(), allVias(), pads, layers)) break
            const keep = t.points
            const cut = t.points.length <= 2 ? undefined : end === 0 ? t.points.slice(1) : t.points.slice(0, -1)
            if (cut) t.points = cut
            else ts = ts.filter((x) => x !== t)
            if (islands(net) <= base) {
              stats.stubs++
              changed = true
              continue
            }
            if (cut) t.points = keep
            else ts.push(t)
            break
          }
        }
      }
      // A track between two vias (or a via and a through-hole pad) on another layer than everything
      // else there: on the neighbours' layer both layer changes go.
      for (const t of ts.filter((x) => x.net === net)) {
        const ends = [t.points[0], t.points[t.points.length - 1]]
        const holders = ends.map((e) => vs.find((v) => v.net === net && near(v.at, e)) ?? pads.find((p) => p.net === net && p.layers.length > 1 && insidePoly(e, p.outline)))
        if (holders.some((h) => !h)) continue
        const own = t.layer
        for (const layer of copperLayersOf(layers)) {
          if (layer === own) continue
          if (holders.some((h) => (h as Via).at ? !(viaLayers(h as Via, layers) as string[]).includes(layer) : !(h as WorldPad).layers.includes(layer))) continue
          const clear = clearFor(allTracks(), allVias())
          if (!t.points.every((p, i) => i === 0 || clear(net, layer, t.width, t.points[i - 1], p, t))) continue
          t.layer = layer as Track['layer']
          const before = vs.length
          const left = vs.filter((v) => !(v.net === net && ends.some((e) => near(v.at, e)) && netIslands(net, allTracks(), [...fixed.vias, ...vs.filter((x) => x !== v)], pads, layers) <= base))
          if (left.length < before && netIslands(net, allTracks(), [...fixed.vias, ...left], pads, layers) <= base) {
            stats.vias += before - left.length
            stats.hops++
            vs = left
            changed = true
            break
          }
          t.layer = own as Track['layer']
        }
      }
      if (!changed) break
    }
  }
  // Tracks that meet end to end with nothing else at the joint become one.
  for (let again = true; again; ) {
    again = false
    outer: for (const t of ts) {
      for (const o of ts) {
        if (o === t || o.net !== t.net || o.layer !== t.layer || Math.abs(o.width - t.width) > 1e-9) continue
        const joint = jointOf(t.points, o.points)
        if (!joint) continue
        const at = joint.p
        if (vs.some((v) => v.net === t.net && near(v.at, at)) || fixed.vias.some((v) => v.net === t.net && near(v.at, at))) continue
        if (pads.some((p) => p.net === t.net && p.layers.includes(t.layer) && insidePoly(at, p.outline))) continue
        if (allTracks().some((x) => x !== t && x !== o && x.net === t.net && x.layer === t.layer && x.points.some((r, i) => i > 0 && distPS(at, x.points[i - 1], r) < EPS))) continue
        t.points = joint.points
        ts = ts.filter((x) => x !== o)
        stats.joined++
        again = true
        break outer
      }
    }
  }
  return { tracks: ts, vias: vs, stats }
}

/** Two polylines sharing an end: the joined polyline and the shared point. */
function jointOf(a: XY[], b: XY[]): { p: XY; points: XY[] } | undefined {
  const a0 = a[0]
  const a1 = a[a.length - 1]
  const b0 = b[0]
  const b1 = b[b.length - 1]
  if (near(a1, b0)) return { p: a1, points: [...a, ...b.slice(1)] }
  if (near(a1, b1)) return { p: a1, points: [...a, ...[...b].reverse().slice(1)] }
  if (near(a0, b1)) return { p: a0, points: [...b, ...a.slice(1)] }
  if (near(a0, b0)) return { p: a0, points: [...[...b].reverse(), ...a.slice(1)] }
  return undefined
}
