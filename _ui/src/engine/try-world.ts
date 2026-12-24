// Trying a design by hand: the assembly as a physical object that is pushed
// and pulled. Bodies that do not move against each other are one rigid base,
// free on the floor or held in place. Joints hang on it: the ones Play
// drives share one coordinate (the driven parameter), so gears, cams and
// linkages keep their ratios whichever part is pushed; other joint mates
// swing freely. Units inside Rapier are metres and kilograms.

import RAPIER from '@dimforge/rapier3d-compat'

import { bodies as visibleBodies, type Doc } from './doc'
import type { MeshData } from './kernel'
import { amountOf, type BodyMotion, type MotionPlan, type V3 } from './motion'
import { drivenPose, faceSlabs, type Pose, rotate } from './physics'
import { catalogueMass } from './std-mass'
import { add3, cross3, dot3, len3, mul3, sub3 } from './vec3'

const MM = 0.001
const RAD = Math.PI / 180
const STEP = 1 / 240
/** What parts weigh without a material: printed plastic; boards are heavier. */
const DENSITY = 1.25
/** Dry drag of axles and rolling, as a share of the weight carried: what a toy on plain axles has. */
const DRAG = 0.03

export interface TryOptions {
  /** The base is held (screwed to a wall, clamped to a desk) instead of standing on the floor. */
  held?: boolean
  gravity?: number
}

export interface TryWorld {
  step(dt: number): void
  poses(): Map<string, Pose>
  /** Takes hold of a body at a point (mm, where it is now); false when there is nothing to hold. */
  grab(body: string, at: V3): boolean
  /** Pulls the held point toward this point (mm). */
  drag(to: V3): void
  release(): void
  /** A steady force (N) on a body at a point (mm, as built) until the next call. */
  push(list: { body: string; at: V3; force: V3 }[]): void
  /** The driven parameter now. */
  value(): number
  state(): { base: Pose; tilt: number; joints: { body: string; kind: 'rotate' | 'slide'; amount: number }[] }
  notes: string[]
  mass: number
  dispose(): void
}

interface Mass {
  /** kg, and centre and inertia (kg m²) in metres. */
  m: number
  c: V3
  /** Second moments about the centre: xx, yy, zz, xy, yz, zx of the inertia tensor. */
  i: [number, number, number, number, number, number]
}

/** Mass, centre and inertia of a closed mesh; kg given wins over the density (g/cm³). */
export function meshMass(m: Pick<MeshData, 'vertices' | 'triangles'>, density: number, kg?: number): Mass {
  let vol = 0
  const c: V3 = [0, 0, 0]
  const s = [0, 0, 0, 0, 0, 0]
  const v = m.vertices
  const p = (k: number): V3 => [v[k * 3] * MM, v[k * 3 + 1] * MM, v[k * 3 + 2] * MM]
  for (let t = 0; t < m.triangles.length; t += 3) {
    const [a, b, d] = [p(m.triangles[t]), p(m.triangles[t + 1]), p(m.triangles[t + 2])]
    const w = dot3(a, cross3(b, d)) / 6
    vol += w
    const sum = add3(add3(a, b), d)
    for (let k = 0; k < 3; k++) c[k] += (w * sum[k]) / 4
    const q = (i: number, j: number) => (w * (a[i] * a[j] + b[i] * b[j] + d[i] * d[j] + sum[i] * sum[j])) / 20
    s[0] += q(0, 0); s[1] += q(1, 1); s[2] += q(2, 2); s[3] += q(0, 1); s[4] += q(1, 2); s[5] += q(2, 0)
  }
  if (!(vol > 1e-15)) return { m: kg ?? 0, c: v.length ? p(0) : [0, 0, 0], i: [0, 0, 0, 0, 0, 0] }
  const mass = kg ?? vol * density * 1000
  const k = mass / vol
  for (let j = 0; j < 3; j++) c[j] /= vol
  const xx = s[0] * k - mass * c[0] * c[0], yy = s[1] * k - mass * c[1] * c[1], zz = s[2] * k - mass * c[2] * c[2]
  return { m: mass, c, i: [yy + zz, xx + zz, xx + yy, -(s[3] * k - mass * c[0] * c[1]), -(s[4] * k - mass * c[1] * c[2]), -(s[5] * k - mass * c[2] * c[0])] }
}

function addMass(list: Mass[]): Mass {
  const m = list.reduce((s, x) => s + x.m, 0)
  if (!m) return { m: 0, c: list[0]?.c ?? [0, 0, 0], i: [0, 0, 0, 0, 0, 0] }
  const c = mul3(list.reduce((s, x) => add3(s, mul3(x.c, x.m)), [0, 0, 0] as V3), 1 / m)
  const i: Mass['i'] = [0, 0, 0, 0, 0, 0]
  for (const x of list) {
    const d = sub3(x.c, c)
    const sq = dot3(d, d)
    for (let k = 0; k < 3; k++) i[k] += x.i[k] + x.m * (sq - d[k] * d[k])
    i[3] += x.i[3] - x.m * d[0] * d[1]
    i[4] += x.i[4] - x.m * d[1] * d[2]
    i[5] += x.i[5] - x.m * d[2] * d[0]
  }
  return { m, c, i }
}

/** Moment of inertia about a line (kg m²; origin in metres). */
function about(x: Mass, axis: V3, origin: V3): number {
  const [a, b, c] = axis
  const own = x.i[0] * a * a + x.i[1] * b * b + x.i[2] * c * c + 2 * (x.i[3] * a * b + x.i[4] * b * c + x.i[5] * c * a)
  const r = cross3(sub3(x.c, origin), axis)
  return own + x.m * dot3(r, r)
}

const v3 = (a: V3) => ({ x: a[0], y: a[1], z: a[2] })
const from = (a: { x: number; y: number; z: number }): V3 => [a.x, a.y, a.z]
type Quat = Pose['q']

interface Link {
  names: string[]
  rb: RAPIER.RigidBody
  mass: Mass
  kind?: 'rotate' | 'slide'
  /** In the frame everything was built in; origin in metres. */
  axis: V3
  origin: V3
  parent?: Link
  /** Follows the driven parameter; without it the joint is free. */
  motion?: BodyMotion
  inertia: number
  amount: number
  limits?: [number, number]
  /** How far out the drag acts (1 for a slide), metres, and whether it stands on the floor. */
  arm: number
  rolls: boolean
}

/** Weight per body for the world: catalogue mass, else the material's density. */
export function tryWeights(doc: Doc): Record<string, { density?: number; kg?: number }> {
  const out: Record<string, { density?: number; kg?: number }> = {}
  const loose = new Map((doc.motion?.physics?.bodies ?? []).map((b) => [b.name, b.density]))
  for (const f of visibleBodies(doc)) {
    const cat = catalogueMass(doc, f.name)
    if (cat) out[f.name] = { kg: cat.mass / 1000 }
    else {
      const density = loose.get(f.name) ?? doc.materials?.find((m) => m.name === f.material)?.density
      if (density) out[f.name] = { density }
    }
  }
  return out
}

export function createTryWorld(meshes: MeshData[], plan: MotionPlan, weights: Record<string, { density?: number; kg?: number }> = {}, opts: TryOptions = {}): TryWorld {
  const notes: string[] = []
  const g = (opts.gravity ?? plan.gravity) * MM
  const world = new RAPIER.World({ x: 0, y: 0, z: -g })
  world.timestep = STEP
  world.numSolverIterations = 12
  let lo: V3 = [Infinity, Infinity, Infinity]
  let hi: V3 = [-Infinity, -Infinity, -Infinity]
  for (const m of meshes)
    for (let i = 0; i < m.vertices.length; i += 3)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], m.vertices[i + k])
        hi[k] = Math.max(hi[k], m.vertices[i + k])
      }
  if (!meshes.length) lo = hi = [0, 0, 0]
  const span = Math.max(1, len3(sub3(hi, lo)))
  world.lengthUnit = Math.min(1, Math.max(0.01, span * MM * 0.5))

  // Collision groups: parts of the assembly touch the floor and loose bodies, never each other
  // (mating faces and meshing teeth touch by design; their motion comes from the joints).
  const PART = 1, FLOOR = 2, LOOSE = 4
  const group = (is: number, hits: number) => (is << 16) | hits
  const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
  if (plan.floor || !opts.held) {
    // Wide enough that nothing pushed hard slides off its edge and seems to tip over.
    const half = Math.max(60, span * MM * 100)
    world.createCollider(RAPIER.ColliderDesc.cuboid(half, half, 0.05).setTranslation(0, 0, lo[2] * MM - 0.05).setFriction(0.5).setCollisionGroups(group(FLOOR, PART | LOOSE)), fixed)
  }

  const mesh = new Map(meshes.map((m) => [m.name, m]))
  const weigh = (n: string) => meshMass(mesh.get(n)!, weights[n]?.density ?? (n === 'board' || n.startsWith('part_') ? 1.85 : DENSITY), weights[n]?.kg)
  const looseSet = new Map(plan.physics.map((p) => [p.name, p]))
  if (plan.physics.some((p) => p.soft)) notes.push('soft bodies are rigid here; Play and simulate deform them')

  const collide = (rb: RAPIER.RigidBody, m: MeshData, centre: V3, friction: number, bounce: number, groups: number, turn?: { axis: V3; origin: V3 }) => {
    const put = (d: RAPIER.ColliderDesc | null) => d && world.createCollider(d.setDensity(0).setFriction(friction).setRestitution(bounce).setCollisionGroups(groups), rb)
    const round = turn && wheelOf(m, turn.axis, turn.origin)
    if (round) {
      const at = sub3(round.at, centre)
      put(RAPIER.ColliderDesc.roundCylinder(round.half * 0.98, round.r * 0.98, round.r * 0.02).setTranslation(at[0], at[1], at[2]).setRotation(yTo(turn.axis)))
      return
    }
    const slabs = faceSlabs(m)
    const local = (p: Float32Array, scale: number) => {
      const out = new Float32Array(p.length)
      for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) out[i + k] = p[i + k] * scale - centre[k]
      return out
    }
    if (slabs && slabs.length <= 300) for (const s of slabs) put(RAPIER.ColliderDesc.convexHull(local(s, 1)))
    // A curved concave part stands on its hull: right for feet and edges, no pocket inside.
    else put(RAPIER.ColliderDesc.convexHull(local(m.vertices, MM)))
  }
  const makeBody = (names: string[], mass: Mass, dynamic: boolean) => {
    const desc = (dynamic ? RAPIER.RigidBodyDesc.dynamic() : RAPIER.RigidBodyDesc.fixed()).setTranslation(mass.c[0], mass.c[1], mass.c[2]).setCanSleep(false).setLinearDamping(0.05).setAngularDamping(0.15)
    if (dynamic) desc.setAdditionalMassProperties(Math.max(mass.m, 1e-5), v3([0, 0, 0]), v3([0, 1, 2].map((k) => Math.max(mass.i[k], 1e-10)) as V3), { x: 0, y: 0, z: 0, w: 1 })
    void names
    return world.createRigidBody(desc)
  }

  // ── Who moves how ──
  const moves = new Map(plan.moves.filter((m) => mesh.has(m.body)).map((m) => [m.body, m]))
  // A mate may name a feature that later steps changed; its body is the one that carries the motion on.
  const rows = plan.mates.filter((r) => mesh.has(r.body))
  const free = new Map(rows.filter((r) => r.dof === 1 && !moves.has(r.body) && !r.solved && !looseSet.has(r.body)).map((r) => [r.body, r]))
  const key = (m: BodyMotion) => JSON.stringify({ ...m, body: '', from: '' })
  const simple = new Map<string, string[]>()
  const followers: { names: string[]; motion: BodyMotion; mass: Mass }[] = []
  const complex = new Map<string, string[]>()
  for (const [n, m] of moves) {
    const into = m.then || m.orbit ? complex : simple
    into.set(key(m), [...(into.get(key(m)) ?? []), n])
  }
  // What hangs on a free joint goes with it, link by link.
  const onFree = new Map<string, string>()
  for (const n of free.keys()) onFree.set(n, n)
  for (let again = true; again; ) {
    again = false
    for (const r of rows) {
      const host = onFree.get(r.to)
      if (!host || onFree.has(r.body) || moves.has(r.body) || r.dof > 0) continue
      onFree.set(r.body, host)
      again = true
    }
  }
  const baseNames = [...mesh.keys()].filter((n) => !moves.has(n) && !onFree.has(n) && !looseSet.has(n))
  const links: Link[] = []
  const linkOf = new Map<string, Link>()
  const addLink = (names: string[], dynamic: boolean, joint?: Pick<Link, 'kind' | 'axis' | 'origin' | 'parent' | 'motion' | 'limits'>): Link => {
    const mass = addMass(names.map(weigh))
    const rb = makeBody(names, mass, dynamic)
    const l: Link = { names, rb, mass, axis: [0, 0, 1], origin: [0, 0, 0], inertia: 0, amount: 0, arm: 1, rolls: false, ...joint }
    if (joint?.kind) l.inertia = joint.kind === 'rotate' ? about(mass, l.axis, l.origin) : mass.m
    if (joint?.kind === 'rotate') {
      const round = names.map((n) => wheelOf(mesh.get(n)!, l.axis, l.origin)).filter((w) => !!w)
      l.arm = round.length ? Math.max(...round.map((w) => w.r)) : Math.sqrt(l.inertia / Math.max(mass.m, 1e-9))
      l.rolls = !opts.held && names.some((n) => lowest(mesh.get(n)!) < lo[2] + 0.5)
    }
    for (const n of names) {
      collide(rb, mesh.get(n)!, mass.c, joint?.kind === 'rotate' ? 1.1 : 0.5, 0.1, group(PART, FLOOR | LOOSE), joint?.kind === 'rotate' ? { axis: l.axis, origin: l.origin } : undefined)
      linkOf.set(n, l)
    }
    if (joint?.parent) {
      const anchor = (q: Link) => v3(sub3(l.origin, q.mass.c))
      const data = joint.kind === 'rotate' ? RAPIER.JointData.revolute(anchor(joint.parent), anchor(l), v3(l.axis)) : RAPIER.JointData.prismatic(anchor(joint.parent), anchor(l), v3(l.axis))
      const j = world.createImpulseJoint(data, joint.parent.rb, rb, true)
      if (joint.limits) (j as RAPIER.RevoluteImpulseJoint).setLimits(...joint.limits)
    }
    links.push(l)
    return l
  }
  const base = addLink(baseNames, !opts.held)
  if (!baseNames.length && !opts.held && (moves.size || free.size)) notes.push('every body moves: there is no still part to stand on the floor, so hold it')
  for (const names of simple.values()) {
    const m = moves.get(names[0])!
    addLink(names, true, { kind: m.kind, axis: m.axis, origin: mul3(m.origin, MM), parent: base, motion: m })
  }
  for (const names of complex.values()) followers.push({ names, motion: moves.get(names[0])!, mass: addMass(names.map(weigh)) })
  if (followers.length) notes.push(`${followers.flatMap((f) => f.names).join(', ')} follow${followers.length === 1 && followers[0].names.length === 1 ? 's' : ''} the mechanism and can be pulled, but ${followers.length === 1 ? 'does' : 'do'} not touch the floor or loose bodies`)
  // Free joints: the ones on the base first, then those on them.
  const waiting = new Set(free.keys())
  for (let again = true; again && waiting.size; ) {
    again = false
    for (const n of waiting) {
      const r = free.get(n)!
      const parent = linkOf.get(r.to) ?? (onFree.has(r.to) ? undefined : base)
      if (!parent) continue
      const turn = r.kind !== 'slider'
      const lim = turn ? r.limits?.angle : r.limits?.offset
      const now = turn ? r.angle : r.offset
      addLink([...onFree].filter(([, h]) => h === n).map(([b]) => b), true, { kind: turn ? 'rotate' : 'slide', axis: r.axis, origin: mul3(r.origin, MM), parent, ...(lim ? { limits: [(lim[0] - now) * (turn ? RAD : MM), (lim[1] - now) * (turn ? RAD : MM)] as [number, number] } : {}) })
      waiting.delete(n)
      again = true
    }
  }
  for (const p of plan.physics) {
    const m = mesh.get(p.name)
    if (!m) continue
    const mass = weigh(p.name)
    const rb = makeBody([p.name], mass, true)
    rb.enableCcd(true)
    collide(rb, m, mass.c, p.friction, p.restitution, group(LOOSE, PART | FLOOR | LOOSE))
    const l: Link = { names: [p.name], rb, mass, axis: [0, 0, 1], origin: [0, 0, 0], inertia: 0, amount: 0, arm: 1, rolls: false }
    links.push(l)
    linkOf.set(p.name, l)
  }

  // ── The driven coordinate ──
  const driven = links.filter((l) => l.motion)
  const rolling = links.filter((l) => l.rolls).length
  let v = plan.base
  let vdot = 0
  const range = plan.mode !== 'forever' && plan.range ? plan.range : plan.joint_range
  const toSI = (m: BodyMotion) => (m.kind === 'rotate' ? RAD : MM)
  const H = 1e-3
  /** Joint speed (rad/s, m/s) per unit of the parameter. */
  const ratio = (m: BodyMotion) => ((amountOf(m, v - plan.base + H) - amountOf(m, v - plan.base - H)) / (2 * H)) * toSI(m)
  /** A point of a follower (metres, as built) in the base's built frame, and how it moves with the parameter. */
  const followAt = (m: BodyMotion, p: V3) => {
    const at = (d: number) => {
      const q = drivenPose(m, d)
      return add3(rotate(q.q, p), mul3(q.t, MM))
    }
    const d = v - plan.base
    return { p: at(d), dp: mul3(sub3(at(d + H), at(d - H)), 1 / (2 * H)) }
  }
  const quat = (rb: RAPIER.RigidBody): Quat => { const r = rb.rotation(); return [r.x, r.y, r.z, r.w] }
  const inv = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]]
  /** A built point (metres) of a link where it is now, and back. */
  const toWorld = (l: Link, p: V3): V3 => add3(rotate(quat(l.rb), sub3(p, l.mass.c)), from(l.rb.translation()))
  const toBuilt = (l: Link, p: V3): V3 => add3(rotate(inv(quat(l.rb)), sub3(p, from(l.rb.translation()))), l.mass.c)

  /** Impulse waiting on the driven parameter from forces on followers. */
  let pending = 0
  const couple = () => {
    if (!driven.length && !followers.length) return
    let top = pending
    let sum = 0
    pending = 0
    const bq = quat(base.rb)
    const bw = from(base.rb.angvel())
    const gBase = rotate(inv(bq), [0, 0, -g])
    for (const f of followers) {
      const { dp } = followAt(f.motion, f.mass.c)
      const m = Math.max(f.mass.m * dot3(dp, dp), 1e-14)
      sum += m
      top += m * vdot + f.mass.m * dot3(gBase, dp) * STEP
    }
    const state = driven.map((l) => {
      const axis = rotate(bq, l.axis)
      const r = ratio(l.motion!)
      const rel = l.kind === 'rotate' ? dot3(sub3(from(l.rb.angvel()), bw), axis) : dot3(sub3(from(l.rb.linvel()), from(base.rb.velocityAtPoint(l.rb.translation()))), axis)
      sum += l.inertia * r * r
      top += l.inertia * r * rel
      return { l, axis, r, rel }
    })
    if (!(sum > 0)) return
    // Dry drag stops what is barely moving (and the small creep of a wheel's contact), and lets a push fade out.
    const drag = DRAG * g * STEP * (dragOf(state.map((s) => ({ l: s.l, arm: s.l.arm * Math.abs(s.r) }))) + followers.reduce((s, f) => s + f.mass.m * len3(followAt(f.motion, f.mass.c).dp), 0))
    vdot = (Math.sign(top) * Math.max(0, Math.abs(top) - drag) / sum) * Math.exp(-0.2 * STEP)
    // The parameter goes where the joints are (weighted by inertia), not where the speed says: pulling
    // stragglers back to it then adds no push of its own, and an untouched cart stays put.
    let off = 0
    let weight = 0
    for (const s of state) {
      const w = s.l.inertia * s.r
      off += w * (jointAmount(s.l) - amountOf(s.l.motion!, v - plan.base) * toSI(s.l.motion!))
      weight += w * s.r
    }
    // Stopped by the drag: it sticks where it is (static friction) until something pushes harder.
    let next = v + (vdot === 0 ? 0 : weight > 0 ? off / weight : vdot * STEP)
    if (range && (next < range[0] || next > range[1])) {
      next = Math.max(range[0], Math.min(range[1], next))
      vdot = 0
    }
    v = next
    for (const s of state) {
      const want = amountOf(s.l.motion!, v - plan.base) * toSI(s.l.motion!)
      const now = jointAmount(s.l)
      const dv = s.r * vdot + (want - now) * 20 - s.rel
      if (s.l.kind === 'rotate') s.l.rb.setAngvel(v3(add3(from(s.l.rb.angvel()), mul3(s.axis, dv))), true)
      else s.l.rb.setLinvel(v3(add3(from(s.l.rb.linvel()), mul3(s.axis, dv))), true)
    }
  }
  /** Weight times arm the drag works on: the whole object over the wheels it rolls on, else each part's own weight. */
  const dragOf = (list: { l: Link; arm: number }[]) => {
    const wheels = list.filter((x) => x.l.rolls)
    const share = (total * wheels.reduce((s, x) => s + x.arm, 0)) / Math.max(1, rolling)
    return share + list.filter((x) => !x.l.rolls).reduce((s, x) => s + x.l.mass.m * x.arm, 0)
  }
  /** Drag of the joints nothing drives. */
  const slow = () => {
    for (const l of links) {
      if (!l.parent || l.motion) continue
      const axis = rotate(quat(l.parent.rb), l.axis)
      const max = (DRAG * g * STEP * dragOf([{ l, arm: l.arm }])) / l.inertia
      const rel = l.kind === 'rotate' ? dot3(sub3(from(l.rb.angvel()), from(l.parent.rb.angvel())), axis) : dot3(sub3(from(l.rb.linvel()), from(l.parent.rb.velocityAtPoint(l.rb.translation()))), axis)
      const dv = mul3(axis, -Math.sign(rel) * Math.min(Math.abs(rel), max))
      if (l.kind === 'rotate') l.rb.setAngvel(v3(add3(from(l.rb.angvel()), dv)), true)
      else l.rb.setLinvel(v3(add3(from(l.rb.linvel()), dv)), true)
    }
  }
  /** Where a joint is (rad or m) from as built, turns counted. */
  const jointAmount = (l: Link): number => {
    const p = l.parent!
    if (l.kind === 'slide') {
      const at = toBuilt(p, from(l.rb.translation()))
      return (l.amount = dot3(sub3(at, l.mass.c), l.axis))
    }
    const a = inv(quat(p.rb))
    const b = quat(l.rb)
    const rel: Quat = [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]]
    const raw = 2 * Math.atan2(dot3([rel[0], rel[1], rel[2]], l.axis), rel[3])
    return (l.amount = raw + 2 * Math.PI * Math.round((l.amount - raw) / (2 * Math.PI)))
  }

  // ── Hands ──
  type Hold = { link?: Link; follower?: (typeof followers)[number]; p: V3 }
  const holdOf = (body: string): Omit<Hold, 'p'> | undefined => {
    const link = linkOf.get(body)
    if (link) return { link }
    const follower = followers.find((f) => f.names.includes(body))
    return follower && { follower }
  }
  const total = links.reduce((s, l) => s + l.mass.m, 0) + followers.reduce((s, f) => s + f.mass.m, 0)
  const where = (h: Hold): V3 => (h.link ? toWorld(h.link, h.p) : toWorld(base, followAt(h.follower!.motion, h.p).p))
  /** What moving the held point alone takes, kg. */
  const ownMass = (h: Hold): number => {
    const l = h.link
    if (!l) return h.follower!.mass.m
    if (l.kind === 'slide') return l.mass.m
    if (l.kind === 'rotate') {
      const d = sub3(h.p, l.origin)
      const r = len3(sub3(d, mul3(l.axis, dot3(d, l.axis))))
      return Math.min(total, l.inertia / Math.max(r * r, 1e-10))
    }
    // Pulled at a corner a free body turns before it moves.
    return l.mass.m / 3
  }
  const act = (h: Hold, force: V3) => {
    const at = where(h)
    const impulse = mul3(force, STEP)
    if (h.link) return void h.link.rb.applyImpulseAtPoint(v3(impulse), v3(at), true)
    // What the mechanism gives way to turns it; the rest is carried by the base.
    pending += dot3(rotate(inv(quat(base.rb)), impulse), followAt(h.follower!.motion, h.p).dp)
    if (!opts.held) base.rb.applyImpulseAtPoint(v3(impulse), v3(at), true)
  }
  let hand: (Hold & { to: V3; last: V3 }) | undefined
  let pushes: (Hold & { force: V3 })[] = []

  let acc = 0
  return {
    notes,
    mass: total,
    step(dt) {
      acc += Math.min(dt, 0.1)
      for (let n = 0; acc >= STEP && n < 30; n++) {
        acc -= STEP
        for (const p of pushes) act(p, p.force)
        if (hand) {
          const now = where(hand)
          const speed = mul3(sub3(now, hand.last), 1 / STEP)
          hand.last = now
          // A springy pull, stiff enough to beat floor friction within a centimetre. It is sized by what the
          // point itself weighs: a light arm on a heavy base must not be shaken by a spring made for the base.
          const own = ownMass(hand)
          const m = Math.min(hand.link && !hand.link.parent ? hand.link.mass.m : total, own * 8)
          let f = sub3(mul3(sub3(hand.to, now), m * 1600), mul3(speed, 56 * Math.sqrt(m * own)))
          const max = m * g * 8 || 1
          const l = len3(f)
          if (l > max) f = mul3(f, max / l)
          act(hand, f)
        }
        world.step()
        couple()
        slow()
        for (const l of links) if (l.parent && !l.motion) jointAmount(l)
      }
      if (acc > STEP) acc = 0
    },
    poses() {
      const out = new Map<string, Pose>()
      const poseOf = (l: Link): Pose => {
        const q = quat(l.rb)
        return { q, t: mul3(sub3(from(l.rb.translation()), rotate(q, l.mass.c)), 1 / MM) }
      }
      for (const l of links) {
        const p = poseOf(l)
        for (const n of l.names) out.set(n, p)
      }
      if (followers.length) {
        const b = poseOf(base)
        for (const f of followers) {
          const o = drivenPose(f.motion, v - plan.base)
          const [ax, ay, az, aw] = b.q
          const [bx, by, bz, bw] = o.q
          const p: Pose = { q: [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz], t: add3(rotate(b.q, o.t), b.t) }
          for (const n of f.names) out.set(n, p)
        }
      }
      return out
    },
    grab(body, at) {
      const h = holdOf(body)
      if (!h || (h.link === base && opts.held)) return false
      const w = mul3(at, MM)
      let p: V3
      if (h.link) p = toBuilt(h.link, w)
      else {
        const o = drivenPose(h.follower!.motion, v - plan.base)
        p = rotate(inv(o.q), sub3(toBuilt(base, w), mul3(o.t, MM)))
      }
      hand = { ...h, p, to: w, last: w }
      return true
    },
    drag(to) {
      if (hand) hand.to = mul3(to, MM)
    },
    release() {
      hand = undefined
    },
    push(list) {
      pushes = list.map((x) => {
        const h = holdOf(x.body)
        if (!h) throw new Error(`push: no body "${x.body}"`)
        return { ...h, p: mul3(x.at, MM), force: x.force }
      })
    },
    value: () => v,
    state() {
      const q = quat(base.rb)
      const up = rotate(q, [0, 0, 1])
      return {
        base: { q, t: mul3(sub3(from(base.rb.translation()), base.mass.c), 1 / MM) },
        tilt: Math.acos(Math.max(-1, Math.min(1, up[2]))) / RAD,
        joints: links.filter((l) => l.kind).map((l) => ({ body: l.names[0], kind: l.kind!, amount: l.amount / (l.kind === 'rotate' ? RAD : MM) })),
      }
    },
    dispose() {
      world.free()
    },
  }
}

function lowest(m: MeshData): number {
  let z = Infinity
  for (let i = 2; i < m.vertices.length; i += 3) z = Math.min(z, m.vertices[i])
  return z
}

/** The turn from Rapier's cylinder axis (Y) to an axis. */
function yTo(a: V3) {
  if (a[1] < -0.999999) return { x: 1, y: 0, z: 0, w: 0 }
  const n = Math.hypot(a[2], a[0], 1 + a[1])
  return { x: a[2] / n, y: 0, z: -a[0] / n, w: (1 + a[1]) / n }
}

/** A part that is round about its axle (a wheel, a gear) as a cylinder, so it rolls and does not rattle over its facets. */
function wheelOf(m: MeshData, axis: V3, origin: V3): { r: number; half: number; at: V3 } | undefined {
  let r = 0
  const pts: { r: number; h: number; d: V3 }[] = []
  for (let i = 0; i < m.vertices.length; i += 3) {
    const p = sub3([m.vertices[i] * MM, m.vertices[i + 1] * MM, m.vertices[i + 2] * MM], origin)
    const h = dot3(p, axis)
    const d = sub3(p, mul3(axis, h))
    const l = len3(d)
    r = Math.max(r, l)
    pts.push({ r: l, h, d })
  }
  if (!(r > 0)) return undefined
  const u: V3 = Math.abs(axis[0]) < 0.9 ? cross3(axis, [1, 0, 0]) : cross3(axis, [0, 1, 0])
  const w = cross3(axis, u)
  const bins = new Set<number>()
  let [lo, hi] = [Infinity, -Infinity]
  for (const p of pts) {
    if (p.r < r * 0.97) continue
    bins.add(Math.floor(((Math.atan2(dot3(p.d, w), dot3(p.d, u)) + Math.PI) / (2 * Math.PI)) * 12) % 12)
    lo = Math.min(lo, p.h)
    hi = Math.max(hi, p.h)
  }
  if (bins.size < 12 || hi - lo < r * 0.01) return undefined
  return { r, half: (hi - lo) / 2, at: add3(origin, mul3(axis, (lo + hi) / 2)) }
}
