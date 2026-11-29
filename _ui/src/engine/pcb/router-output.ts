// The autorouter's output (see router.ts): each net's grid paths as tracks
// with collinear runs merged, ends moved onto pad centres, and its vias.

import type { Track, Via } from '../doc'
import { type XY, insideXY } from './geom2d'
import type { Conn, Grid, NetRoute } from './router-grid'

/** Tracks and vias of the routed nets, in routing order. */
export function emitCopper(grid: Grid, order: Conn[], routes: Map<string, NetRoute>): { tracks: Track[]; vias: Via[] } {
  const { pitch, layerNames } = grid
  const tracks: Track[] = []
  const vias: Via[] = []
  const r3 = (v: number) => Math.round(v * 1000) / 1000
  for (const n of order) {
    const r = routes.get(n.net)
    if (!r) continue
    // Points where another branch of the net starts or ends: they must stay
    // on this track (and as corners, so the clean-up keeps them).
    const joints = new Set<string>()
    for (const p of r.paths) for (const e of [p.pts[0], p.pts[p.pts.length - 1]]) joints.add(`${p.layer}:${e[0]},${e[1]}`)
    for (const p of r.paths) {
      const keepPts = p.pts.filter((q, i) => i === 0 || i === p.pts.length - 1 || joints.has(`${p.layer}:${q[0]},${q[1]}`))
      // Merge collinear runs but keep the joints.
      const pts: XY[] = []
      let seg: XY[] = []
      for (const q of p.pts) {
        seg.push(q)
        if (keepPts.includes(q) && seg.length > 1) {
          const m = mergeCollinear(seg)
          pts.push(...(pts.length ? m.slice(1) : m))
          seg = [q]
        }
      }
      // A track is only moved onto a pad centre at an end that is not a joint.
      const isJoint = (q: XY) => joints.has(`${p.layer}:${q[0]},${q[1]}`) && r.paths.filter((o) => o.layer === p.layer && o.pts.some((x) => x[0] === q[0] && x[1] === q[1])).length > 1
      // Pad centres are off the grid: the straight run into a pad is moved
      // onto the pad's axis, and the track ends on its centre.
      const snapEnd = (at: number, next: number) => {
        const q = pts[at]
        if (isJoint(q)) return
        const pad = n.pads.find((pd) => insideXY(q[0], q[1], pd.outline) || Math.hypot(pd.center.x - q[0], pd.center.y - q[1]) < pitch * 0.75)
        if (!pad) return
        const c: XY = [pad.center.x, pad.center.y]
        if (Math.hypot(c[0] - q[0], c[1] - q[1]) < 1e-6) return
        const r = pts[next]
        const horiz = Math.abs(r[1] - q[1]) < 1e-9
        const vert = Math.abs(r[0] - q[0]) < 1e-9
        // Slide the last leg onto the pad's centre line when it runs straight
        // (the corridor was checked there), unless its other end is a joint.
        const slide = pts.length > 2 && !isJoint(r)
        if (horiz && slide) {
          pts[next] = [r[0], c[1]]
          pts[at] = c
        } else if (vert && slide) {
          pts[next] = [c[0], r[1]]
          pts[at] = c
        } else if ((horiz || vert) && !isJoint(r) && pts.length === 2) {
          pts[at] = c
          pts[next] = horiz ? [r[0], c[1]] : [c[0], r[1]]
        } else {
          // A short stub from the grid point into the pad centre.
          pts.splice(at === 0 ? 0 : pts.length, 0, c)
        }
      }
      snapEnd(pts.length - 1, pts.length - 2)
      snapEnd(0, 1)
      tracks.push({ net: n.net, layer: layerNames[p.layer] as Track['layer'], width: p.w, points: pts.map(([x, y]) => [r3(x), r3(y)] as XY) })
    }
    for (const v of r.vias) vias.push({ net: n.net, at: [r3(v[0]), r3(v[1])], drill: n.cls.via_drill, diameter: n.cls.via_diameter })
  }
  return { tracks, vias }
}

function mergeCollinear(pts: XY[]): XY[] {
  const out: XY[] = [pts[0]]
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1]
    const b = pts[i]
    const c = pts[i + 1]
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
    if (Math.abs(cr) > 1e-9) out.push(b)
  }
  out.push(pts[pts.length - 1])
  return out
}
