// Laying parts on a 3D printer's bed: which way down each part prints best,
// and which plate it goes on. Pure geometry on triangles; the design itself
// does not change (arrange does that).

import type { TriMesh } from './model-files'
import { type V3, cross3, dot3, len3, norm3, round } from './vec3'

export type Quat = [number, number, number, number]

/**
 * Usable build volumes (width, depth, height in mm) from the makers' data sheets.
 * Two-nozzle printers: what one nozzle reaches, and the smaller space both reach.
 * Designs store these names: add new ones, do not rename.
 */
export const PRINTERS: Record<string, [number, number, number]> = {
  'Bambu A1 mini': [180, 180, 180],
  'Bambu A1': [256, 256, 256],
  'Bambu P1S / P1P': [256, 256, 256],
  'Bambu X1 Carbon': [256, 256, 256],
  'Bambu A2L': [330, 320, 325],
  'Bambu P2S': [256, 256, 256],
  'Bambu P3C': [256, 256, 260],
  'Bambu X2D': [256, 256, 260],
  'Bambu X2D (both nozzles)': [235.5, 256, 256],
  'Bambu H2S': [340, 320, 340],
  'Bambu H2D': [325, 320, 325],
  'Bambu H2D (both nozzles)': [300, 320, 320],
  'Bambu H2C': [325, 320, 320],
  'Bambu H2C (both nozzles)': [300, 320, 320],
  'Bambu H3C': [330, 320, 325],
  'Prusa MINI+': [180, 180, 180],
  'Prusa MK4S': [250, 210, 220],
  'Prusa CORE One': [250, 220, 270],
  'Prusa CORE One+': [250, 220, 270],
  'Prusa CORE One L': [300, 300, 330],
  'Prusa XL': [360, 360, 360],
  'Creality Ender-3 V3 SE': [220, 220, 250],
  'Creality K1': [220, 220, 250],
  'Creality K1 Max': [300, 300, 300],
  'Creality K2': [260, 260, 260],
  'Creality K2 Pro': [300, 300, 300],
  'Creality K2 Plus': [350, 350, 350],
  'Elegoo Neptune 4': [225, 225, 265],
  'Elegoo Centauri Carbon': [256, 256, 256],
  'Elegoo Centauri Carbon 2': [256, 256, 256],
  'Anycubic Kobra S1': [250, 250, 250],
  'Anycubic Kobra S1 Max': [350, 350, 350],
  'Snapmaker U1': [270, 270, 270],
}
export const DEFAULT_PRINTER = 'Bambu A1'

export interface PrintItem {
  name: string
  /** Bodies printed as one object (a shell with the clear window in it). */
  bodies: string[]
  mesh: Pick<TriMesh, 'positions' | 'triangles'>
  /** Model direction that faces the bed; picked when left out. */
  down?: V3
}

export interface PrintPlacement {
  item: string
  bodies: string[]
  plate: number
  /** Turn, then move: model → plate, with the plate's front left corner at the origin. */
  q: Quat
  t: V3
  /** Size on the bed. */
  size: V3
  /** Model direction that faces the bed. */
  down: V3
  /** Area on the bed, and area steeper than 45° that needs support, mm². */
  contact: number
  overhang: number
}

export interface PrintPlan {
  bed: V3
  plates: number
  placements: PrintPlacement[]
  too_big: { item: string; size: V3 }[]
}

export function qmul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a
  const [bx, by, bz, bw] = b
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]
}

export function qrot(q: Quat, v: V3): V3 {
  const u: V3 = [q[0], q[1], q[2]]
  const t = cross3(u, v)
  const s = cross3(u, [t[0] + q[3] * v[0], t[1] + q[3] * v[1], t[2] + q[3] * v[2]])
  return [v[0] + 2 * s[0], v[1] + 2 * s[1], v[2] + 2 * s[2]]
}

const zTurn = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)]

/** The shortest turn that brings unit vector d onto -Z. */
function turnDown(d: V3): Quat {
  const w = 1 - d[2]
  if (w < 1e-9) return [1, 0, 0, 0]
  const c = cross3(d, [0, 0, -1])
  const n = Math.hypot(c[0], c[1], c[2], w)
  return [c[0] / n, c[1] / n, c[2] / n, w / n]
}

interface Tris {
  n: V3[]
  area: number[]
  /** Corner positions, 9 per triangle. */
  p: Float32Array
}

function triangles(m: PrintItem['mesh']): Tris {
  const count = m.triangles.length / 3
  const out: Tris = { n: [], area: [], p: new Float32Array(count * 9) }
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) out.p[i * 9 + k * 3 + c] = m.positions[m.triangles[i * 3 + k] * 3 + c]
    const o = i * 9
    const p = out.p
    const x = cross3([p[o + 3] - p[o], p[o + 4] - p[o + 1], p[o + 5] - p[o + 2]], [p[o + 6] - p[o], p[o + 7] - p[o + 1], p[o + 8] - p[o + 2]])
    const l = len3(x)
    out.n.push(l > 0 ? [x[0] / l, x[1] / l, x[2] / l] : [0, 0, 0])
    out.area.push(l / 2)
  }
  return out
}

/** How the part prints with direction d down: bed contact, area needing support, height. */
function rate(t: Tris, d: V3): { contact: number; overhang: number; height: number } {
  let [lo, hi] = [Infinity, -Infinity]
  for (let i = 0; i < t.p.length; i += 3) {
    const h = t.p[i] * d[0] + t.p[i + 1] * d[1] + t.p[i + 2] * d[2]
    lo = Math.min(lo, h)
    hi = Math.max(hi, h)
  }
  let [contact, overhang] = [0, 0]
  for (let i = 0; i < t.n.length; i++) {
    const c = dot3(t.n[i], d)
    if (c < 0.7072) continue
    const o = i * 9
    const h = (dot3([t.p[o], t.p[o + 1], t.p[o + 2]], d) + dot3([t.p[o + 3], t.p[o + 4], t.p[o + 5]], d) + dot3([t.p[o + 6], t.p[o + 7], t.p[o + 8]], d)) / 3
    if (hi - h < 0.05) contact += t.area[i]
    else overhang += t.area[i]
  }
  return { contact, overhang, height: hi - lo }
}

/** The direction to print down: least support, then a wide foot, then low. As modelled when that is about as good. */
export function bestDown(mesh: PrintItem['mesh']): V3 {
  const t = triangles(mesh)
  const byNormal = new Map<string, { n: V3; area: number }>()
  for (let i = 0; i < t.n.length; i++) {
    if (!t.area[i]) continue
    const k = t.n[i].map((v) => Math.round(v * 50)).join()
    const g = byNormal.get(k)
    if (g) g.area += t.area[i]
    else byNormal.set(k, { n: t.n[i], area: t.area[i] })
  }
  const total = t.area.reduce((s, a) => s + a, 0) || 1
  const size = Math.sqrt(total)
  const score = (d: V3) => {
    const r = rate(t, d)
    // A part standing on an edge or a point falls over whatever else is good about it.
    return r.overhang / total - (0.5 * r.contact) / total + (0.1 * r.height) / size + (r.contact < total * 0.005 ? 1 : 0)
  }
  const asIs: V3 = [0, 0, -1]
  let best = { d: asIs, s: score(asIs) - 0.03 }
  for (const g of [...byNormal.values()].sort((a, b) => b.area - a.area).slice(0, 12)) {
    const s = score(g.n)
    if (s < best.s - 1e-6) best = { d: g.n, s }
  }
  return best.d
}

/** Convex hull (counter-clockwise). */
export function hull2(points: [number, number][]): [number, number][] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (p.length < 3) return p
  const half = (list: [number, number][]) => {
    const h: [number, number][] = []
    for (const q of list) {
      while (h.length > 1 && (h[h.length - 1][0] - h[h.length - 2][0]) * (q[1] - h[h.length - 2][1]) - (h[h.length - 1][1] - h[h.length - 2][1]) * (q[0] - h[h.length - 2][0]) <= 0) h.pop()
      h.push(q)
    }
    h.pop()
    return h
  }
  return [...half(p), ...half([...p].reverse())]
}

/** The smallest rectangle around points: the turn (radians) that squares it up, and its size with the long side first. */
export function minRect(points: [number, number][]): { angle: number; length: number; width: number } {
  const h = hull2(points)
  let best = { angle: 0, length: Infinity, width: Infinity, area: Infinity }
  const angles = [0, ...h.map((a, i) => { const b = h[(i + 1) % h.length]; return -Math.atan2(b[1] - a[1], b[0] - a[0]) })]
  for (const a of angles) {
    const [c, s] = [Math.cos(a), Math.sin(a)]
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity]
    for (const [x, y] of h) {
      const u = x * c - y * s
      const v = x * s + y * c
      x0 = Math.min(x0, u)
      x1 = Math.max(x1, u)
      y0 = Math.min(y0, v)
      y1 = Math.max(y1, v)
    }
    const [w, d] = [x1 - x0, y1 - y0]
    // A turn must win clearly, so square parts stay as they are.
    if (w * d < best.area * 0.999 - 1e-9) best = { angle: a, length: Math.max(w, d), width: Math.min(w, d), area: w * d }
  }
  return { angle: best.angle, length: best.length, width: best.width }
}

export function planPrint(items: PrintItem[], bed: V3, opts: { gap?: number; margin?: number } = {}): PrintPlan {
  const gap = opts.gap ?? 5
  const margin = opts.margin ?? 5
  const [W, D] = [bed[0] - 2 * margin, bed[1] - 2 * margin]
  const ready = items.map((it) => {
    const down = it.down ? norm3(it.down) : bestDown(it.mesh)
    const base = turnDown(down)
    const flat: [number, number][] = []
    const p = it.mesh.positions
    for (let i = 0; i < p.length; i += 3) {
      const v = qrot(base, [p[i], p[i + 1], p[i + 2]])
      flat.push([v[0], v[1]])
    }
    const q = qmul(zTurn(minRect(flat).angle), base)
    const r = rate(triangles(it.mesh), down)
    const boxed = (turn: Quat) => {
      const lo: V3 = [Infinity, Infinity, Infinity]
      const hi: V3 = [-Infinity, -Infinity, -Infinity]
      for (let i = 0; i < p.length; i += 3) {
        const v = qrot(turn, [p[i], p[i + 1], p[i + 2]])
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], v[k])
          hi[k] = Math.max(hi[k], v[k])
        }
      }
      return { q: turn, lo, size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]] as V3 }
    }
    const a = boxed(q)
    const b = boxed(qmul(zTurn(Math.PI / 2), q))
    const fits = (x: typeof a) => x.size[0] <= W + 1e-6 && x.size[1] <= D + 1e-6 && x.size[2] <= bed[2] + 1e-6
    // Wide side along the bed: rows stay shallow.
    const order = a.size[0] >= a.size[1] ? [a, b] : [b, a]
    return { it, down, r, pose: order.find(fits), size: order[0].size }
  })
  const too_big = ready.filter((x) => !x.pose).map((x) => ({ item: x.it.name, size: x.size.map((v) => round(v, 1)) as V3 }))
  const plates: { rows: { y: number; depth: number; x: number }[]; used: PrintPlacement[] }[] = []
  const place = (x: (typeof ready)[number]) => {
    const { size, lo, q } = x.pose!
    for (let i = 0; ; i++) {
      const pl = (plates[i] ??= { rows: [], used: [] })
      let row = pl.rows.find((r) => r.x + size[0] <= W + 1e-6 && size[1] <= r.depth + 1e-6)
      if (!row) {
        const last = pl.rows[pl.rows.length - 1]
        const y = last ? last.y + last.depth + gap : 0
        if (y + size[1] > D + 1e-6) continue
        pl.rows.push((row = { y, depth: size[1], x: 0 }))
      }
      pl.used.push({ item: x.it.name, bodies: x.it.bodies, plate: i, q, t: [row.x - lo[0], row.y - lo[1], -lo[2]], size: size.map((v) => round(v, 2)) as V3, down: x.down.map((v) => round(v, 4)) as V3, contact: round(x.r.contact, 1), overhang: round(x.r.overhang, 1) })
      row.x += size[0] + gap
      return
    }
  }
  for (const x of ready.filter((r) => r.pose).sort((a, b) => b.pose!.size[1] - a.pose!.size[1] || b.pose!.size[0] - a.pose!.size[0])) place(x)
  for (const pl of plates) {
    const w = Math.max(...pl.rows.map((r) => r.x - gap))
    const last = pl.rows[pl.rows.length - 1]
    const off = [(bed[0] - w) / 2, (bed[1] - last.y - last.depth) / 2]
    for (const u of pl.used) u.t = [round(u.t[0] + off[0], 4), round(u.t[1] + off[1], 4), round(u.t[2], 4)]
  }
  return { bed, plates: plates.length, placements: plates.flatMap((p) => p.used), too_big }
}

/** A mesh as it lies on its plate. */
export function placedMesh<T extends Pick<TriMesh, 'positions' | 'triangles'>>(m: T, p: Pick<PrintPlacement, 'q' | 't'>): T {
  const positions = new Float32Array(m.positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    const v = qrot(p.q, [m.positions[i], m.positions[i + 1], m.positions[i + 2]])
    for (let k = 0; k < 3; k++) positions[i + k] = v[k] + p.t[k]
  }
  return { ...m, positions }
}
