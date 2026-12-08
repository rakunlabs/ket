// Faces of a triangle mesh (imported STL / 3MF): the flat patch a person sees
// at a point (the triangles in one plane that join edge to edge), its size,
// area and normal, and the wall behind it (how far a ray into the material
// goes before it leaves). Plain math over positions and triangle indices.

import type { TriMesh } from './model-files'
import { type V3, cross3, dot3, sub3 } from './vec3'

export interface Facet {
  triangles: number
  normal: V3
  area: number
  /** Box of the patch (world). */
  size: V3
  bbox: [V3, V3]
  /** Material thickness behind the point, along -normal; absent when the ray never leaves (an open mesh). */
  wall?: number
}

const vtx = (P: Float32Array, i: number): V3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]

function triNormal(P: Float32Array, T: Uint32Array, k: number): V3 | undefined {
  const a = vtx(P, T[k * 3])
  const n = cross3(sub3(vtx(P, T[k * 3 + 1]), a), sub3(vtx(P, T[k * 3 + 2]), a))
  const l = Math.hypot(n[0], n[1], n[2])
  return l > 1e-12 ? [n[0] / l, n[1] / l, n[2] / l] : undefined
}

/** Is p (on the triangle's plane, within tol) inside triangle abc. */
function inside(p: V3, a: V3, b: V3, c: V3, n: V3, tol: number): boolean {
  const s = (u: V3, v: V3) => dot3(cross3(sub3(v, u), sub3(p, u)), n)
  return s(a, b) >= -tol && s(b, c) >= -tol && s(c, a) >= -tol
}

/** Möller–Trumbore: the distance along dir from o to triangle abc, or undefined. */
function rayHit(o: V3, dir: V3, a: V3, b: V3, c: V3): number | undefined {
  const e1 = sub3(b, a)
  const e2 = sub3(c, a)
  const h = cross3(dir, e2)
  const det = dot3(e1, h)
  if (Math.abs(det) < 1e-12) return undefined
  const f = 1 / det
  const s = sub3(o, a)
  const u = f * dot3(s, h)
  if (u < -1e-9 || u > 1 + 1e-9) return undefined
  const q = cross3(s, e1)
  const v = f * dot3(dir, q)
  if (v < -1e-9 || u + v > 1 + 1e-9) return undefined
  const t = f * dot3(e2, q)
  return t > 0 ? t : undefined
}

/** The flat patch of a mesh at point p (a picked point on its surface), or undefined when no triangle is there. */
export function facetAt(mesh: TriMesh, p: V3): Facet | undefined {
  const P = mesh.positions
  const T = mesh.triangles
  const nt = T.length / 3
  let best: { k: number; d: number } | undefined
  for (let k = 0; k < nt; k++) {
    const n = triNormal(P, T, k)
    if (!n) continue
    const a = vtx(P, T[k * 3])
    const d = Math.abs(dot3(sub3(p, a), n))
    if (d > 0.05 || (best && d >= best.d)) continue
    if (!inside(p, a, vtx(P, T[k * 3 + 1]), vtx(P, T[k * 3 + 2]), n, 1e-3)) continue
    best = { k, d }
  }
  if (!best) return undefined
  const n0 = triNormal(P, T, best.k)!
  const off = dot3(n0, vtx(P, T[best.k * 3]))

  // Triangles by vertex index, to grow over shared edges (the mesh is welded: shared corners share an index).
  const around = new Map<number, number[]>()
  for (let k = 0; k < nt; k++)
    for (let e = 0; e < 3; e++) {
      const v = T[k * 3 + e]
      const l = around.get(v)
      if (l) l.push(k)
      else around.set(v, [k])
    }
  const inPlane = (k: number) => {
    const n = triNormal(P, T, k)
    return !!n && dot3(n, n0) > 0.9999 && Math.abs(dot3(n0, vtx(P, T[k * 3])) - off) < 1e-3
  }
  const shares = (k: number, m: number) => {
    let c = 0
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (T[k * 3 + i] === T[m * 3 + j]) c++
    return c >= 2
  }
  const seen = new Set([best.k])
  const stack = [best.k]
  let area = 0
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  while (stack.length) {
    const k = stack.pop()!
    const [a, b, c] = [vtx(P, T[k * 3]), vtx(P, T[k * 3 + 1]), vtx(P, T[k * 3 + 2])]
    const cr = cross3(sub3(b, a), sub3(c, a))
    area += Math.hypot(cr[0], cr[1], cr[2]) / 2
    for (const v of [a, b, c]) for (let i = 0; i < 3; i++) (lo[i] = Math.min(lo[i], v[i])), (hi[i] = Math.max(hi[i], v[i]))
    for (let e = 0; e < 3; e++)
      for (const m of around.get(T[k * 3 + e]) ?? [])
        if (!seen.has(m) && shares(k, m) && inPlane(m)) {
          seen.add(m)
          stack.push(m)
        }
  }

  // The wall: from just inside the surface along -normal, the nearest triangle the ray meets.
  const dir: V3 = [-n0[0], -n0[1], -n0[2]]
  const eps = 1e-4
  const o: V3 = [p[0] + dir[0] * eps, p[1] + dir[1] * eps, p[2] + dir[2] * eps]
  let wall: number | undefined
  for (let k = 0; k < nt; k++) {
    if (seen.has(k)) continue
    const h = rayHit(o, dir, vtx(P, T[k * 3]), vtx(P, T[k * 3 + 1]), vtx(P, T[k * 3 + 2]))
    if (h !== undefined && (wall === undefined || h < wall)) wall = h
  }
  const r = (v: number) => Math.round(v * 1e4) / 1e4 + 0
  const r3 = (v: V3) => v.map(r) as V3
  return {
    triangles: seen.size,
    normal: r3(n0),
    area: r(area),
    size: r3([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]),
    bbox: [r3(lo), r3(hi)],
    ...(wall !== undefined ? { wall: r(wall + eps) } : {}),
  }
}
