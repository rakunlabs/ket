// Compound box colliders for concave bodies (a table, a chair, a house):
// the body is cut on a grid whose lines are its own vertex coordinates
// (thinned to a cap per axis), so axis-aligned parts come out exact; cells
// whose centre is inside (ray parity along Z) are merged greedily into as
// few boxes as it takes. Pure math.

export interface Box3 {
  lo: [number, number, number]
  hi: [number, number, number]
}

/**
 * Grid lines along one axis: the planes that carry the most flat face area
 * across that axis (a tabletop's underside, a wall's inside), then the
 * ends; a curved body with few flat faces gets evenly spaced lines.
 */
function planes(v: ArrayLike<number>, t: ArrayLike<number>, d: number, lo: number, hi: number, cap: number): number[] {
  const tol = (hi - lo) * 1e-4 || 1e-9
  const area = new Map<number, number>()
  for (let k = 0; k < t.length; k += 3) {
    const a = t[k] * 3
    const b = t[k + 1] * 3
    const c = t[k + 2] * 3
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2]
    const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2]
    const n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx]
    const l = Math.hypot(n[0], n[1], n[2])
    if (!l || Math.abs(n[d]) < 0.999 * l) continue
    const key = Math.round(v[a + d] / tol)
    area.set(key, (area.get(key) ?? 0) + l / 2)
  }
  const picked = [...area].sort((x, y) => y[1] - x[1]).slice(0, cap).map(([k]) => k * tol)
  picked.push(lo, hi)
  if (picked.length < 6) for (let i = 1; i < cap / 2; i++) picked.push(lo + ((hi - lo) * i) / (cap / 2))
  return lines(picked, tol * 10, cap + 2)
}

/** Distinct values (within tol), thinned to at most cap by keeping evenly spaced ones and the ends. */
function lines(values: number[], tol: number, cap: number): number[] {
  const s = [...values].sort((a, b) => a - b)
  const u: number[] = []
  for (const v of s) if (!u.length || v - u[u.length - 1] > tol) u.push(v)
  if (u.length <= cap) return u
  const out: number[] = []
  for (let i = 0; i < cap; i++) out.push(u[Math.round((i * (u.length - 1)) / (cap - 1))])
  return out
}

/**
 * Boxes that fill a closed triangle mesh. cap bounds the grid lines per
 * axis (more: closer fit on curved parts, more boxes). Returns the boxes
 * and the filled volume, to compare with the body's.
 */
export function boxColliders(m: { positions: ArrayLike<number>; triangles: ArrayLike<number> }, cap = 24): { boxes: Box3[]; volume: number } {
  const v = m.positions
  const t = m.triangles
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < v.length; i += 3)
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], v[i + d])
      hi[d] = Math.max(hi[d], v[i + d])
    }
  const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1
  const g = [0, 1, 2].map((d) => planes(v, t, d, lo[d], hi[d], cap))
  const [gx, gy, gz] = g
  const nx = gx.length - 1
  const ny = gy.length - 1
  const nz = gz.length - 1
  if (nx < 1 || ny < 1 || nz < 1) return { boxes: [], volume: 0 }
  const solid = new Uint8Array(nx * ny * nz)
  // Z crossings of the column through each cell centre (off the exact centre so rays miss edges).
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = (gx[i] + gx[i + 1]) / 2 + size * 1.37e-6
      const y = (gy[j] + gy[j + 1]) / 2 + size * 2.91e-6
      const zs: number[] = []
      for (let k = 0; k < t.length; k += 3) {
        const a = t[k] * 3
        const b = t[k + 1] * 3
        const c = t[k + 2] * 3
        if (x < Math.min(v[a], v[b], v[c]) || x > Math.max(v[a], v[b], v[c]) || y < Math.min(v[a + 1], v[b + 1], v[c + 1]) || y > Math.max(v[a + 1], v[b + 1], v[c + 1])) continue
        const d = (v[b] - v[a]) * (v[c + 1] - v[a + 1]) - (v[c] - v[a]) * (v[b + 1] - v[a + 1])
        if (Math.abs(d) < 1e-18) continue
        const u = ((x - v[a]) * (v[c + 1] - v[a + 1]) - (v[c] - v[a]) * (y - v[a + 1])) / d
        const w = ((v[b] - v[a]) * (y - v[a + 1]) - (x - v[a]) * (v[b + 1] - v[a + 1])) / d
        if (u < 0 || w < 0 || u + w > 1) continue
        zs.push(v[a + 2] + u * (v[b + 2] - v[a + 2]) + w * (v[c + 2] - v[a + 2]))
      }
      zs.sort((p, q) => p - q)
      for (let k = 0; k < nz; k++) {
        const z = (gz[k] + gz[k + 1]) / 2
        let inside = false
        for (const zz of zs) {
          if (zz > z) break
          inside = !inside
        }
        if (inside) solid[i + nx * (j + ny * k)] = 1
      }
    }
  // Greedy merge: grow each unused solid cell along X, then Y, then Z.
  const used = new Uint8Array(solid.length)
  const at = (i: number, j: number, k: number) => i + nx * (j + ny * k)
  const free = (i: number, j: number, k: number) => solid[at(i, j, k)] === 1 && !used[at(i, j, k)]
  const boxes: Box3[] = []
  let volume = 0
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (!free(i, j, k)) continue
        let i1 = i
        while (i1 + 1 < nx && free(i1 + 1, j, k)) i1++
        let j1 = j
        grow: while (j1 + 1 < ny) {
          for (let ii = i; ii <= i1; ii++) if (!free(ii, j1 + 1, k)) break grow
          j1++
        }
        let k1 = k
        growz: while (k1 + 1 < nz) {
          for (let jj = j; jj <= j1; jj++) for (let ii = i; ii <= i1; ii++) if (!free(ii, jj, k1 + 1)) break growz
          k1++
        }
        for (let kk = k; kk <= k1; kk++) for (let jj = j; jj <= j1; jj++) for (let ii = i; ii <= i1; ii++) used[at(ii, jj, kk)] = 1
        const b: Box3 = { lo: [gx[i], gy[j], gz[k]], hi: [gx[i1 + 1], gy[j1 + 1], gz[k1 + 1]] }
        boxes.push(b)
        volume += (b.hi[0] - b.lo[0]) * (b.hi[1] - b.lo[1]) * (b.hi[2] - b.lo[2])
      }
  return { boxes: mergeBoxes(boxes), volume }
}

/** Joins boxes that share a whole face (the greedy pass leaves a leg cut where a fillet added a grid line). */
function mergeBoxes(boxes: Box3[]): Box3[] {
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-9
  let merged = true
  while (merged) {
    merged = false
    outer: for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]
        const b = boxes[j]
        for (let d = 0; d < 3; d++) {
          const o = [0, 1, 2].filter((x) => x !== d)
          if (!o.every((x) => same(a.lo[x], b.lo[x]) && same(a.hi[x], b.hi[x]))) continue
          if (!same(a.hi[d], b.lo[d]) && !same(b.hi[d], a.lo[d])) continue
          const lo = [...a.lo] as Box3['lo']
          const hi = [...a.hi] as Box3['hi']
          lo[d] = Math.min(a.lo[d], b.lo[d])
          hi[d] = Math.max(a.hi[d], b.hi[d])
          boxes[i] = { lo, hi }
          boxes.splice(j, 1)
          merged = true
          break outer
        }
      }
  }
  return boxes
}

/** A box as a closed triangle mesh (8 vertices, 12 triangles, outward). */
export function boxMesh(b: Box3): { positions: Float32Array; triangles: Uint32Array } {
  const p: number[] = []
  for (let a = 0; a < 8; a++) p.push(a & 1 ? b.hi[0] : b.lo[0], a & 2 ? b.hi[1] : b.lo[1], a & 4 ? b.hi[2] : b.lo[2])
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ]
  const t: number[] = []
  for (const [a, bb, c, d] of quads) t.push(a, bb, c, a, c, d)
  return { positions: new Float32Array(p), triangles: new Uint32Array(t) }
}
