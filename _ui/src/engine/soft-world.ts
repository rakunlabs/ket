// Soft bodies in motion: a NeDO world (nedo-web-sim) next to the Rapier
// world of physics.ts. Each soft physics body becomes a tetrahedral cage
// (soft.ts); it falls under gravity, squashes and springs back against the
// floor, still bodies and driven bodies, and other soft bodies. Rigid loose
// bodies stay in Rapier: the two worlds do not touch each other.
// WebGPU when the browser has it, else NeDO's CPU reference solver, which is
// exact but slow (small cages only). Units: Ket is in mm, NeDO in metres.

import { type MeshData } from './kernel/types'
import { type MotionPlan, type V3 } from './motion'
import { drivenPose, rotate } from './physics'
import { DEFAULT_CELLS, type Embedding, type TetMesh, deform, embed, meshVolume, nodesNear, tetMesh } from './soft'

type Nedo = typeof import('nedo-web-sim')
type World = import('nedo-web-sim').World
type SoftBody = import('nedo-web-sim').SoftBody
type Collider = import('nedo-web-sim').Collider
type ReadbackStream = import('nedo-web-sim').BodyReadbackStream

const MM = 0.001
/** NeDO substep, s. */
export const SOFT_DT = 1 / 300
/** Largest cage the CPU solver takes (it runs at roughly 0.5 ms per node and step). */
export const CPU_MAX_NODES = 400

let weights: string | URL | Uint8Array | undefined
/** Where the NeDO checkpoint comes from: a URL in the browser, the bytes in Node. */
export function setSoftWeights(w: string | URL | Uint8Array) {
  weights = w
}

let lib: Promise<Nedo> | undefined
const load = () => (lib ??= import('nedo-web-sim'))

/** True when this browser (or worker) can run soft bodies on the GPU. */
export async function softGpu(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) return false
  try {
    return (await (await load()).probeCapabilities()).webgpu
  } catch {
    return false
  }
}

export interface SoftState {
  name: string
  /** Node centre, mm. */
  center: V3
  /** Box size of the deformed cage, mm. */
  size: V3
  /** Box size at rest, mm. */
  rest: V3
  /** Node centre at rest, mm (what center has moved from). */
  restCenter: V3
  /** Contact force on the body from colliders, N. */
  contact_N: number
}

export interface SoftWorld {
  backend: 'webgpu' | 'cpu-ref'
  /** Advances by dt seconds with the driven parameter at value. */
  step(dt: number, value: number): void
  /** Display vertices (mm, world) of each soft body as of the last readback (Play: one frame behind). */
  deformed(): Map<string, Float32Array>
  /** Exact state now (waits for the GPU). */
  read(): Promise<SoftState[]>
  /** NaN, inverted tetrahedra and other solver trouble since the start. */
  health(): Promise<string[]>
  cages(): { name: string; nodes: number; tets: number; cell_mm: number; pinned: number }[]
  /** Notes about what the soft bodies do not touch. */
  notes: string[]
  dispose(): void
}

interface Soft {
  name: string
  cage: TetMesh
  embedding: Embedding
  body: SoftBody
  stream?: ReadbackStream
  nodes: Float32Array
  display: Float32Array
  displayCount: number
  pins: number[]
  pinRest: Float32Array
  pinTo?: MotionPlan['moves'][number]
  rest: V3
  restCenter: V3
}

interface Moving {
  collider: Collider
  move: MotionPlan['moves'][number]
  /** For a box: its centre in the built pose, metres (the collider's own origin). */
  center?: V3
}

/** The box a mesh is, when it is one: axis-aligned and filling its bounds. */
function boxOf(m: MeshData): { center: V3; half: V3 } | undefined {
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  const v = m.vertices
  for (let i = 0; i < v.length; i += 3)
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], v[i + d])
      hi[d] = Math.max(hi[d], v[i + d])
    }
  const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]
  let vol = 0
  const t = m.triangles
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3
    const b = t[i + 1] * 3
    const c = t[i + 2] * 3
    vol += v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1]) - v[a + 1] * (v[b] * v[c + 2] - v[b + 2] * v[c]) + v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c])
  }
  vol /= 6
  const boxVol = size[0] * size[1] * size[2]
  if (!(boxVol > 0) || Math.abs(vol - boxVol) > 0.002 * boxVol) return undefined
  return { center: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], half: [size[0] / 2, size[1] / 2, size[2] / 2] }
}

/** Centre and radius when every vertex lies on one sphere. */
function ballOf(m: MeshData): { center: V3; r: number } | undefined {
  const v = m.vertices
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < v.length; i += 3)
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], v[i + d])
      hi[d] = Math.max(hi[d], v[i + d])
    }
  const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]
  let a = Infinity
  let b = 0
  for (let i = 0; i < v.length; i += 3) {
    const d = Math.hypot(v[i] - c[0], v[i + 1] - c[1], v[i + 2] - c[2])
    a = Math.min(a, d)
    b = Math.max(b, d)
  }
  if (!(b > 0) || (b - a) / b >= 0.01) return undefined
  // A cylinder's rims (or a turned box's corners) lie on one sphere too: the volume tells them apart.
  // A tessellated sphere is a little smaller than the true one.
  const vol = meshVolume(v, m.triangles)
  const ball = (4 / 3) * Math.PI * b ** 3
  return vol > 0.9 * ball && vol <= ball * 1.001 ? { center: c, r: b } : undefined
}

const boxSize = (p: ArrayLike<number>, scale: number): { lo: V3; hi: V3 } => {
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i += 3)
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], p[i + d] * scale)
      hi[d] = Math.max(hi[d], p[i + d] * scale)
    }
  return { lo, hi }
}

/**
 * Builds the soft world from the built meshes and the motion plan. Throws
 * with what to do when a soft body cannot be simulated here.
 */
export async function createSoftWorld(meshes: MeshData[], plan: MotionPlan, opts: { backend?: 'webgpu' | 'cpu-ref'; play?: boolean } = {}): Promise<SoftWorld | undefined> {
  const softs = plan.physics.filter((p) => p.soft)
  if (!softs.length) return undefined
  const nedo = await load()
  const backend = opts.backend ?? ((await softGpu()) ? 'webgpu' : 'cpu-ref')
  if (backend === 'cpu-ref' && opts.play) throw new Error('soft bodies play on the GPU: this browser has no WebGPU (Chrome or Edge 113+, Safari 26+, Firefox 141+ have it). simulate still runs them, slowly, on the CPU')
  const byName = new Map(meshes.map((m) => [m.name, m]))
  const notes: string[] = []

  // Contact gap: thin enough for millimetre parts, set in from the surface so a resting body starts clear.
  const cages = softs.map((p) => {
    const m = byName.get(p.name)
    if (!m) throw new Error(`soft body "${p.name}" is not built (hidden, or it failed); show it or drop it from physics`)
    const s = p.soft!
    const est = s.resolution ?? Math.cbrt(Math.abs(meshVolume(m.vertices, m.triangles)) / DEFAULT_CELLS)
    const gap = Math.min(0.3, est / 6)
    const cage = tetMesh(m, { resolution: s.resolution, name: p.name, inset: gap })
    return { p, m, cage, gap }
  })
  const nodes = cages.reduce((s, c) => s + c.cage.positions.length / 3, 0)
  if (backend === 'cpu-ref' && nodes > CPU_MAX_NODES)
    throw new Error(`the soft bodies have ${nodes} nodes; without WebGPU the CPU solver takes at most ${CPU_MAX_NODES}: give soft.resolution a larger cell (fewer nodes), or run simulate in a browser with WebGPU (Chrome or Edge)`)
  const gap = Math.min(...cages.map((c) => c.gap))

  let minZ = Infinity
  for (const m of meshes) for (let i = 2; i < m.vertices.length; i += 3) minZ = Math.min(minZ, m.vertices[i])
  const world: World = await nedo.createWorld({
    backend,
    precision: 'fp32',
    ...(weights ? { weights } : {}),
    gravity: [0, 0, -plan.gravity * MM],
    fixedDt: SOFT_DT,
    maxSubsteps: 12,
    overloadPolicy: 'slowdown',
    solverIterations: Math.max(...softs.map((p) => p.soft!.iterations)),
    contact: {
      selfContact: false,
      refreshMode: 'substep',
      tetInversionGuard: true,
      bodyContactRadius: gap * MM,
      clothContactRadius: gap * MM,
      queryRadius: Math.max(4 * gap, 1) * MM,
      // The barrier pushes back harder on heavier parts: keep the gap.
      bodyContactStiffness: 1e4,
    },
  })

  try {
    if (plan.floor && Number.isFinite(minZ)) world.addCollider({ type: 'plane', normal: [0, 0, 1], offset: minZ * MM, friction: 0.8, label: 'floor' })
    const soft = new Set(softs.map((p) => p.name))
    const rigidLoose = new Set(plan.physics.filter((p) => !p.soft).map((p) => p.name))
    const driven = new Map(plan.moves.map((m) => [m.body, m]))
    const moving: Moving[] = []
    for (const m of meshes) {
      if (soft.has(m.name)) continue
      if (rigidLoose.has(m.name)) {
        notes.push(`soft bodies do not touch the rigid loose body "${m.name}" (it runs in the rigid world)`)
        continue
      }
      const mv = driven.get(m.name)
      const box = boxOf(m)
      const ball = box ? undefined : ballOf(m)
      if (box) {
        const c = box.center.map((x) => x * MM) as V3
        moving.push({ collider: world.addCollider({ type: 'box', center: c, halfExtents: box.half.map((x) => x * MM) as V3, friction: 0.6, label: m.name }), move: mv!, center: c })
      } else if (ball) {
        const c = ball.center.map((x) => x * MM) as V3
        moving.push({ collider: world.addCollider({ type: 'sphere', center: c, radius: ball.r * MM, friction: 0.6, label: m.name }), move: mv!, center: c })
      } else if (backend === 'webgpu') {
        const pos = new Float32Array(m.vertices.length)
        for (let i = 0; i < pos.length; i++) pos[i] = m.vertices[i] * MM
        moving.push({ collider: world.addCollider({ type: 'trimesh', positions: pos, indices: m.triangles, friction: 0.6, maxQueryDist: Math.max(0.01, 8 * gap * MM), label: m.name }), move: mv! })
      } else {
        notes.push(`without WebGPU soft bodies collide only with the floor, boxes and balls: they pass through "${m.name}"`)
      }
    }
    const movers = moving.filter((x) => x.move)

    const bodies: Soft[] = []
    for (const { p, m, cage } of cages) {
      const s = p.soft!
      const nodesM = new Float32Array(cage.positions.length)
      for (let i = 0; i < nodesM.length; i++) nodesM[i] = cage.positions[i] * MM
      let pins: number[] = []
      let pinTo: Soft['pinTo']
      if (s.pin) {
        const host = byName.get(s.pin)
        if (!host) throw new Error(`soft body "${p.name}": pin body "${s.pin}" is not built`)
        pins = nodesNear(cage.positions, host, Math.max(...cage.h) * 0.75)
        if (!pins.length) throw new Error(`soft body "${p.name}" does not touch "${s.pin}" (no cage node within ${round(Math.max(...cage.h) * 0.75)} mm): move it onto the body, or give soft.resolution a smaller cell`)
        pinTo = driven.get(s.pin)
      }
      const body = world.addSoftBody({
        positions: nodesM.slice(),
        tetrahedra: cage.tets,
        pinnedVertices: pins,
        selfContact: false,
        label: p.name,
        // Ket velocities are mm/s.
        initialVelocities: (() => {
          const v = new Float32Array(nodesM.length)
          for (let i = 0; i < v.length; i += 3) for (let d = 0; d < 3; d++) v[i + d] = p.velocity[d] * MM
          return v
        })(),
        material: { density: p.soft!.density * 1000, youngModulus: s.E * 1e6, poissonRatio: s.nu, friction: p.friction, dampingRate: 0, strainDamping: s.damping },
      })
      const embedding = embed(cage, m.vertices)
      const pinRest = new Float32Array(pins.length * 3)
      pins.forEach((n, i) => pinRest.set(cage.positions.subarray(n * 3, n * 3 + 3), i * 3))
      const { lo, hi } = boxSize(cage.positions, 1)
      bodies.push({
        name: p.name,
        cage,
        embedding,
        body,
        stream: opts.play ? body.createReadbackStream() : undefined,
        nodes: nodesM,
        display: m.vertices.slice(),
        displayCount: m.vertices.length / 3,
        pins,
        pinRest,
        pinTo,
        rest: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]],
        restCenter: (() => {
          const c: V3 = [0, 0, 0]
          const q = cage.positions
          for (let i = 0; i < q.length; i += 3) for (let d = 0; d < 3; d++) c[d] += q[i + d]
          return c.map((x) => x / (q.length / 3)) as V3
        })(),
      })
      if (softs.length > 1 && s.iterations !== Math.max(...softs.map((q) => q.soft!.iterations))) notes.push(`"${p.name}": the soft solver runs every soft body with the most iterations any of them asks for (${Math.max(...softs.map((q) => q.soft!.iterations))})`)
      if (p.spin && p.spin.some((x) => x)) notes.push(`"${p.name}": spin is not used for a soft body (only velocity)`)
      if (s.E > 15) notes.push(`"${p.name}" is stiff (E ${s.E} MPa): NeDO was trained on cloth, so very stiff soft bodies shake by a few percent of their size; read squash as a guide`)
    }

    let acc = 0
    let last: number | undefined = plan.base
    const nanFlags: string[] = []
    world.on('nanDetected', (e) => nanFlags.push(`the soft solver diverged (NaN) at t=${round(e.simTime)} s: give a softer material, more soft.iterations, or a coarser soft.resolution`))

    const poseAt = (v: number) => {
      for (const mv of movers) {
        const pose = drivenPose(mv.move, v - plan.base)
        const t: V3 = [pose.t[0] * MM, pose.t[1] * MM, pose.t[2] * MM]
        if (mv.center) {
          // Analytic colliders sit at their centre: the pose moves that point.
          const c = rotate(pose.q, mv.center)
          mv.collider.setTransform([c[0] + t[0], c[1] + t[1], c[2] + t[2]], pose.q)
        } else mv.collider.setTransform(t, pose.q)
      }
      for (const b of bodies) {
        if (!b.pinTo || !b.pins.length) continue
        const pose = drivenPose(b.pinTo, v - plan.base)
        const out = new Float32Array(b.pinRest.length)
        for (let i = 0; i < b.pins.length; i++) {
          const r = rotate(pose.q, [b.pinRest[i * 3], b.pinRest[i * 3 + 1], b.pinRest[i * 3 + 2]])
          for (let d = 0; d < 3; d++) out[i * 3 + d] = (r[d] + pose.t[d]) * MM
        }
        b.body.setPinTargets(b.pins, out)
      }
    }
    const animated = movers.length > 0 || bodies.some((b) => b.pinTo)

    return {
      backend,
      notes: [...new Set(notes)],
      step(dt, value) {
        acc += Math.min(dt, 0.1)
        const steps = Math.min(opts.play ? 12 : 1e6, Math.floor(acc / SOFT_DT))
        if (!steps) return
        const from = last ?? value
        if (animated) {
          for (let n = 1; n <= steps; n++) {
            poseAt(from + ((value - from) * n) / steps)
            world.step(1)
          }
        } else world.step(steps)
        acc -= steps * SOFT_DT
        if (opts.play && acc > SOFT_DT) acc = 0
        last = value
        for (const b of bodies) b.stream?.scheduleReadback()
      },
      deformed() {
        const out = new Map<string, Float32Array>()
        for (const b of bodies) {
          if (b.stream?.consumeLatest(b.nodes)) deform(b.embedding, b.cage.tets, b.nodes, b.display, 1 / MM)
          out.set(b.name, b.display)
        }
        return out
      },
      async read() {
        const telemetry = await world.readTelemetry()
        const out: SoftState[] = []
        for (const b of bodies) {
          const p = await b.body.readPositions(b.nodes)
          deform(b.embedding, b.cage.tets, p, b.display, 1 / MM)
          const { lo, hi } = boxSize(p, 1 / MM)
          const c: V3 = [0, 0, 0]
          for (let i = 0; i < p.length; i += 3) for (let d = 0; d < 3; d++) c[d] += p[i + d] / MM
          const n = p.length / 3
          const tm = telemetry.find((t) => t.bodyId === b.body.id)
          out.push({ name: b.name, center: [c[0] / n, c[1] / n, c[2] / n], size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]], rest: b.rest, restCenter: b.restCenter, contact_N: tm?.totalContactLoad ?? 0 })
        }
        return out
      },
      async health() {
        const d = await world.readDiagnostics()
        const out = [...nanFlags]
        if (d.nanDetected && !out.length) out.push('the soft solver diverged (NaN): give a softer material, more soft.iterations, or a coarser soft.resolution')
        if (d.invertedTetCount > 0) out.push(`${d.invertedTetCount} tetrahedra turned inside out: the body is crushed too hard for its cage; give more soft.iterations or a smaller soft.resolution`)
        return out
      },
      cages() {
        return bodies.map((b) => ({ name: b.name, nodes: b.cage.positions.length / 3, tets: b.cage.tets.length / 4, cell_mm: round(Math.max(...b.cage.h)), pinned: b.pins.length }))
      },
      dispose() {
        for (const b of bodies) b.stream?.dispose()
        world.dispose()
      },
    }
  } catch (e) {
    world.dispose()
    throw e
  }
}

const round = (x: number) => Math.round(x * 100) / 100
