// Small linear-static finite element solver on a voxel grid: every element is
// the same axis-aligned 8-node brick (hx × hy × hz), so one element stiffness
// serves the whole mesh. The brick carries Wilson–Taylor incompatible modes
// (condensed out), which removes the shear locking of plain trilinear bricks
// in bending: a cantilever two elements thick bends close to beam theory.
// Assembly is a node-block CSR, solved by conjugate gradients with a 3×3
// block-Jacobi preconditioner. Pure math: no kernel, no I/O.

export interface VoxelGrid {
  /** Elements along X, Y, Z. */
  n: [number, number, number]
  /** Element size along X, Y, Z, mm. */
  h: [number, number, number]
  /** Position of grid node (0, 0, 0), mm. */
  origin: [number, number, number]
  /** 1 where element (i, j, k) is solid; index i + nx·(j + ny·k). */
  solid: Uint8Array
}

export interface FeaProblem {
  grid: VoxelGrid
  /** Young's modulus, N/mm² (MPa). */
  E: number
  nu: number
  /** Per node dof (3·node + axis): 1 = held at zero. Node index over the full node grid. */
  fixed: Uint8Array
  /** Nodal forces, N, per dof over the full node grid. */
  force: Float64Array
  tolerance?: number
  maxIterations?: number
}

export interface FeaSolution {
  /** Displacements per dof over the full node grid (0 for unused nodes). */
  u: Float64Array
  /** Smoothed von Mises stress at nodes (MPa), NaN for unused nodes. */
  vonMises: Float64Array
  /** Reaction forces per dof at fixed dofs (N). */
  reaction: Float64Array
  /** Element-centre von Mises per element (MPa), NaN where empty. */
  elementVonMises: Float64Array
  iterations: number
  residual: number
  converged: boolean
  activeNodes: number
  elements: number
}

export const nodeCount = (g: VoxelGrid) => (g.n[0] + 1) * (g.n[1] + 1) * (g.n[2] + 1)
export const nodeIndex = (g: VoxelGrid, i: number, j: number, k: number) => i + (g.n[0] + 1) * (j + (g.n[1] + 1) * k)
export const elementIndex = (g: VoxelGrid, i: number, j: number, k: number) => i + g.n[0] * (j + g.n[1] * k)
export function nodePosition(g: VoxelGrid, node: number): [number, number, number] {
  const nx = g.n[0] + 1
  const ny = g.n[1] + 1
  const i = node % nx
  const j = Math.floor(node / nx) % ny
  const k = Math.floor(node / (nx * ny))
  return [g.origin[0] + i * g.h[0], g.origin[1] + j * g.h[1], g.origin[2] + k * g.h[2]]
}

/** Local node a = i + 2j + 4k at natural coordinates (±1, ±1, ±1). */
const CORNER = Array.from({ length: 8 }, (_, a) => [a & 1 ? 1 : -1, a & 2 ? 1 : -1, a & 4 ? 1 : -1])

function elasticity(E: number, nu: number): number[][] {
  const l = (E * nu) / ((1 + nu) * (1 - 2 * nu))
  const m = E / (2 * (1 + nu))
  const D = Array.from({ length: 6 }, () => new Array<number>(6).fill(0))
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) D[i][j] = l
    D[i][i] = l + 2 * m
    D[i + 3][i + 3] = m
  }
  return D
}

/** Strain-displacement rows for functions with these x/y/z gradients (3 dofs each), Voigt xx yy zz xy yz zx. */
function strainMatrix(grads: number[][]): number[][] {
  const n = grads.length
  const B = Array.from({ length: 6 }, () => new Array<number>(3 * n).fill(0))
  for (let a = 0; a < n; a++) {
    const [gx, gy, gz] = grads[a]
    const c = 3 * a
    B[0][c] = gx
    B[1][c + 1] = gy
    B[2][c + 2] = gz
    B[3][c] = gy
    B[3][c + 1] = gx
    B[4][c + 1] = gz
    B[4][c + 2] = gy
    B[5][c] = gz
    B[5][c + 2] = gx
  }
  return B
}

function shapeGrads(p: number[], h: [number, number, number]): number[][] {
  return CORNER.map(([a, b, c]) => [
    ((a * (1 + b * p[1]) * (1 + c * p[2])) / 8) * (2 / h[0]),
    ((b * (1 + a * p[0]) * (1 + c * p[2])) / 8) * (2 / h[1]),
    ((c * (1 + a * p[0]) * (1 + b * p[1])) / 8) * (2 / h[2]),
  ])
}

/** Gradients of the incompatible modes 1 - ξ², 1 - η², 1 - ζ². */
function modeGrads(p: number[], h: [number, number, number]): number[][] {
  return [0, 1, 2].map((d) => [0, 1, 2].map((x) => (x === d ? (-2 * p[d] * 2) / h[d] : 0)))
}

function invert(A: number[][]): number[][] {
  const n = A.length
  const M = A.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))])
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r
    ;[M[c], M[p]] = [M[p], M[c]]
    const d = M[c][c]
    for (let j = 0; j < 2 * n; j++) M[c][j] /= d
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = M[r][c]
      if (f) for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[c][j]
    }
  }
  return M.map((r) => r.slice(n))
}

const G = 1 / Math.sqrt(3)
const GAUSS = CORNER.map((c) => c.map((x) => x * G))

/**
 * The condensed 24×24 brick stiffness and, per corner, the 6×24 matrix that
 * gives the stress there from the element's nodal displacements (with the
 * incompatible modes recovered).
 */
export function brickElement(h: [number, number, number], E: number, nu: number): { K: Float64Array; stressAt: Float64Array[]; stressCenter: Float64Array } {
  const D = elasticity(E, nu)
  const w = (h[0] * h[1] * h[2]) / 8
  const Kuu = Array.from({ length: 24 }, () => new Array<number>(24).fill(0))
  const Kua = Array.from({ length: 24 }, () => new Array<number>(9).fill(0))
  const Kaa = Array.from({ length: 9 }, () => new Array<number>(9).fill(0))
  for (const p of GAUSS) {
    const B = strainMatrix(shapeGrads(p, h))
    const Gm = strainMatrix(modeGrads(p, h))
    const DB = D.map((row) => B[0].map((_, j) => row.reduce((s, d, k) => s + d * B[k][j], 0)))
    const DG = D.map((row) => Gm[0].map((_, j) => row.reduce((s, d, k) => s + d * Gm[k][j], 0)))
    for (let i = 0; i < 24; i++) {
      for (let j = 0; j < 24; j++) {
        let s = 0
        for (let k = 0; k < 6; k++) s += B[k][i] * DB[k][j]
        Kuu[i][j] += s * w
      }
      for (let j = 0; j < 9; j++) {
        let s = 0
        for (let k = 0; k < 6; k++) s += B[k][i] * DG[k][j]
        Kua[i][j] += s * w
      }
    }
    for (let i = 0; i < 9; i++)
      for (let j = 0; j < 9; j++) {
        let s = 0
        for (let k = 0; k < 6; k++) s += Gm[k][i] * DG[k][j]
        Kaa[i][j] += s * w
      }
  }
  const Ainv = invert(Kaa)
  // alpha = -Kaa⁻¹ Kauᵀ u = R u
  const Rm = Array.from({ length: 9 }, (_, i) => Array.from({ length: 24 }, (_, j) => -Ainv[i].reduce((s, a, k) => s + a * Kua[j][k], 0)))
  const K = new Float64Array(576)
  for (let i = 0; i < 24; i++)
    for (let j = 0; j < 24; j++) {
      let s = Kuu[i][j]
      for (let k = 0; k < 9; k++) s += Kua[i][k] * Rm[k][j]
      K[i * 24 + j] = s
    }
  const stressMatrix = (p: number[]) => {
    const B = strainMatrix(shapeGrads(p, h))
    const Gm = strainMatrix(modeGrads(p, h))
    const strain = B.map((row, r) => row.map((b, j) => b + Gm[r].reduce((s, g, k) => s + g * Rm[k][j], 0)))
    const S = new Float64Array(144)
    for (let r = 0; r < 6; r++) for (let j = 0; j < 24; j++) S[r * 24 + j] = D[r].reduce((s, d, k) => s + d * strain[k][j], 0)
    return S
  }
  return { K, stressAt: CORNER.map(stressMatrix), stressCenter: stressMatrix([0, 0, 0]) }
}

export function vonMises(s: ArrayLike<number>, o = 0): number {
  const [a, b, c, xy, yz, zx] = [s[o], s[o + 1], s[o + 2], s[o + 3], s[o + 4], s[o + 5]]
  return Math.sqrt(0.5 * ((a - b) ** 2 + (b - c) ** 2 + (c - a) ** 2) + 3 * (xy * xy + yz * yz + zx * zx))
}

/** The 8 global node indices of element (i, j, k) in local order. */
function elementNodes(g: VoxelGrid, i: number, j: number, k: number, out: Int32Array) {
  for (let a = 0; a < 8; a++) out[a] = nodeIndex(g, i + (a & 1), j + ((a >> 1) & 1), k + ((a >> 2) & 1))
}

/**
 * The assembled stiffness of a voxel mesh, independent of supports and loads,
 * so several load cases (and a modal solve) share one assembly. Supports go
 * in per solve as a dof mask; the block-Jacobi preconditioner is cached per
 * support set (the same fixed array object).
 */
export interface FeaSystem {
  grid: VoxelGrid
  E: number
  nu: number
  /** Active node → full-grid node index. */
  nodes: Int32Array
  /** Full-grid node → active node (-1 unused). */
  local: Int32Array
  elements: number
  /** K·x over active dofs (3 per active node). */
  matvec(x: Float64Array, y: Float64Array): void
  /** Linear static solve; force and fixed over the full node grid. */
  solve(fixed: Uint8Array, force: Float64Array, opts?: { tolerance?: number; maxIterations?: number }): FeaDisplacement
  /** Preconditioned CG on active dofs with fixed dofs held at zero (rhs zero there). */
  cg(fixed: Uint8Array, rhs: Float64Array, x0?: Float64Array, opts?: { tolerance?: number; maxIterations?: number }): { x: Float64Array; iterations: number; residual: number; converged: boolean }
  /** Active-dof mask for a fixed array over the full grid. */
  mask(fixed: Uint8Array): Uint8Array
}

export interface FeaDisplacement {
  u: Float64Array
  reaction: Float64Array
  iterations: number
  residual: number
  converged: boolean
}

export function assembleFEA(g: VoxelGrid, E: number, nu: number): FeaSystem {
  const [nx, ny, nz] = g.n
  const NN = nodeCount(g)
  const Ke = brickElement(g.h, E, nu).K
  // Active nodes, numbered compactly.
  const local = new Int32Array(NN).fill(-1)
  const en = new Int32Array(8)
  let elements = 0
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (!g.solid[elementIndex(g, i, j, k)]) continue
        elements++
        elementNodes(g, i, j, k, en)
        for (const n of en) local[n] = 0
      }
  if (!elements) throw new Error('the mesh has no elements: the body is empty or thinner than one element (lower resolution)')
  const nodeList: number[] = []
  for (let n = 0; n < NN; n++) if (local[n] === 0) local[n] = nodeList.push(n) - 1
  const nodes = Int32Array.from(nodeList)
  const M = nodes.length
  // Node-block CSR: row = active node, columns = up to 27 neighbours sharing an element.
  const rowPtr = new Int32Array(M + 1)
  const cols: number[] = []
  const vals: number[] = []
  const block = new Float64Array(27 * 9)
  const used = new Uint8Array(27)
  const NX = nx + 1
  const NY = ny + 1
  for (let r = 0; r < M; r++) {
    const n = nodes[r]
    const ix = n % NX
    const iy = Math.floor(n / NX) % NY
    const iz = Math.floor(n / (NX * NY))
    block.fill(0)
    used.fill(0)
    // The node is corner a of the element whose origin is (ix - (a&1), ...).
    for (let a = 0; a < 8; a++) {
      const ei = ix - (a & 1)
      const ej = iy - ((a >> 1) & 1)
      const ek = iz - ((a >> 2) & 1)
      if (ei < 0 || ej < 0 || ek < 0 || ei >= nx || ej >= ny || ek >= nz) continue
      if (!g.solid[elementIndex(g, ei, ej, ek)]) continue
      for (let b = 0; b < 8; b++) {
        const dx = (b & 1) - (a & 1)
        const dy = ((b >> 1) & 1) - ((a >> 1) & 1)
        const dz = ((b >> 2) & 1) - ((a >> 2) & 1)
        const slot = dx + 1 + 3 * (dy + 1) + 9 * (dz + 1)
        used[slot] = 1
        for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) block[slot * 9 + p * 3 + q] += Ke[(3 * a + p) * 24 + 3 * b + q]
      }
    }
    for (let s = 0; s < 27; s++) {
      if (!used[s]) continue
      const dx = (s % 3) - 1
      const dy = (Math.floor(s / 3) % 3) - 1
      const dz = Math.floor(s / 9) - 1
      cols.push(local[nodeIndex(g, ix + dx, iy + dy, iz + dz)])
      for (let t = 0; t < 9; t++) vals.push(block[s * 9 + t])
    }
    rowPtr[r + 1] = cols.length
  }
  const C = Int32Array.from(cols)
  const V = Float64Array.from(vals)
  const ndof = 3 * M
  const matvec = (x: Float64Array, y: Float64Array) => {
    for (let r = 0; r < M; r++) {
      let a = 0
      let b = 0
      let c = 0
      for (let e = rowPtr[r]; e < rowPtr[r + 1]; e++) {
        const o = 3 * C[e]
        const v = e * 9
        const x0 = x[o]
        const x1 = x[o + 1]
        const x2 = x[o + 2]
        a += V[v] * x0 + V[v + 1] * x1 + V[v + 2] * x2
        b += V[v + 3] * x0 + V[v + 4] * x1 + V[v + 5] * x2
        c += V[v + 6] * x0 + V[v + 7] * x1 + V[v + 8] * x2
      }
      y[3 * r] = a
      y[3 * r + 1] = b
      y[3 * r + 2] = c
    }
  }
  const masks = new Map<Uint8Array, { mask: Uint8Array; P: Float64Array }>()
  const prepared = (fixed: Uint8Array) => {
    let m = masks.get(fixed)
    if (m) return m
    const mask = new Uint8Array(ndof)
    for (let r = 0; r < M; r++) for (let d = 0; d < 3; d++) mask[3 * r + d] = fixed[3 * nodes[r] + d]
    // Block-Jacobi: invert each node's 3×3 diagonal block (fixed dofs dropped).
    const P = new Float64Array(9 * M)
    for (let r = 0; r < M; r++) {
      let diag = -1
      for (let e = rowPtr[r]; e < rowPtr[r + 1]; e++) if (C[e] === r) diag = e
      const A = [0, 1, 2].map((p) => [0, 1, 2].map((q) => (mask[3 * r + p] || mask[3 * r + q] ? (p === q ? 1 : 0) : V[diag * 9 + p * 3 + q])))
      const inv = invert(A)
      for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) P[r * 9 + p * 3 + q] = mask[3 * r + p] || mask[3 * r + q] ? 0 : inv[p][q]
    }
    m = { mask, P }
    masks.set(fixed, m)
    return m
  }
  const cg: FeaSystem['cg'] = (fixed, rhs, x0, opts = {}) => {
    const { mask, P } = prepared(fixed)
    const precond = (x: Float64Array, y: Float64Array) => {
      for (let r = 0; r < M; r++) {
        const o = 3 * r
        const v = 9 * r
        y[o] = P[v] * x[o] + P[v + 1] * x[o + 1] + P[v + 2] * x[o + 2]
        y[o + 1] = P[v + 3] * x[o] + P[v + 4] * x[o + 1] + P[v + 5] * x[o + 2]
        y[o + 2] = P[v + 6] * x[o] + P[v + 7] * x[o + 1] + P[v + 8] * x[o + 2]
      }
    }
    const f = new Float64Array(ndof)
    for (let i = 0; i < ndof; i++) f[i] = mask[i] ? 0 : rhs[i]
    const x = x0 ? Float64Array.from(x0) : new Float64Array(ndof)
    for (let i = 0; i < ndof; i++) if (mask[i]) x[i] = 0
    const res = new Float64Array(ndof)
    const z = new Float64Array(ndof)
    const p = new Float64Array(ndof)
    const q = new Float64Array(ndof)
    if (x0) {
      matvec(x, q)
      for (let i = 0; i < ndof; i++) res[i] = mask[i] ? 0 : f[i] - q[i]
    } else res.set(f)
    precond(res, z)
    p.set(z)
    let rz = dot(res, z)
    const fn = Math.sqrt(dot(f, f))
    const tol = (opts.tolerance ?? 1e-8) * (fn || 1)
    const maxIt = opts.maxIterations ?? Math.max(2000, 4 * Math.cbrt(M) * 60)
    let it = 0
    let rn = Math.sqrt(dot(res, res))
    while (fn > 0 && rn > tol && it < maxIt) {
      matvec(p, q)
      for (let i = 0; i < ndof; i++) if (mask[i]) q[i] = 0
      const alpha = rz / dot(p, q)
      for (let i = 0; i < ndof; i++) {
        x[i] += alpha * p[i]
        res[i] -= alpha * q[i]
      }
      precond(res, z)
      const rz2 = dot(res, z)
      const beta = rz2 / rz
      rz = rz2
      for (let i = 0; i < ndof; i++) p[i] = z[i] + beta * p[i]
      rn = Math.sqrt(dot(res, res))
      it++
    }
    return { x, iterations: it, residual: fn ? rn / fn : 0, converged: rn <= tol }
  }
  const solve: FeaSystem['solve'] = (fixed, force, opts) => {
    const f = new Float64Array(ndof)
    for (let r = 0; r < M; r++) for (let d = 0; d < 3; d++) f[3 * r + d] = force[3 * nodes[r] + d]
    const { x, iterations, residual, converged } = cg(fixed, f, undefined, opts)
    const u = new Float64Array(3 * NN)
    for (let r = 0; r < M; r++) for (let d = 0; d < 3; d++) u[3 * nodes[r] + d] = x[3 * r + d]
    const q = new Float64Array(ndof)
    matvec(x, q)
    const reaction = new Float64Array(3 * NN)
    for (let r = 0; r < M; r++) for (let d = 0; d < 3; d++) if (fixed[3 * nodes[r] + d]) reaction[3 * nodes[r] + d] = q[3 * r + d] - force[3 * nodes[r] + d]
    return { u, reaction, iterations, residual, converged }
  }
  return { grid: g, E, nu, nodes, local, elements, matvec, solve, cg, mask: (fixed) => prepared(fixed).mask }
}

/** Smoothed nodal and element-centre von Mises (MPa) from displacements over the full node grid. */
export function stressField(g: VoxelGrid, E: number, nu: number, u: Float64Array): { vonMises: Float64Array; elementVonMises: Float64Array } {
  const [nx, ny, nz] = g.n
  const NN = nodeCount(g)
  const el = brickElement(g.h, E, nu)
  const en = new Int32Array(8)
  const sum = new Float64Array(6 * NN)
  const cnt = new Uint8Array(NN)
  const elementVonMises = new Float64Array(nx * ny * nz).fill(NaN)
  const ue = new Float64Array(24)
  const s = new Float64Array(6)
  const stressOf = (S: Float64Array) => {
    for (let r = 0; r < 6; r++) {
      let t = 0
      for (let j = 0; j < 24; j++) t += S[r * 24 + j] * ue[j]
      s[r] = t
    }
  }
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const e = elementIndex(g, i, j, k)
        if (!g.solid[e]) continue
        elementNodes(g, i, j, k, en)
        for (let a = 0; a < 8; a++) for (let d = 0; d < 3; d++) ue[3 * a + d] = u[3 * en[a] + d]
        stressOf(el.stressCenter)
        elementVonMises[e] = vonMises(s)
        for (let a = 0; a < 8; a++) {
          stressOf(el.stressAt[a])
          for (let r = 0; r < 6; r++) sum[6 * en[a] + r] += s[r]
          cnt[en[a]]++
        }
      }
  const vm = new Float64Array(NN).fill(NaN)
  for (let n = 0; n < NN; n++) {
    if (!cnt[n]) continue
    for (let r = 0; r < 6; r++) sum[6 * n + r] /= cnt[n]
    vm[n] = vonMises(sum, 6 * n)
  }
  return { vonMises: vm, elementVonMises }
}

export function solveFEA(pb: FeaProblem): FeaSolution {
  const sys = assembleFEA(pb.grid, pb.E, pb.nu)
  const d = sys.solve(pb.fixed, pb.force, { tolerance: pb.tolerance, maxIterations: pb.maxIterations })
  const st = stressField(pb.grid, pb.E, pb.nu, d.u)
  return { ...d, ...st, activeNodes: sys.nodes.length, elements: sys.elements }
}

export interface FeaMode {
  /** Natural frequency, Hz. */
  frequency: number
  /** Mode shape over the full node grid, scaled to a largest nodal amplitude of 1. */
  shape: Float64Array
  iterations: number
  converged: boolean
}

/**
 * Lowest natural frequency by inverse iteration with a lumped mass:
 * K x = M v, Rayleigh quotient λ = xᵀKx / xᵀMx, ω² = λ. Units: K in N/mm and
 * mass in tonnes (t), so ω is in rad/s. nodeMass is per full-grid node.
 */
export function lowestMode(sys: FeaSystem, fixed: Uint8Array, nodeMass: Float64Array, opts: { maxIterations?: number; tolerance?: number } = {}): FeaMode {
  const M = sys.nodes.length
  const ndof = 3 * M
  const mask = sys.mask(fixed)
  const m = new Float64Array(ndof)
  for (let r = 0; r < M; r++) for (let d = 0; d < 3; d++) m[3 * r + d] = mask[3 * r + d] ? 0 : nodeMass[sys.nodes[r]]
  // Start: a uniform push along all three axes (excites bending and stretching).
  let v = new Float64Array(ndof)
  for (let i = 0; i < ndof; i++) v[i] = mask[i] ? 0 : 1 + 0.1 * (i % 3)
  const kx = new Float64Array(ndof)
  let lambda = NaN
  let x: Float64Array | undefined
  let it = 0
  let converged = false
  const maxIt = opts.maxIterations ?? 60
  const tol = opts.tolerance ?? 1e-6
  for (; it < maxIt; it++) {
    const rhs = new Float64Array(ndof)
    for (let i = 0; i < ndof; i++) rhs[i] = m[i] * v[i]
    x = sys.cg(fixed, rhs, x, { tolerance: 1e-9 }).x
    sys.matvec(x, kx)
    let num = 0
    let den = 0
    for (let i = 0; i < ndof; i++) {
      if (mask[i]) continue
      num += x[i] * kx[i]
      den += x[i] * m[i] * x[i]
    }
    const l = num / den
    const norm = Math.sqrt(den)
    v = x.map((t) => t / norm)
    if (Number.isFinite(lambda) && Math.abs(l - lambda) <= tol * l) {
      lambda = l
      converged = true
      break
    }
    lambda = l
    x = Float64Array.from(v)
    // Warm start: the next solution is about v / λ.
    for (let i = 0; i < ndof; i++) x[i] /= lambda
  }
  const shape = new Float64Array(3 * nodeCount(sys.grid))
  let big = 0
  for (let r = 0; r < M; r++) big = Math.max(big, Math.hypot(v[3 * r], v[3 * r + 1], v[3 * r + 2]))
  for (let r = 0; r < M; r++) for (let d = 0; d < 3; d++) shape[3 * sys.nodes[r] + d] = v[3 * r + d] / (big || 1)
  return { frequency: Math.sqrt(Math.max(lambda, 0)) / (2 * Math.PI), shape, iterations: it + (converged ? 1 : 0), converged }
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}
