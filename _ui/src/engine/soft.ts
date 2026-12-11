// Soft bodies for Play and simulate: materials, the tetrahedral cage a body
// is simulated as (voxel cells split into six tetrahedra each, so neighbour
// cells share faces), and the barycentric embedding that moves the body's
// display mesh with the cage. Pure math: no GPU, no I/O. The solver is in
// soft-world.ts.

import type { SoftMaterial, SoftSpec } from './doc'
import type { V3 } from './vec3'

export interface SoftMaterialData {
  /** Young's modulus, MPa. */
  E: number
  nu: number
  /** g/cm³ */
  density: number
  note: string
}

export const SOFT_MATERIALS: Record<SoftMaterial, SoftMaterialData> = {
  tpu_95a: { E: 26, nu: 0.45, density: 1.21, note: 'printed TPU, Shore 95A' },
  tpu_85a: { E: 12, nu: 0.45, density: 1.2, note: 'printed TPU, Shore 85A' },
  rubber: { E: 3, nu: 0.47, density: 1.1, note: 'natural or EPDM rubber, about Shore 60A' },
  silicone: { E: 0.6, nu: 0.47, density: 1.08, note: 'cast silicone, about Shore 20-30A' },
  foam: { E: 0.05, nu: 0.25, density: 0.1, note: 'soft PU foam' },
  jelly: { E: 0.03, nu: 0.45, density: 1.0, note: 'gel' },
}

/** A soft body as the solver takes it. */
export interface SoftPlan {
  material: string
  /** Young's modulus, MPa. */
  E: number
  nu: number
  /** g/cm³ */
  density: number
  /** Cell size, mm (undefined: from the body's volume). */
  resolution?: number
  iterations: number
  /** Strain-rate damping, s. */
  damping: number
  /** Body the soft body is fastened to: its nodes touching that body move with it. */
  pin?: string
}

/** The plan of one soft body; density (g/cm³) from the physics body wins over the material's. */
export function softPlan(spec: SoftSpec & { pin?: string }, density: number | undefined, where: string): SoftPlan {
  const name = spec.material ?? (spec.E === undefined ? 'rubber' : 'custom')
  const base = name === 'custom' ? undefined : SOFT_MATERIALS[name as SoftMaterial]
  if (name !== 'custom' && !base) throw new Error(`${where}: unknown soft material "${name}"; use one of ${Object.keys(SOFT_MATERIALS).join(', ')}, or give E (MPa) and nu`)
  const E = spec.E ?? base!.E
  const nu = spec.nu ?? base?.nu ?? 0.45
  if (!(E > 0)) throw new Error(`${where}: E must be > 0 MPa`)
  if (!(nu > -0.9 && nu < 0.495)) throw new Error(`${where}: nu must be in -0.9..0.495 (rubber 0.47, TPU 0.45, foam 0.25); 0.5 locks the solver`)
  const iterations = spec.iterations ?? 10
  if (!(iterations >= 1 && iterations <= 30)) throw new Error(`${where}: iterations must be 1..30`)
  if (spec.resolution !== undefined && !(spec.resolution > 0)) throw new Error(`${where}: resolution must be > 0 mm`)
  return { material: name, E, nu, density: density ?? base?.density ?? 1.1, resolution: spec.resolution, iterations, damping: spec.damping ?? 0.01, ...(spec.pin ? { pin: spec.pin } : {}) }
}

export interface TetMesh {
  /** Node positions, mm. */
  positions: Float32Array
  /** Four node indices per tetrahedron, positive volume. */
  tets: Uint32Array
  /** Cell size along X, Y, Z, mm. */
  h: V3
  cells: number
  /** Volume of the cells, mm³. */
  volume: number
  /** Volume of the closed mesh it was made from, mm³. */
  meshVolume: number
  /** For the embedding: grid origin, size, and per cell the index of its first tet (-1 = empty). */
  grid: { origin: V3; n: V3; cellTet: Int32Array }
}

export const DEFAULT_CELLS = 400
export const MAX_CELLS = 6000

/** Signed volume of a closed triangle mesh, mm³. */
export function meshVolume(v: ArrayLike<number>, t: ArrayLike<number>): number {
  let s = 0
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3
    const b = t[i + 1] * 3
    const c = t[i + 2] * 3
    s += v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1]) - v[a + 1] * (v[b] * v[c + 2] - v[b + 2] * v[c]) + v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c])
  }
  return s / 6
}

// Kuhn split of a cube into six tetrahedra along the diagonal 0 → 7 (corner
// a = i + 2j + 4k). Every cube is split the same way, so shared faces match.
const KUHN = [
  [0, 1, 3, 7],
  [0, 1, 5, 7],
  [0, 2, 3, 7],
  [0, 2, 6, 7],
  [0, 4, 5, 7],
  [0, 4, 6, 7],
]

/**
 * The tetrahedral cage of a closed mesh: cells of size h whose centre lies
 * inside (by ray parity along Z per column), six tetrahedra per cell.
 */
export function tetMesh(m: { vertices: ArrayLike<number>; triangles: ArrayLike<number> }, opts: { resolution?: number; cells?: number; name?: string; inset?: number } = {}): TetMesh {
  const v = m.vertices
  const t = m.triangles
  const name = opts.name ? `"${opts.name}"` : 'the body'
  const vol = meshVolume(v, t)
  if (!(vol > 0)) throw new Error(`${name} has no inside (it is not a closed solid, or its faces point inward); a soft body needs a closed solid`)
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < v.length; i += 3)
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], v[i + d])
      hi[d] = Math.max(hi[d], v[i + d])
    }
  const target = opts.cells ?? DEFAULT_CELLS
  const thinnest = Math.min(...[0, 1, 2].map((d) => hi[d] - lo[d]))
  // By default cells stay under 2.5× the thinnest size, so a thin pad gets well-shaped cells.
  // The grid spans the body's box, set in by the contact gap so a body resting
  // on another does not start inside it; cells stretch a little per axis to fit.
  const inset = [0, 1, 2].map((d) => (hi[d] - lo[d] > 8 * (opts.inset ?? 0) ? opts.inset ?? 0 : 0))
  const gridOf = (h: number) => [0, 1, 2].map((d) => Math.max(1, Math.round((hi[d] - lo[d] - 2 * inset[d]) / h))) as V3
  const count = (g: V3) => g[0] * g[1] * g[2]
  let h0 = opts.resolution ?? Math.min(Math.cbrt(vol / target), thinnest / 1.2)
  // By default the grid itself stays under the limit (a wide thin plate has far more cells than vol / h³).
  if (opts.resolution === undefined) while (count(gridOf(h0)) > MAX_CELLS) h0 *= 1.1
  /** The resolution that brings a count of cells under the limit (fewer cells along each axis that has more than one). */
  const enough = (cells: number, g: V3) => round(h0 * (cells / MAX_CELLS) ** (1 / Math.max(1, g.filter((x) => x > 1).length)) * 1.05)
  if (count(gridOf(h0)) > 20 * MAX_CELLS) throw new Error(`soft resolution ${round(h0)} mm gives a ${gridOf(h0).join(' × ')} grid in ${name}; the limit is ${MAX_CELLS} cells: use soft.resolution ${enough(count(gridOf(h0)), gridOf(h0))} mm or more`)
  const n = gridOf(h0)
  const h = [0, 1, 2].map((d) => (hi[d] - lo[d] - 2 * inset[d]) / n[d]) as V3
  // Flat cells make flat tetrahedra, which the solver handles badly.
  if (Math.max(...h) > 3 * Math.min(...h)) {
    throw new Error(`${name} is ${round(thinnest)} mm thin, so ${round(h0)} mm cells come out flat (${h.map(round).join(' × ')} mm); give soft.resolution ${round(thinnest / 2)} mm or less, at least two cells across its thinnest part`)
  }
  const origin = [0, 1, 2].map((d) => lo[d] + inset[d]) as V3
  const [nx, ny, nz] = n
  const solid = new Uint8Array(nx * ny * nz)
  // Crossings per column; a tiny offset keeps the rays off mesh edges and vertices.
  const cols: number[][] = Array.from({ length: nx * ny }, () => [])
  const ex = h[0] * 1.37e-5
  const ey = h[1] * 2.91e-5
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3
    const b = t[i + 1] * 3
    const c = t[i + 2] * 3
    const x0 = Math.min(v[a], v[b], v[c])
    const x1 = Math.max(v[a], v[b], v[c])
    const y0 = Math.min(v[a + 1], v[b + 1], v[c + 1])
    const y1 = Math.max(v[a + 1], v[b + 1], v[c + 1])
    const i0 = Math.max(0, Math.ceil((x0 - origin[0]) / h[0] - 0.5))
    const i1 = Math.min(nx - 1, Math.floor((x1 - origin[0]) / h[0] - 0.5))
    const j0 = Math.max(0, Math.ceil((y0 - origin[1]) / h[1] - 0.5))
    const j1 = Math.min(ny - 1, Math.floor((y1 - origin[1]) / h[1] - 0.5))
    const d = (v[b] - v[a]) * (v[c + 1] - v[a + 1]) - (v[c] - v[a]) * (v[b + 1] - v[a + 1])
    if (Math.abs(d) < 1e-18) continue
    for (let j = j0; j <= j1; j++)
      for (let ii = i0; ii <= i1; ii++) {
        const x = origin[0] + (ii + 0.5) * h[0] + ex
        const y = origin[1] + (j + 0.5) * h[1] + ey
        const u = ((x - v[a]) * (v[c + 1] - v[a + 1]) - (v[c] - v[a]) * (y - v[a + 1])) / d
        const w = ((v[b] - v[a]) * (y - v[a + 1]) - (x - v[a]) * (v[b + 1] - v[a + 1])) / d
        if (u < 0 || w < 0 || u + w > 1) continue
        cols[ii + nx * j].push(v[a + 2] + u * (v[b + 2] - v[a + 2]) + w * (v[c + 2] - v[a + 2]))
      }
  }
  for (let j = 0; j < ny; j++)
    for (let ii = 0; ii < nx; ii++) {
      const zs = cols[ii + nx * j].sort((p, q) => p - q)
      for (let s = 0; s + 1 < zs.length; s += 2) {
        const k0 = Math.max(0, Math.ceil((zs[s] - origin[2]) / h[2] - 0.5))
        const k1 = Math.min(nz - 1, Math.floor((zs[s + 1] - origin[2]) / h[2] - 0.5))
        for (let k = k0; k <= k1; k++) solid[ii + nx * (j + ny * k)] = 1
      }
    }
  let cells = 0
  for (const s of solid) cells += s
  if (!cells) throw new Error(`no cell of ${round(h0)} mm fits inside ${name}: it is thinner than one cell; give soft.resolution under half its thinnest wall`)
  if (cells > MAX_CELLS) throw new Error(`soft resolution ${round(h0)} mm gives ${cells} cells in ${name}; the limit is ${MAX_CELLS}: use soft.resolution ${enough(cells, n)} mm or more`)

  const nodeOf = new Int32Array((nx + 1) * (ny + 1) * (nz + 1)).fill(-1)
  const pos: number[] = []
  const tets: number[] = []
  const cellTet = new Int32Array(nx * ny * nz).fill(-1)
  const node = (i: number, j: number, k: number) => {
    const g = i + (nx + 1) * (j + (ny + 1) * k)
    if (nodeOf[g] < 0) {
      nodeOf[g] = pos.length / 3
      pos.push(origin[0] + i * h[0], origin[1] + j * h[1], origin[2] + k * h[2])
    }
    return nodeOf[g]
  }
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const c = i + nx * (j + ny * k)
        if (!solid[c]) continue
        const corner = Array.from({ length: 8 }, (_, a) => node(i + (a & 1), j + ((a >> 1) & 1), k + ((a >> 2) & 1)))
        cellTet[c] = tets.length / 4
        for (const q of KUHN) {
          const tt = q.map((a) => corner[a])
          if (tetVolume(pos, tt[0], tt[1], tt[2], tt[3]) < 0) [tt[1], tt[2]] = [tt[2], tt[1]]
          tets.push(...tt)
        }
      }
  return { positions: new Float32Array(pos), tets: new Uint32Array(tets), h, cells, volume: cells * h[0] * h[1] * h[2], meshVolume: vol, grid: { origin, n, cellTet } }
}

function tetVolume(p: ArrayLike<number>, a: number, b: number, c: number, d: number): number {
  const ax = p[b * 3] - p[a * 3], ay = p[b * 3 + 1] - p[a * 3 + 1], az = p[b * 3 + 2] - p[a * 3 + 2]
  const bx = p[c * 3] - p[a * 3], by = p[c * 3 + 1] - p[a * 3 + 1], bz = p[c * 3 + 2] - p[a * 3 + 2]
  const cx = p[d * 3] - p[a * 3], cy = p[d * 3 + 1] - p[a * 3 + 1], cz = p[d * 3 + 2] - p[a * 3 + 2]
  return (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
}

/** Barycentric weights of p in tet (a, b, c, d). */
function barycentric(p: ArrayLike<number>, pos: ArrayLike<number>, tt: ArrayLike<number>, at: number): [number, number, number, number] {
  const a = tt[at] * 3
  const P = (i: number, d: number) => pos[tt[at + i] * 3 + d] - pos[a + d]
  const m = [P(1, 0), P(2, 0), P(3, 0), P(1, 1), P(2, 1), P(3, 1), P(1, 2), P(2, 2), P(3, 2)]
  const r = [p[0] - pos[a], p[1] - pos[a + 1], p[2] - pos[a + 2]]
  const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6])
  if (Math.abs(det) < 1e-30) return [1, 0, 0, 0]
  const x = (r[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (r[1] * m[8] - m[5] * r[2]) + m[2] * (r[1] * m[7] - m[4] * r[2])) / det
  const y = (m[0] * (r[1] * m[8] - m[5] * r[2]) - r[0] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * r[2] - r[1] * m[6])) / det
  const z = (m[0] * (m[4] * r[2] - r[1] * m[7]) - m[1] * (m[3] * r[2] - r[1] * m[6]) + r[0] * (m[3] * m[7] - m[4] * m[6])) / det
  return [1 - x - y - z, x, y, z]
}

export interface Embedding {
  /** Per display vertex: its tet. */
  tet: Uint32Array
  /** Per display vertex: four weights (they sum to 1; slightly negative outside the cage). */
  w: Float32Array
}

/**
 * Binds every display vertex to a tet of its cell (or of the nearest solid
 * cell, for vertices just outside the stair-stepped cage), so the display
 * mesh moves with the cage: p = Σ wᵢ·nodeᵢ.
 */
export function embed(mesh: TetMesh, vertices: ArrayLike<number>): Embedding {
  const { origin, n, cellTet } = mesh.grid
  const h = mesh.h
  const count = vertices.length / 3
  const tet = new Uint32Array(count)
  const w = new Float32Array(count * 4)
  const p: V3 = [0, 0, 0]
  const solidCells: number[] = []
  cellTet.forEach((t, c) => t >= 0 && solidCells.push(c))
  const cellCentre = (c: number): V3 => {
    const i = c % n[0]
    const j = Math.floor(c / n[0]) % n[1]
    const k = Math.floor(c / (n[0] * n[1]))
    return [origin[0] + (i + 0.5) * h[0], origin[1] + (j + 0.5) * h[1], origin[2] + (k + 0.5) * h[2]]
  }
  for (let vi = 0; vi < count; vi++) {
    p[0] = vertices[vi * 3]
    p[1] = vertices[vi * 3 + 1]
    p[2] = vertices[vi * 3 + 2]
    const ci = [0, 1, 2].map((d) => Math.min(n[d] - 1, Math.max(0, Math.floor((p[d] - origin[d]) / h[d]))))
    // The solid cell nearest to the vertex within two cells, else the nearest of all.
    let best = -1
    let bd = Infinity
    for (let r = 0; r <= 2 && best < 0; r++)
      for (let dk = -r; dk <= r; dk++)
        for (let dj = -r; dj <= r; dj++)
          for (let di = -r; di <= r; di++) {
            const i = ci[0] + di
            const j = ci[1] + dj
            const k = ci[2] + dk
            if (i < 0 || j < 0 || k < 0 || i >= n[0] || j >= n[1] || k >= n[2]) continue
            const c = i + n[0] * (j + n[1] * k)
            if (cellTet[c] < 0) continue
            const q = cellCentre(c)
            const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2
            if (d < bd) {
              bd = d
              best = c
            }
          }
    if (best < 0)
      for (const c of solidCells) {
        const q = cellCentre(c)
        const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2
        if (d < bd) {
          bd = d
          best = c
        }
      }
    // Of the cell's six tets, the one the vertex is most inside.
    let bt = 0
    let bw: [number, number, number, number] = [1, 0, 0, 0]
    let score = -Infinity
    for (let s = 0; s < 6; s++) {
      const ti = cellTet[best] + s
      const b = barycentric(p, mesh.positions, mesh.tets, ti * 4)
      const sc = Math.min(...b)
      if (sc > score) {
        score = sc
        bt = ti
        bw = b
      }
    }
    tet[vi] = bt
    w.set(bw, vi * 4)
  }
  return { tet, w }
}

/** Display vertices from cage node positions (same units as nodes). */
export function deform(e: Embedding, tets: Uint32Array, nodes: ArrayLike<number>, out: Float32Array, scale = 1): Float32Array {
  for (let vi = 0; vi < e.tet.length; vi++) {
    const t = e.tet[vi] * 4
    let x = 0
    let y = 0
    let z = 0
    for (let s = 0; s < 4; s++) {
      const n = tets[t + s] * 3
      const ww = e.w[vi * 4 + s]
      x += ww * nodes[n]
      y += ww * nodes[n + 1]
      z += ww * nodes[n + 2]
    }
    out[vi * 3] = x * scale
    out[vi * 3 + 1] = y * scale
    out[vi * 3 + 2] = z * scale
  }
  return out
}

/** Nodes of the cage within tol (mm) of a triangle mesh: where a soft body is fastened to another body. */
export function nodesNear(nodes: ArrayLike<number>, m: { vertices: ArrayLike<number>; triangles: ArrayLike<number> }, tol: number): number[] {
  const v = m.vertices
  const t = m.triangles
  const out: number[] = []
  const tol2 = tol * tol
  const boxes: number[] = []
  for (let i = 0; i < t.length; i += 3) {
    for (let d = 0; d < 3; d++) boxes.push(Math.min(v[t[i] * 3 + d], v[t[i + 1] * 3 + d], v[t[i + 2] * 3 + d]) - tol, Math.max(v[t[i] * 3 + d], v[t[i + 1] * 3 + d], v[t[i + 2] * 3 + d]) + tol)
  }
  for (let ni = 0; ni < nodes.length / 3; ni++) {
    const p: V3 = [nodes[ni * 3], nodes[ni * 3 + 1], nodes[ni * 3 + 2]]
    for (let i = 0, b = 0; i < t.length; i += 3, b += 6) {
      if (p[0] < boxes[b] || p[0] > boxes[b + 1] || p[1] < boxes[b + 2] || p[1] > boxes[b + 3] || p[2] < boxes[b + 4] || p[2] > boxes[b + 5]) continue
      const q = closestOnTri(p, [v[t[i] * 3], v[t[i] * 3 + 1], v[t[i] * 3 + 2]], [v[t[i + 1] * 3], v[t[i + 1] * 3 + 1], v[t[i + 1] * 3 + 2]], [v[t[i + 2] * 3], v[t[i + 2] * 3 + 1], v[t[i + 2] * 3 + 2]])
      if ((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2 <= tol2) {
        out.push(ni)
        break
      }
    }
  }
  return out
}

function closestOnTri(p: V3, a: V3, b: V3, c: V3): V3 {
  // Ericson, Real-Time Collision Detection 5.1.5.
  const sub = (x: V3, y: V3): V3 => [x[0] - y[0], x[1] - y[1], x[2] - y[2]]
  const dot = (x: V3, y: V3) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2]
  const add = (x: V3, y: V3, s: number): V3 => [x[0] + y[0] * s, x[1] + y[1] * s, x[2] + y[2] * s]
  const ab = sub(b, a)
  const ac = sub(c, a)
  const ap = sub(p, a)
  const d1 = dot(ab, ap)
  const d2 = dot(ac, ap)
  if (d1 <= 0 && d2 <= 0) return a
  const bp = sub(p, b)
  const d3 = dot(ab, bp)
  const d4 = dot(ac, bp)
  if (d3 >= 0 && d4 <= d3) return b
  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, ab, d1 / (d1 - d3))
  const cp = sub(p, c)
  const d5 = dot(ab, cp)
  const d6 = dot(ac, cp)
  if (d6 >= 0 && d5 <= d6) return c
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, ac, d2 / (d2 - d6))
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)))
  const denom = 1 / (va + vb + vc)
  return add(add(a, ab, vb * denom), ac, vc * denom)
}

const round = (x: number) => Math.round(x * 100) / 100
