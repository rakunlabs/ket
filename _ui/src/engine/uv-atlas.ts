// Atlas UVs for baking: every triangle gets a unique place in one 0..1
// texture. Triangles are grouped into charts (connected triangles whose
// normals stay within a cone of a seed's), each chart is projected onto the
// plane of its average normal (CAD faces are mostly flat or gently curved,
// so this stays close to isometric), charts are scaled by one texel density
// and packed on shelves with padding. Pure math; deterministic.

export interface Atlas {
  /** Vertices split at chart borders: positions, normals and atlas UVs per vertex. */
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint32Array
  charts: number
  /** Share of the 0..1 square the charts cover. */
  utilization: number
  /** Atlas units per model unit (one texel density for every chart). */
  scale: number
}

type V3 = [number, number, number]

function faceNormal(p: ArrayLike<number>, a: number, b: number, c: number): { n: V3; area: number } {
  const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2]
  const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2]
  const n: V3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
  const l = Math.hypot(n[0], n[1], n[2])
  return { n: l ? [n[0] / l, n[1] / l, n[2] / l] : [0, 0, 1], area: l / 2 }
}

/** A tangent frame (u, v) across a unit normal. */
function frame(n: V3): [V3, V3] {
  const a: V3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  let u: V3 = [a[1] * n[2] - a[2] * n[1], a[2] * n[0] - a[0] * n[2], a[0] * n[1] - a[1] * n[0]]
  const l = Math.hypot(u[0], u[1], u[2]) || 1
  u = [u[0] / l, u[1] / l, u[2] / l]
  const v: V3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]]
  return [u, v]
}

/**
 * Unwraps an indexed mesh. cone: how far (degrees) a chart's triangles may
 * turn from its seed. padding: gap between charts, in texels of a
 * resolution-sized texture.
 */
export function unwrap(positions: Float32Array, normals: Float32Array, indices: Uint32Array, opts: { cone?: number; padding?: number; resolution?: number } = {}): Atlas {
  const nt = indices.length / 3
  const cosCone = Math.cos(((opts.cone ?? 40) * Math.PI) / 180)
  const fn: V3[] = []
  const area: number[] = []
  for (let i = 0; i < nt; i++) {
    const f = faceNormal(positions, indices[i * 3], indices[i * 3 + 1], indices[i * 3 + 2])
    fn.push(f.n)
    area.push(f.area)
  }
  // Triangles sharing an edge (by vertex position, so split seams still join).
  const key = (v: number) => `${positions[v * 3].toFixed(5)},${positions[v * 3 + 1].toFixed(5)},${positions[v * 3 + 2].toFixed(5)}`
  const vid = new Map<string, number>()
  const pos = (v: number) => {
    const k = key(v)
    let id = vid.get(k)
    if (id === undefined) vid.set(k, (id = vid.size))
    return id
  }
  const corner = Array.from({ length: nt }, (_, i) => [pos(indices[i * 3]), pos(indices[i * 3 + 1]), pos(indices[i * 3 + 2])])
  const edges = new Map<string, number[]>()
  for (let i = 0; i < nt; i++)
    for (let k = 0; k < 3; k++) {
      const a = corner[i][k]
      const b = corner[i][(k + 1) % 3]
      const e = a < b ? `${a}:${b}` : `${b}:${a}`
      const l = edges.get(e)
      if (l) l.push(i)
      else edges.set(e, [i])
    }
  const neighbours = (i: number): number[] => {
    const out: number[] = []
    for (let k = 0; k < 3; k++) {
      const a = corner[i][k]
      const b = corner[i][(k + 1) % 3]
      for (const j of edges.get(a < b ? `${a}:${b}` : `${b}:${a}`) ?? []) if (j !== i) out.push(j)
    }
    return out
  }
  // Charts: flood from the largest unassigned triangle.
  const chartOf = new Int32Array(nt).fill(-1)
  const order = [...Array(nt).keys()].sort((a, b) => area[b] - area[a])
  const charts: { tris: number[]; n: V3 }[] = []
  for (const seed of order) {
    if (chartOf[seed] >= 0) continue
    const id = charts.length
    const n0 = fn[seed]
    const tris: number[] = []
    const stack = [seed]
    chartOf[seed] = id
    while (stack.length) {
      const t = stack.pop()!
      tris.push(t)
      for (const j of neighbours(t)) {
        if (chartOf[j] >= 0) continue
        const d = fn[j][0] * n0[0] + fn[j][1] * n0[1] + fn[j][2] * n0[2]
        if (d < cosCone) continue
        chartOf[j] = id
        stack.push(j)
      }
    }
    // Projection plane: the area-weighted mean normal.
    const m: V3 = [0, 0, 0]
    for (const t of tris) for (let d = 0; d < 3; d++) m[d] += fn[t][d] * area[t]
    const l = Math.hypot(m[0], m[1], m[2]) || 1
    charts.push({ tris, n: [m[0] / l, m[1] / l, m[2] / l] })
  }
  // Project each chart; split vertices per chart.
  const outP: number[] = []
  const outN: number[] = []
  const outUV: number[] = []
  const outI = new Uint32Array(indices.length)
  const rects: { w: number; h: number; chart: number; first: number; count: number }[] = []
  for (let c = 0; c < charts.length; c++) {
    const { tris, n } = charts[c]
    const [u, v] = frame(n)
    const made = new Map<number, number>()
    const first = outP.length / 3
    let ulo = Infinity, vlo = Infinity, uhi = -Infinity, vhi = -Infinity
    for (const t of tris)
      for (let k = 0; k < 3; k++) {
        const vi = indices[t * 3 + k]
        let id = made.get(vi)
        if (id === undefined) {
          id = outP.length / 3
          const x = positions[vi * 3], y = positions[vi * 3 + 1], z = positions[vi * 3 + 2]
          outP.push(x, y, z)
          outN.push(normals[vi * 3], normals[vi * 3 + 1], normals[vi * 3 + 2])
          const pu = x * u[0] + y * u[1] + z * u[2]
          const pv = x * v[0] + y * v[1] + z * v[2]
          outUV.push(pu, pv)
          ulo = Math.min(ulo, pu)
          uhi = Math.max(uhi, pu)
          vlo = Math.min(vlo, pv)
          vhi = Math.max(vhi, pv)
          made.set(vi, id)
        }
        outI[t * 3 + k] = id
      }
    for (let i = first; i < outP.length / 3; i++) {
      outUV[i * 2] -= ulo
      outUV[i * 2 + 1] -= vlo
    }
    rects.push({ w: uhi - ulo, h: vhi - vlo, chart: c, first, count: outP.length / 3 - first })
  }
  // Pack: shelves, tallest first; search the scale so they fit the unit square.
  const res = opts.resolution ?? 1024
  let padTex = opts.padding ?? 4
  const total = rects.reduce((s, r) => s + r.w * r.h, 0) || 1
  const pack = (scale: number): { x: number; y: number }[] | undefined => {
    const pad = padTex / res
    const sorted = [...rects.keys()].sort((a, b) => rects[b].h - rects[a].h)
    const at: { x: number; y: number }[] = new Array(rects.length)
    let x = pad
    let y = pad
    let shelf = 0
    for (const i of sorted) {
      const w = rects[i].w * scale
      const h = rects[i].h * scale
      if (w + 2 * pad > 1 || h + 2 * pad > 1) return undefined
      if (x + w + pad > 1) {
        x = pad
        y += shelf + pad
        shelf = 0
      }
      if (y + h + pad > 1) return undefined
      at[i] = { x, y }
      x += w + pad
      shelf = Math.max(shelf, h)
    }
    return at
  }
  // Many small charts: less padding between them, down to one texel; past that they cannot all fit.
  const tiny = 1e-3 / Math.sqrt(total)
  while (!pack(tiny) && padTex > 1) padTex = Math.max(1, padTex / 2)
  if (!pack(tiny)) throw new Error(`the mesh unwraps into ${rects.length} pieces, too many for a ${res} px texture; lower max_triangles (fewer, larger faces) or raise bake`)
  let lo = tiny
  let hi = 1 / Math.sqrt(total)
  let best = pack(lo)!
  let bestScale = lo
  // Grow until it no longer fits, then bisect.
  while (pack(hi)) hi *= 1.5
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    const p = pack(mid)
    if (p) {
      best = p
      bestScale = mid
      lo = mid
    } else hi = mid
  }
  const uvs = new Float32Array(outUV.length)
  for (const r of rects)
    for (let i = r.first; i < r.first + r.count; i++) {
      uvs[i * 2] = best[r.chart].x + outUV[i * 2] * bestScale
      uvs[i * 2 + 1] = best[r.chart].y + outUV[i * 2 + 1] * bestScale
    }
  return {
    positions: new Float32Array(outP),
    normals: new Float32Array(outN),
    uvs,
    indices: outI,
    charts: charts.length,
    utilization: total * bestScale * bestScale,
    scale: bestScale,
  }
}
