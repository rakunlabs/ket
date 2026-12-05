// Voxel FEA of a modelled body (the fea query and checks of kind fea): the
// body is sampled on a regular grid (an element is solid when its centre is
// inside, by slicing the manifold mesh per layer), supports and loads go on
// grid nodes near the B-rep faces the selectors pick, and fea.ts solves it.

import type { Face } from 'replicad'

import type { Expr, Selector } from '../doc'
import { num } from '../expr'
import { type FeaSystem, type VoxelGrid, assembleFEA, elementIndex, lowestMode, nodeCount, nodeIndex, nodePosition, stressField } from '../fea'
import { type Axis, drawFeaSlice, feaSlice, pictureAxis } from '../fea-draw'
import type { Kernel } from '../kernel'
import { ACROSS_LAYERS, beamMaterial } from '../strength'
import { vec } from './placement'
import { selectIndexed } from './selectors'
import { round } from './shapes'
import type { V3 } from './types'

export type FeaLoad =
  | { type: 'force'; face: Selector; force: [Expr, Expr, Expr] }
  | { type: 'pressure'; face: Selector; pressure: Expr }
  | { type: 'gravity'; g?: Expr; direction?: '-Z' | '+Z' | '-X' | '+X' | '-Y' | '+Y' }

export interface FeaCase {
  name: string
  loads: FeaLoad[]
  /** Supports for this case (default: the spec's fixed). */
  fixed?: Selector[]
}

export interface FeaCombination {
  name: string
  /** Case name → factor, e.g. { dead: 1.35, live: 1.5 }. */
  factors: Record<string, Expr>
}

export interface FeaView {
  axis?: Axis
  at?: Expr
  /** true: displacement scaled so the largest shows as about 8% of the part; a number: that scale. */
  deformed?: boolean | Expr
  /** Case or combination to draw (default: the governing one). */
  case?: string
}

export interface FeaSpec {
  target: string
  material: string | { E: Expr; yield: Expr; density?: Expr; nu?: Expr }
  /** Poisson's ratio override. */
  nu?: Expr
  fixed?: Selector[]
  loads?: FeaLoad[]
  /** Several load cases on one mesh (instead of loads). */
  cases?: FeaCase[]
  combinations?: FeaCombination[]
  /** Lowest natural frequency (lumped mass, needs density). */
  modal?: boolean
  min_frequency?: Expr
  /** fea query: return a stress picture (default true). */
  image?: boolean
  view?: FeaView
  /** Element size, mm (default: about max_elements elements). */
  resolution?: Expr
  max_elements?: number
  layers?: 'along' | 'across'
  min_safety?: Expr
  max_displacement?: Expr
}

const DEFAULT_ELEMENTS = 12_000
const HARD_LIMIT = 60_000
const AXIS: Record<string, V3> = { '+X': [1, 0, 0], '-X': [-1, 0, 0], '+Y': [0, 1, 0], '-Y': [0, -1, 0], '+Z': [0, 0, 1], '-Z': [0, 0, -1] }

type Ring = [number, number][]

/** Solid elements: centre inside the body, by an even-odd scanline over the cut at each element layer. */
function voxelize(k: Kernel, target: string, h: number): { grid: VoxelGrid; bodyVolume: number } {
  const m = k.meshOf(target)
  try {
    const [lo, hi] = m.bbox()
    const n = [0, 1, 2].map((d) => Math.max(1, Math.round((hi[d] - lo[d]) / h))) as [number, number, number]
    const hh = [0, 1, 2].map((d) => (hi[d] - lo[d]) / n[d]) as [number, number, number]
    const grid: VoxelGrid = { n, h: hh, origin: [lo[0], lo[1], lo[2]], solid: new Uint8Array(n[0] * n[1] * n[2]) }
    const xs: number[] = []
    for (let kz = 0; kz < n[2]; kz++) {
      const z = lo[2] + (kz + 0.5) * hh[2]
      const rings: Ring[] = m.section('Z', z).outlines
      if (!rings.length) continue
      for (let j = 0; j < n[1]; j++) {
        const y = lo[1] + (j + 0.5) * hh[1]
        xs.length = 0
        for (const r of rings)
          for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
            const [x0, y0] = r[b]
            const [x1, y1] = r[a]
            if (y0 > y !== y1 > y) xs.push(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0))
          }
        xs.sort((p, q) => p - q)
        for (let s = 0; s + 1 < xs.length; s += 2) {
          const i0 = Math.max(0, Math.ceil((xs[s] - lo[0]) / hh[0] - 0.5))
          const i1 = Math.min(n[0] - 1, Math.floor((xs[s + 1] - lo[0]) / hh[0] - 0.5))
          for (let i = i0; i <= i1; i++) grid.solid[elementIndex(grid, i, j, kz)] = 1
        }
      }
    }
    return { grid, bodyVolume: m.volume() }
  } finally {
    m.delete()
  }
}

/** Nodes of solid elements, and which of them lie on the voxel surface (touch an empty or outside element). */
function nodeFlags(g: VoxelGrid): { active: Uint8Array; surface: Uint8Array; solidAround: Uint8Array } {
  const NN = nodeCount(g)
  const solidAround = new Uint8Array(NN)
  const [nx, ny, nz] = g.n
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (!g.solid[elementIndex(g, i, j, k)]) continue
        for (let a = 0; a < 8; a++) solidAround[nodeIndex(g, i + (a & 1), j + ((a >> 1) & 1), k + ((a >> 2) & 1))]++
      }
  const active = new Uint8Array(NN)
  const surface = new Uint8Array(NN)
  for (let n = 0; n < NN; n++) {
    active[n] = solidAround[n] ? 1 : 0
    surface[n] = solidAround[n] > 0 && solidAround[n] < 8 ? 1 : 0
  }
  return { active, surface, solidAround }
}

interface Tri {
  a: V3
  b: V3
  c: V3
}

function faceTriangles(f: Face): Tri[] {
  const m = f.mesh({ tolerance: 0.05, angularTolerance: 0.2 })
  const v = m.vertices
  const out: Tri[] = []
  for (let t = 0; t < m.triangles.length; t += 3) {
    const p = (i: number): V3 => [v[3 * i], v[3 * i + 1], v[3 * i + 2]]
    out.push({ a: p(m.triangles[t]), b: p(m.triangles[t + 1]), c: p(m.triangles[t + 2]) })
  }
  return out
}

function closestOnTri(p: V3, t: Tri): V3 {
  // Ericson, Real-Time Collision Detection 5.1.5.
  const { a, b, c } = t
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

/** Picked B-rep faces of the target as triangles (mesh bodies: inBox or a >/< term on the box only). */
function pickedTriangles(k: Kernel, target: string, sel: Selector, what: string): Tri[][] {
  if (k.isMeshBody(target)) throw new Error(`${what}: "${target}" is a triangle mesh without B-rep faces; fea needs a B-rep body to pick faces (model the part, or import it as STEP)`)
  const s = k.shape(target)
  try {
    const { all, picked } = selectIndexed(s, sel, true, k.parameters, what)
    if (!picked.length) throw new Error(`${what}: the selector picks no face of "${target}"; check it with list_faces`)
    return picked.map((i) => faceTriangles(all[i] as Face))
  } finally {
    s.delete()
  }
}

/** Surface nodes within tol of any of the triangles. */
function nodesNear(g: VoxelGrid, surface: Uint8Array, tris: Tri[], tol: number): number[] {
  if (!tris.length) return []
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  for (const t of tris)
    for (const p of [t.a, t.b, t.c])
      for (let d = 0; d < 3; d++) {
        lo[d] = Math.min(lo[d], p[d] - tol)
        hi[d] = Math.max(hi[d], p[d] + tol)
      }
  const out: number[] = []
  const tol2 = tol * tol
  const box = (t: Tri) => [0, 1, 2].map((d) => [Math.min(t.a[d], t.b[d], t.c[d]) - tol, Math.max(t.a[d], t.b[d], t.c[d]) + tol])
  const boxes = tris.map(box)
  for (let n = 0; n < surface.length; n++) {
    if (!surface[n]) continue
    const p = nodePosition(g, n) as V3
    if (p[0] < lo[0] || p[1] < lo[1] || p[2] < lo[2] || p[0] > hi[0] || p[1] > hi[1] || p[2] > hi[2]) continue
    for (let t = 0; t < tris.length; t++) {
      const b = boxes[t]
      if (p[0] < b[0][0] || p[0] > b[0][1] || p[1] < b[1][0] || p[1] > b[1][1] || p[2] < b[2][0] || p[2] > b[2][1]) continue
      const q = closestOnTri(p, tris[t])
      if ((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2 <= tol2) {
        out.push(n)
        break
      }
    }
  }
  return out
}

const r3v = (v: ArrayLike<number>): V3 => [round(v[0], 2), round(v[1], 2), round(v[2], 2)]
const sig = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(4)) : v)

export interface FeaCaseResult {
  name: string
  /** For a combination: the factors applied to each case. */
  factors?: Record<string, number>
  ok: boolean
  applied_N: V3
  reaction_N: V3
  equilibrium_error_pct: number
  max_von_mises_MPa: number
  max_von_mises_at: V3
  max_von_mises_away_from_supports_and_loads_MPa?: number
  max_von_mises_away_from_supports_and_loads_at?: V3
  max_displacement_mm: number
  max_displacement_at: V3
  max_displacement_vector_mm: V3
  safety_factor: number
  hot_spots: { at: V3; von_mises_MPa: number }[]
  failures: string[]
}

export interface FeaReport extends Omit<FeaCaseResult, 'name' | 'factors'> {
  target: string
  mesh: { elements: number; nodes: number; element_size_mm: V3; grid: V3; voxel_volume_mm3: number; body_volume_mm3: number; volume_error_pct: number; thin_elements_pct: number }
  material: { name: string; E_GPa: number; nu: number; yield_MPa: number; yield_used_MPa: number; density?: number }
  /** With cases: the case or combination with the lowest safety factor; the top-level results are its. */
  governing_case?: string
  cases?: FeaCaseResult[]
  modal?: { frequency_Hz: number; mass_g: number; iterations: number; converged: boolean; supports: string }
  solver: { iterations: number; relative_residual: number; converged: boolean; ms: number }
  warnings: string[]
  notes: string[]
}

/** What the picture needs: the mesh and the fields of every case. */
interface FeaFields {
  grid: VoxelGrid
  fields: Map<string, { u: Float64Array; vm: Float64Array }>
  yieldMPa: number
}

interface Prepared {
  g: VoxelGrid
  h: number
  NN: number
  surface: Uint8Array
  solidAround: Uint8Array
  elements: number
  elVol: number
  bodyVolume: number
  volErr: number
  thinPct: number
  warnings: string[]
}

function prepareMesh(k: Kernel, spec: FeaSpec): Prepared {
  const p = k.parameters
  // Element size: about max_elements elements in the solid.
  const vol = (() => {
    const m = k.meshOf(spec.target)
    try {
      return m.volume()
    } finally {
      m.delete()
    }
  })()
  if (!(vol > 0)) throw new Error(`"${spec.target}" has no volume`)
  const target = Math.min(spec.max_elements ?? DEFAULT_ELEMENTS, HARD_LIMIT)
  let h = spec.resolution !== undefined ? num(spec.resolution, p, 'resolution') : Math.cbrt(vol / target)
  if (!(h > 0)) throw new Error('resolution must be > 0 mm')
  if (vol / h ** 3 > HARD_LIMIT * 1.2) throw new Error(`resolution ${h} mm gives about ${Math.round(vol / h ** 3)} elements; the limit is ${HARD_LIMIT}: use a larger resolution (at least ${sig(Math.cbrt(vol / HARD_LIMIT))} mm)`)
  const { grid: g, bodyVolume } = voxelize(k, spec.target, h)
  h = Math.max(...g.h)
  const NN = nodeCount(g)
  const { surface, solidAround } = nodeFlags(g)
  const elVol = g.h[0] * g.h[1] * g.h[2]
  let elements = 0
  for (const s of g.solid) elements += s
  if (!elements) throw new Error(`no element of the grid is inside "${spec.target}": the body is thinner than one element (${sig(h)} mm); give a smaller resolution`)
  const warnings: string[] = []
  // Thin regions: elements with a solid run of one element along some axis.
  let thin = 0
  const [nx, ny, nz] = g.n
  const solidAt = (i: number, j: number, kk: number) => i >= 0 && j >= 0 && kk >= 0 && i < nx && j < ny && kk < nz && g.solid[elementIndex(g, i, j, kk)] === 1
  for (let kk = 0; kk < nz; kk++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (!solidAt(i, j, kk)) continue
        if ((!solidAt(i - 1, j, kk) && !solidAt(i + 1, j, kk)) || (!solidAt(i, j - 1, kk) && !solidAt(i, j + 1, kk)) || (!solidAt(i, j, kk - 1) && !solidAt(i, j, kk + 1))) thin++
      }
  const thinPct = (100 * thin) / elements
  if (thinPct > 5)
    warnings.push(`${sig(thinPct)}% of the elements are the only one across a wall: thin walls are too stiff and their stress is unreliable with under 2 elements through the thickness; give a smaller resolution (≤ half the thinnest wall) or more max_elements`)
  const volErr = (100 * (elements * elVol - bodyVolume)) / bodyVolume
  if (Math.abs(volErr) > 10) warnings.push(`the voxel mesh has ${sig(volErr)}% of the body's volume: features smaller than an element (${sig(h)} mm) are lost or grown; use a smaller resolution`)
  return { g, h, NN, surface, solidAround, elements, elVol, bodyVolume, volErr, thinPct, warnings }
}

function supportsOf(k: Kernel, spec: FeaSpec, m: Prepared, selectors: Selector[], where: string): Uint8Array {
  const fixed = new Uint8Array(3 * m.NN)
  const tol = 0.75 * m.h
  selectors.forEach((sel, i) => {
    const what = `${where}[${i}]`
    const nodes = pickedTriangles(k, spec.target, sel, what).flatMap((t) => nodesNear(m.g, m.surface, t, tol))
    if (!nodes.length) throw new Error(`${what}: no mesh node lies on the picked face; the face may be smaller than an element (${sig(m.h)} mm): use a smaller resolution`)
    for (const n of nodes) fixed.fill(1, 3 * n, 3 * n + 3)
  })
  return fixed
}

function loadsOf(k: Kernel, spec: FeaSpec, m: Prepared, density: number | undefined, loads: FeaLoad[], fixed: Uint8Array, where: string) {
  const p = k.parameters
  const { g, NN, h, surface, solidAround, elVol } = m
  const tol = 0.75 * h
  const force = new Float64Array(3 * NN)
  const loadedNodes = new Uint8Array(NN)
  const applied: V3 = [0, 0, 0]
  const addForce = (n: number, f: V3) => {
    for (let d = 0; d < 3; d++) {
      force[3 * n + d] += f[d]
      applied[d] += f[d]
    }
  }
  loads.forEach((ld, li) => {
    const what = `${where}[${li}]`
    if (ld.type === 'gravity') {
      if (density === undefined) throw new Error(`${what}: gravity needs a density: use a catalogue material or give material.density (g/cm³)`)
      const gs = ld.g !== undefined ? num(ld.g, p, `${what}.g`) : 1
      const dir = AXIS[ld.direction ?? '-Z']
      // g/cm³ → kg/mm³ is × 1e-6; per node an eighth of each element around it.
      const w = density * 1e-6 * elVol * 9.81 * gs
      for (let n = 0; n < NN; n++) if (solidAround[n]) addForce(n, [(dir[0] * w * solidAround[n]) / 8, (dir[1] * w * solidAround[n]) / 8, (dir[2] * w * solidAround[n]) / 8])
      return
    }
    const faces = pickedTriangles(k, spec.target, ld.face, what)
    const tris = faces.flat()
    const nodes = [...new Set(faces.flatMap((t) => nodesNear(g, surface, t, tol)))]
    if (!nodes.length) throw new Error(`${what}: no mesh node lies on the picked face; use a smaller resolution`)
    for (const n of nodes) loadedNodes[n] = 1
    if (nodes.every((n) => fixed[3 * n])) throw new Error(`${what}: every node of the loaded face is also fixed; load a face away from the supports`)
    // The face is sampled finely (about h/4 apart) and each sample's area goes to the nearest loaded node, so the load follows the face's area.
    const loaded = new Set(nodes)
    const nearest = (c: V3) => {
      const i0 = Math.round((c[0] - g.origin[0]) / g.h[0])
      const j0 = Math.round((c[1] - g.origin[1]) / g.h[1])
      const k0 = Math.round((c[2] - g.origin[2]) / g.h[2])
      for (let r = 1; r <= 3; r++) {
        let best = -1
        let bd = Infinity
        for (let dk = -r; dk <= r; dk++)
          for (let dj = -r; dj <= r; dj++)
            for (let di = -r; di <= r; di++) {
              const i = i0 + di
              const j = j0 + dj
              const kk = k0 + dk
              if (i < 0 || j < 0 || kk < 0 || i > g.n[0] || j > g.n[1] || kk > g.n[2]) continue
              const n = nodeIndex(g, i, j, kk)
              if (!loaded.has(n)) continue
              const q = nodePosition(g, n)
              const d = (q[0] - c[0]) ** 2 + (q[1] - c[1]) ** 2 + (q[2] - c[2]) ** 2
              if (d < bd) {
                bd = d
                best = n
              }
            }
        if (best >= 0) return best
      }
      return nodes[0]
    }
    const samples = (t: Tri, total: V3, put: (n: number, f: V3) => void) => {
      const edge = Math.max(Math.hypot(t.b[0] - t.a[0], t.b[1] - t.a[1], t.b[2] - t.a[2]), Math.hypot(t.c[0] - t.a[0], t.c[1] - t.a[1], t.c[2] - t.a[2]), Math.hypot(t.c[0] - t.b[0], t.c[1] - t.b[1], t.c[2] - t.b[2]))
      const mm = Math.min(200, Math.max(1, Math.ceil(edge / (h / 4))))
      // mm² sub-triangles of equal area: centroids of the up and down cells.
      const w = 1 / (mm * mm)
      const at = (u: number, v: number): V3 => [0, 1, 2].map((d) => t.a[d] + u * (t.b[d] - t.a[d]) + v * (t.c[d] - t.a[d])) as V3
      for (let i = 0; i < mm; i++)
        for (let j = 0; i + j < mm; j++) {
          put(nearest(at((i + 1 / 3) / mm, (j + 1 / 3) / mm)), [total[0] * w, total[1] * w, total[2] * w])
          if (i + j < mm - 1) put(nearest(at((i + 2 / 3) / mm, (j + 2 / 3) / mm)), [total[0] * w, total[1] * w, total[2] * w])
        }
    }
    const area = (t: Tri): V3 => {
      const u = [t.b[0] - t.a[0], t.b[1] - t.a[1], t.b[2] - t.a[2]]
      const v = [t.c[0] - t.a[0], t.c[1] - t.a[1], t.c[2] - t.a[2]]
      return [(u[1] * v[2] - u[2] * v[1]) / 2, (u[2] * v[0] - u[0] * v[2]) / 2, (u[0] * v[1] - u[1] * v[0]) / 2]
    }
    if (ld.type === 'force') {
      const F = vec(ld.force, p, `${what}.force`)
      const A = tris.map((t) => Math.hypot(...area(t)))
      const total = A.reduce((s, a) => s + a, 0)
      if (!(total > 0)) throw new Error(`${what}: the picked face has no area`)
      tris.forEach((t, i) => samples(t, [(F[0] * A[i]) / total, (F[1] * A[i]) / total, (F[2] * A[i]) / total], addForce))
    } else {
      const pr = num(ld.pressure, p, `${what}.pressure`)
      // Face triangles wind with the outward normal: pressure pushes against it.
      tris.forEach((t) => {
        const a = area(t)
        samples(t, [-pr * a[0], -pr * a[1], -pr * a[2]], addForce)
      })
    }
  })
  return { force, applied, loadedNodes }
}

/** Nodes within two elements of a support or a loaded face, where clamp edges and lumped loads give mesh-dependent peaks. */
function nearSupports(g: VoxelGrid, fixed: Uint8Array, loadedNodes: Uint8Array): Uint8Array {
  const NN = nodeCount(g)
  const [nx, ny, nz] = g.n
  const near = new Uint8Array(NN)
  for (let n = 0; n < NN; n++) {
    if (!fixed[3 * n] && !loadedNodes[n]) continue
    const [x, y, z] = nodePosition(g, n)
    const i0 = Math.round((x - g.origin[0]) / g.h[0])
    const j0 = Math.round((y - g.origin[1]) / g.h[1])
    const k0 = Math.round((z - g.origin[2]) / g.h[2])
    for (let dk = -2; dk <= 2; dk++)
      for (let dj = -2; dj <= 2; dj++)
        for (let di = -2; di <= 2; di++) {
          const i = i0 + di
          const j = j0 + dj
          const kk = k0 + dk
          if (i >= 0 && j >= 0 && kk >= 0 && i <= nx && j <= ny && kk <= nz) near[nodeIndex(g, i, j, kk)] = 1
        }
  }
  return near
}

function summarize(name: string, g: VoxelGrid, u: Float64Array, vm: Float64Array, reactionV: Float64Array, applied: V3, near: Uint8Array, fy: number, h: number, minSafety: number, maxDisp: number | undefined, label: string): FeaCaseResult {
  const NN = nodeCount(g)
  const reaction: V3 = [0, 0, 0]
  for (let n = 0; n < NN; n++) for (let d = 0; d < 3; d++) reaction[d] += reactionV[3 * n + d]
  const appliedMag = Math.hypot(...applied)
  const eqErr = appliedMag > 0 ? (100 * Math.hypot(applied[0] + reaction[0], applied[1] + reaction[1], applied[2] + reaction[2])) / appliedMag : 0
  let vmMax = -1
  let vmAt = 0
  let vmFar = -1
  let vmFarAt = 0
  let uMax = -1
  let uAt = 0
  for (let n = 0; n < NN; n++) {
    const v = vm[n]
    if (Number.isNaN(v)) continue
    if (v > vmMax) {
      vmMax = v
      vmAt = n
    }
    if (!near[n] && v > vmFar) {
      vmFar = v
      vmFarAt = n
    }
    const d = Math.hypot(u[3 * n], u[3 * n + 1], u[3 * n + 2])
    if (d > uMax) {
      uMax = d
      uAt = n
    }
  }
  // Hot spots: the highest nodes, at least three elements apart.
  const order = [...vm.keys()].filter((n) => !Number.isNaN(vm[n])).sort((a, b) => vm[b] - vm[a])
  const hot: { at: V3; von_mises_MPa: number }[] = []
  const spread = 3 * h
  for (const n of order) {
    if (hot.length >= 5) break
    const at = nodePosition(g, n) as V3
    if (hot.some((s) => Math.hypot(s.at[0] - at[0], s.at[1] - at[1], s.at[2] - at[2]) < spread)) continue
    hot.push({ at: r3v(at), von_mises_MPa: sig(vm[n]) })
  }
  const safety = vmMax > 0 ? fy / vmMax : Infinity
  const failures: string[] = []
  if (safety < minSafety)
    failures.push(`${label}safety factor ${sig(safety)} is under ${minSafety} (von Mises ${sig(vmMax)} MPa at ${r3v(nodePosition(g, vmAt)).join(', ')}): add material along the load path there (a rib, a fillet at the inside corner, a thicker wall) or use a stronger material${vmFar >= 0 && vmFar < vmMax * 0.6 ? '; the peak sits at a support or loaded face, where a sharp clamp edge or a lumped load overstates it: check max_von_mises_away_from_supports_and_loads and a finer resolution' : ''}`)
  if (maxDisp !== undefined && uMax > maxDisp) failures.push(`${label}displacement ${sig(uMax)} mm is over ${maxDisp} mm: stiffen the part (deeper section along the load, ribs) or use a stiffer material`)
  return {
    name,
    ok: failures.length === 0,
    applied_N: r3v(applied),
    reaction_N: r3v(reaction),
    equilibrium_error_pct: sig(eqErr),
    max_von_mises_MPa: sig(vmMax),
    max_von_mises_at: r3v(nodePosition(g, vmAt)),
    ...(vmFar >= 0 ? { max_von_mises_away_from_supports_and_loads_MPa: sig(vmFar), max_von_mises_away_from_supports_and_loads_at: r3v(nodePosition(g, vmFarAt)) } : {}),
    max_displacement_mm: sig(uMax),
    max_displacement_at: r3v(nodePosition(g, uAt)),
    max_displacement_vector_mm: [sig(u[3 * uAt]), sig(u[3 * uAt + 1]), sig(u[3 * uAt + 2])],
    safety_factor: sig(safety),
    hot_spots: hot,
    failures,
  }
}

function analyse(k: Kernel, spec: FeaSpec): { report: FeaReport; fields: FeaFields } {
  const t0 = Date.now()
  const p = k.parameters
  if (spec.cases?.length && spec.loads?.length) throw new Error('give either loads (one load case) or cases (several), not both; put the loads into a case')
  const cases: FeaCase[] = spec.cases?.length ? spec.cases : spec.loads?.length ? [{ name: 'loads', loads: spec.loads }] : []
  if (!cases.length) throw new Error('loads is empty: give a force (N on a face), pressure (MPa on a face) or gravity load, or cases: [{ name, loads }]')
  if (!spec.cases?.length && !spec.fixed?.length) throw new Error('fixed is empty: give at least one face selector to hold the part (where it is screwed, clamped or rests), or the part floats away')
  const names = new Set<string>()
  for (const c of cases) {
    if (names.has(c.name)) throw new Error(`case "${c.name}" is given twice: name each load case once`)
    names.add(c.name)
    if (!c.loads?.length) throw new Error(`case "${c.name}" has no loads`)
    if (!c.fixed?.length && !spec.fixed?.length) throw new Error(`case "${c.name}" has no supports: give fixed (face selectors where the part is screwed, clamped or rests) on the spec or the case, or the part floats away`)
  }
  for (const cb of spec.combinations ?? []) {
    if (names.has(cb.name)) throw new Error(`combination "${cb.name}" has the name of a case or another combination; give it its own name`)
    names.add(cb.name)
    const keys = Object.keys(cb.factors ?? {})
    if (!keys.length) throw new Error(`combination "${cb.name}" has no factors: give { case: factor }, e.g. { dead: 1.35, live: 1.5 }`)
    for (const key of keys) if (!cases.some((c) => c.name === key)) throw new Error(`combination "${cb.name}": no case "${key}"; cases are ${cases.map((c) => c.name).join(', ')}`)
    const sups = new Set(cases.filter((c) => keys.includes(c.name)).map((c) => JSON.stringify(c.fixed?.length ? c.fixed : spec.fixed)))
    if (sups.size > 1) throw new Error(`combination "${cb.name}": its cases have different supports, so their results cannot be added; give them the same fixed`)
  }
  const mat = beamMaterial(spec.material, p)
  const nuIn = spec.nu ?? (typeof spec.material === 'object' ? (spec.material as { nu?: Expr }).nu : undefined)
  const nu = nuIn !== undefined ? num(nuIn, p, 'nu') : (mat.nu ?? 0.3)
  if (!(nu >= 0 && nu < 0.5)) throw new Error(`nu (Poisson's ratio) must be in 0..0.5 (got ${nu}); metals 0.3, plastics 0.35-0.4`)
  const E = mat.E * 1000
  const fy = mat.printed && spec.layers !== 'along' ? mat.yield * ACROSS_LAYERS : mat.yield
  const minSafety = num(spec.min_safety, p, 'min_safety', 2)
  const maxDisp = spec.max_displacement !== undefined ? num(spec.max_displacement, p, 'max_displacement') : undefined

  const m = prepareMesh(k, spec)
  const { g, NN } = m
  const warnings = m.warnings
  const sys: FeaSystem = assembleFEA(g, E, nu)

  // One support array per distinct selector set, so cases on the same supports share the preconditioner.
  const supports = new Map<string, Uint8Array>()
  const supportFor = (sel: Selector[], where: string) => {
    const key = JSON.stringify(sel)
    let f = supports.get(key)
    if (!f) {
      f = supportsOf(k, spec, m, sel, where)
      supports.set(key, f)
    }
    return f
  }
  const multi = cases.length > 1 || (spec.combinations?.length ?? 0) > 0
  const solved = cases.map((c, ci) => {
    const fixed = supportFor(c.fixed?.length ? c.fixed : spec.fixed!, c.fixed?.length ? `cases[${ci}].fixed` : 'fixed')
    const { force, applied, loadedNodes } = loadsOf(k, spec, m, mat.density, c.loads, fixed, spec.cases?.length ? `cases[${ci}].loads` : 'loads')
    const d = sys.solve(fixed, force)
    if (!d.converged) warnings.push(`${multi ? `case ${c.name}: ` : ''}the solver stopped after ${d.iterations} iterations at relative residual ${sig(d.residual)}: the part may be held too loosely (a support that lets it spin) or very thin; results are approximate`)
    const vm = stressField(g, E, nu, d.u).vonMises
    return { c, fixed, applied, loadedNodes, d, vm }
  })
  const results: FeaCaseResult[] = []
  const fields = new Map<string, { u: Float64Array; vm: Float64Array }>()
  for (const s of solved) {
    results.push(summarize(s.c.name, g, s.d.u, s.vm, s.d.reaction, s.applied, nearSupports(g, s.fixed, s.loadedNodes), fy, m.h, minSafety, maxDisp, multi ? `case ${s.c.name}: ` : ''))
    fields.set(s.c.name, { u: s.d.u, vm: s.vm })
  }
  // Combinations: linear superposition of the case displacements (same supports), stress from the combined field.
  for (const cb of spec.combinations ?? []) {
    const factors = Object.fromEntries(Object.entries(cb.factors).map(([n, f]) => [n, num(f, p, `combinations.${cb.name}.${n}`)]))
    const parts = solved.filter((s) => s.c.name in factors)
    const u = new Float64Array(3 * NN)
    const reaction = new Float64Array(3 * NN)
    const applied: V3 = [0, 0, 0]
    const loaded = new Uint8Array(NN)
    for (const s of parts) {
      const f = factors[s.c.name]
      for (let i = 0; i < u.length; i++) {
        u[i] += f * s.d.u[i]
        reaction[i] += f * s.d.reaction[i]
      }
      for (let d = 0; d < 3; d++) applied[d] += f * s.applied[d]
      for (let n = 0; n < NN; n++) loaded[n] |= s.loadedNodes[n]
    }
    const vm = stressField(g, E, nu, u).vonMises
    results.push({ ...summarize(cb.name, g, u, vm, reaction, applied, nearSupports(g, parts[0].fixed, loaded), fy, m.h, minSafety, maxDisp, `combination ${cb.name}: `), factors })
    fields.set(cb.name, { u, vm })
  }
  // Governing: the lowest safety factor (the highest stress), then the largest displacement.
  const governing = results.reduce((a, b) => (b.safety_factor < a.safety_factor || (b.safety_factor === a.safety_factor && b.max_displacement_mm > a.max_displacement_mm) ? b : a))

  const failures = results.flatMap((r) => r.failures)
  let modal: FeaReport['modal']
  if (spec.modal || spec.min_frequency !== undefined) {
    if (mat.density === undefined) throw new Error('modal needs a density: use a catalogue material or give material.density (g/cm³)')
    const sel = spec.fixed?.length ? spec.fixed : cases[0].fixed!
    const fixed = supportFor(sel, 'fixed')
    // Lumped mass: an eighth of each element at each of its nodes; g/cm³ → t/mm³ is × 1e-9 (K is N/mm, so ω is rad/s).
    const nodeMass = new Float64Array(NN)
    const me = mat.density * 1e-9 * m.elVol
    for (let n = 0; n < NN; n++) nodeMass[n] = (me * m.solidAround[n]) / 8
    const mode = lowestMode(sys, fixed, nodeMass)
    modal = { frequency_Hz: sig(mode.frequency), mass_g: sig(mat.density * 1e-3 * m.elements * m.elVol), iterations: mode.iterations, converged: mode.converged, supports: spec.fixed?.length ? 'fixed' : `case ${cases[0].name}` }
    if (!mode.converged) warnings.push(`the frequency iteration did not settle in ${mode.iterations} steps: two modes may be close in frequency; the value is approximate`)
    const minF = spec.min_frequency !== undefined ? num(spec.min_frequency, p, 'min_frequency') : undefined
    if (minF !== undefined && mode.frequency < minF)
      failures.push(`first natural frequency ${sig(mode.frequency)} Hz is under ${minF} Hz: stiffen the part along its softest direction (deeper section, ribs, shorter span) or take mass off its free end`)
  }

  const it = solved.reduce((s, x) => s + x.d.iterations, 0)
  const notes = [
    `Coarse linear-static voxel FEA (${m.elements} bricks of ${sig(m.h)} mm): curved and sloped faces are stair-stepped, so stress at sharp inside corners, holes and support edges depends on the mesh; compare a finer resolution before trusting a peak. Linear elastic, small displacements, no contact, no buckling; supports are fully rigid.`,
    'A person should check parts that carry people or fail dangerously.',
  ]
  if (multi) notes.push('Load cases are solved on one mesh; combinations add the case results times their factors (linear superposition), and governing_case is the one with the lowest safety factor.')
  if (modal) notes.push('Natural frequency: lumped mass, inverse iteration on the same mesh and supports; the voxel model is a little too stiff on coarse meshes, so the frequency reads high by a few percent.')
  if (mat.printed) notes.push(spec.layers === 'along' ? 'Printed part: full strength assumed along the layers.' : `Printed part: yield taken as ${ACROSS_LAYERS * 100}% (load across the layers); the voxel model itself is isotropic.`)
  const { name: _n, factors: _f, failures: _x, ok: _o, ...top } = governing
  const report: FeaReport = {
    ok: failures.length === 0,
    target: spec.target,
    mesh: {
      elements: m.elements,
      nodes: sys.nodes.length,
      element_size_mm: r3v(g.h),
      grid: [...g.n] as V3,
      voxel_volume_mm3: sig(m.elements * m.elVol),
      body_volume_mm3: sig(m.bodyVolume),
      volume_error_pct: sig(m.volErr),
      thin_elements_pct: sig(m.thinPct),
    },
    material: { name: mat.name, E_GPa: mat.E, nu, yield_MPa: mat.yield, yield_used_MPa: sig(fy), ...(mat.density !== undefined ? { density: mat.density } : {}) },
    ...top,
    ...(multi ? { governing_case: governing.name, cases: results } : {}),
    ...(modal ? { modal } : {}),
    solver: { iterations: it, relative_residual: sig(Math.max(...solved.map((s) => s.d.residual))), converged: solved.every((s) => s.d.converged), ms: Date.now() - t0 },
    failures,
    warnings,
    notes,
  }
  return { report, fields: { grid: g, fields, yieldMPa: fy } }
}

export function feaReport(k: Kernel, spec: FeaSpec): FeaReport {
  return analyse(k, spec).report
}

/** The report and a stress picture (PNG base64) of one case on a plane through its hottest spot. */
export async function feaWithImage(k: Kernel, spec: FeaSpec): Promise<FeaReport & { image?: string; image_note?: string; view?: Record<string, unknown> }> {
  const { report, fields } = analyse(k, spec)
  if (spec.image === false) return report
  const v = spec.view ?? {}
  const caseName = v.case ?? report.governing_case ?? [...fields.fields.keys()][0]
  const f = fields.fields.get(caseName)
  if (!f) throw new Error(`view.case: no case or combination "${caseName}"; there are ${[...fields.fields.keys()].join(', ')}`)
  const r = caseName === (report.governing_case ?? caseName) ? report : report.cases!.find((c) => c.name === caseName)!
  const g = fields.grid
  const axis = v.axis ?? pictureAxis(g, r.max_displacement_vector_mm)
  const c = { X: 0, Y: 1, Z: 2 }[axis]
  const at = v.at !== undefined ? num(v.at, k.parameters, 'view.at') : r.max_von_mises_at[c]
  const slice = feaSlice(g, f.vm, f.u, axis, at)
  const ext = Math.max(...[0, 1, 2].map((d) => g.n[d] * g.h[d]))
  const deformScale = v.deformed === undefined || v.deformed === false ? 0 : v.deformed === true ? (r.max_displacement_mm > 0 ? (0.08 * ext) / r.max_displacement_mm : 0) : num(v.deformed, k.parameters, 'view.deformed')
  const plane = [0, 1, 2].filter((d) => d !== c)
  const maxAt = r.max_von_mises_at
  const onPlane = Math.abs(maxAt[c] - slice.at) <= g.h[c]
  const image = await drawFeaSlice(slice, {
    title: `${spec.target}: von Mises${report.cases ? ` (${caseName})` : ''}, max ${r.max_von_mises_MPa} MPa, safety ${r.safety_factor}`,
    max: r.max_von_mises_MPa,
    maxAt: { uv: [maxAt[plane[0]], maxAt[plane[1]]], onPlane, label: `${r.max_von_mises_MPa} MPa at ${maxAt.join(', ')}` },
    yieldMPa: fields.yieldMPa,
    deformScale,
  })
  const view = { case: caseName, axis, at: round(slice.at, 3), plane_max_MPa: sig(slice.sliceMax.value), plane_max_at: [round(slice.sliceMax.at[0], 2), round(slice.sliceMax.at[1], 2)], ...(deformScale ? { deformed_scale: sig(deformScale) } : {}) }
  return image ? { ...report, view, image } : { ...report, view, image_note: 'no canvas here (Node or a browser without OffscreenCanvas): the stress picture is drawn in the Ket window; the numbers are complete' }
}

/** A check of kind fea: ok and one line of detail. */
export function feaCheck(k: Kernel, spec: FeaSpec): { ok: boolean; detail: string } {
  const r = feaReport(k, spec)
  const detail = `${r.governing_case ? `governing ${r.governing_case}: ` : ''}von Mises ${r.max_von_mises_MPa} MPa (yield ${r.material.yield_used_MPa}), safety ${r.safety_factor}, displacement ${r.max_displacement_mm} mm${r.modal ? `, first mode ${r.modal.frequency_Hz} Hz` : ''}, ${r.mesh.elements} elements`
  return { ok: r.ok, detail: r.ok ? detail : `${detail}. ${r.failures.join('; ')}` }
}
