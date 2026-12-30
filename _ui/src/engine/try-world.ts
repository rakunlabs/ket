// Trying a design by hand: the assembly as a physical object that is pushed
// and pulled. Bodies that do not move against each other are one rigid base,
// free on the floor or held in place. Joints hang on it: the ones Play
// drives share one coordinate (the driven parameter), so gears, cams and
// linkages keep their ratios whichever part is pushed; other joint mates
// swing freely. Motors (rig.ts) push a joint with what torque they have, and
// screws turn in their thread until they clamp. Units inside Rapier are metres and kilograms.

import RAPIER from '@dimforge/rapier3d-compat'

import { bodies as visibleBodies, type Doc } from './doc'
import type { MeshData } from './kernel'
import type { ScrewPlan } from './rig'
import { amountOf, type BodyMotion, type MotionPlan, type V3 } from './motion'
import { drivenPose, faceSlabs, type Pose, rotate } from './physics'
import { catalogueMass } from './std-mass'
import { createScrew } from './screw'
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

/** What a motor does now. Targets in SI: rad, m, rad/s, m/s, N·m, N. */
export interface Drive {
  mode: 'speed' | 'position' | 'force'
  target: number
  on: boolean
  /** Share of the holding torque the brake gives, 0..1. */
  brake: number
}

export interface JointNow {
  kind: 'rotate' | 'slide'
  /** Degrees or mm: the mate's own value, else from as built. A screw: tightened from as built. */
  amount: number
  /** Degrees/s or mm/s. */
  speed: number
  /** The line it turns about where it is now, positive turns by the right hand. */
  axis: V3
  origin: V3
}

export interface ScrewNow {
  body: string
  /** mm to go until it seats (0 when seated) and clamp force, N. */
  gap: number
  clamp: number
  /** Torque it takes now, N·m. */
  torque: number
  state: 'loose' | 'seated' | 'out' | 'yielded'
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
  /** Turns a body about its joint by hand: this far (degrees) from where it was taken, with up to this torque (N·m). Undefined lets go; false when it has no turning joint. */
  turn(body: string | undefined, angle?: number, torque?: number): boolean
  /** The screw a body is or moves with, whether it is at an end of its travel, and whether it is stuck (there, or clamping); undefined for other bodies. */
  threaded(body: string): { screw: string; end: boolean; left: boolean; stuck: boolean } | undefined
  /** Sets what an actuator of the rig does until the next call. */
  drive(name: string, d: Drive): void
  /** Torque (N·m or N) an actuator gives, and whether its load holds it still. */
  motor(name: string): { torque: number; stalled: boolean }
  joint(body: string): JointNow | undefined
  screws(): ScrewNow[]
  /** Where a point of a body (mm, as built) is now; without one, its middle. */
  point(body: string, at?: V3): V3
  /** Whether a loose body touches a part, another loose body or the floor, or a part touches the floor. */
  touching(body: string, other?: string): boolean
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
  joint?: RAPIER.UnitImpulseJoint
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
  // Several passes, or the torque read back from a joint motor is too high.
  if (plan.rig) {
    world.numInternalPgsIterations = 4
    // Stiff contacts: with Rapier's soft default a gripper's jaws sink through a light part.
    world.integrationParameters.contact_natural_frequency = 240
  }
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
  const rig = plan.rig
  const screws = (rig?.screws ?? []).filter((x) => mesh.has(x.body)).map((x) => ({ plan: x, run: createScrew(x) }))
  /** Bodies that go with a screw: turning with it, or only pushed along by it. */
  const riding = new Map<string, { screw: string; turns: boolean }>()
  const timeline = timelineScrews(plan, new Set([...mesh.keys()].filter((n) => !screws.some((x) => x.plan.body === n))))
  for (const p of timeline.screws) screws.push({ plan: p, run: createScrew(p) })
  for (const [n, r] of timeline.riding) riding.set(n, r)
  const screwOf = new Map(screws.map((x) => [x.plan.body, x]))
  const moves = new Map(plan.moves.filter((m) => mesh.has(m.body) && !screwOf.has(m.body) && !riding.has(m.body)).map((m) => [m.body, m]))
  // A mate may name a feature that later steps changed; its body is the one that carries the motion on.
  const shown = (n: string) => rig?.alias[n] ?? n
  const rows = plan.mates.map((r) => ({ ...r, body: shown(r.body), to: shown(r.to) })).filter((r) => mesh.has(r.body) && !screwOf.has(r.body))
  // A mated joint with its own motor is a joint of its own, also when Play would carry it along or drive it alone.
  const ridesOn = (n: string) => {
    const out = new Set<string>()
    for (let again = true; again; ) {
      again = false
      for (const r of rows) if (r.body !== n && !out.has(r.body) && (r.to === n || out.has(r.to))) again = !!out.add(r.body)
    }
    return out
  }
  for (const r of rows) {
    if (r.dof !== 1 || r.solved || moves.get(r.body)?.from !== 'mate' || !rig?.actuators.some((a) => a.body === r.body)) continue
    const riders = ridesOn(r.body)
    const coupled = r.driven && [...moves.keys()].some((n) => n !== r.body && (!riders.has(n) || rows.some((x) => x.body === n && x.driven)))
    if (coupled) continue
    moves.delete(r.body)
    for (const n of riders) {
      if (moves.get(n)?.from !== 'mate') continue
      if (rows.some((x) => x.body === n && x.driven) && !rig.actuators.some((a) => a.body === n)) notes.push(`"${n}" rides on the motor joint "${r.body}", so it does not follow ${plan.param} here; give it its own actuator`)
      moves.delete(n)
    }
  }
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
  const baseNames = [...mesh.keys()].filter((n) => !moves.has(n) && !onFree.has(n) && !looseSet.has(n) && !screwOf.has(n) && !riding.has(n))
  /** Screws add their weight to the part that holds them. */
  const screwsIn = (names: string[]) => screws.filter((x) => (x.plan.into && mesh.has(x.plan.into) ? names.includes(x.plan.into) : names === baseNames)).flatMap((x) => [x.plan.body, ...[...riding].filter(([, r]) => r.screw === x.plan.body).map(([n]) => n)])
  const links: Link[] = []
  const linkOf = new Map<string, Link>()
  const addLink = (names: string[], dynamic: boolean, joint?: Pick<Link, 'kind' | 'axis' | 'origin' | 'parent' | 'motion' | 'limits'>): Link => {
    const mass = addMass([...names, ...screwsIn(names)].map(weigh))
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
      l.joint = j as RAPIER.UnitImpulseJoint
      if (joint.limits) l.joint.setLimits(...joint.limits)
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
  for (const names of complex.values()) followers.push({ names, motion: moves.get(names[0])!, mass: addMass([...names, ...screwsIn(names)].map(weigh)) })
  if (followers.length) notes.push(`${followers.flatMap((f) => f.names).join(', ')} follow${followers.length === 1 && followers[0].names.length === 1 ? 's' : ''} the mechanism and can be pulled, but ${followers.length === 1 ? 'does' : 'do'} not touch the floor or loose bodies`)
  // Free joints: the ones on the base first, then those on them.
  const waiting = new Set(free.keys())
  for (let again = true; again && waiting.size; ) {
    again = false
    for (const n of waiting) {
      const r = free.get(n)!
      const parent = linkOf.get(r.to) ?? (onFree.has(r.to) ? undefined : base)
      if (!parent) continue
      if (!linkOf.has(r.to) && followers.some((f) => f.names.includes(r.to))) notes.push(`"${n}" is on "${r.to}", which follows the mechanism; here its joint hangs on the still parts`)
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

  // ── Motors ──
  interface Motor extends Drive {
    body: string
    torque?: number
    speed?: number
    locks: boolean
    hold?: number
    /** Torque it gave in the last step (smoothed), and whether it is held still. */
    gives: number
    stalled: boolean
  }
  const IDEAL = 1e6
  const motors = new Map<string, Motor>((rig?.actuators ?? []).map((a) => [a.name, { body: a.body, torque: a.torque, speed: a.speed, locks: !!a.self_locking, mode: a.mode, target: 0, on: false, brake: 0, gives: 0, stalled: false }]))
  /** The hand on a knob or a screw driver: a position motor that comes and goes. */
  let twist: (Motor & { from: number }) | undefined
  const allMotors = () => (twist ? [...motors.values(), twist] : [...motors.values()])
  /** The speed a motor wants, and the most torque it has for that (SI). */
  const aim = (m: Motor, now: number, speed: number): { want: number; max: number } => {
    const stall = m.torque ?? IDEAL
    const holds = m.locks && (!m.on || (m.mode !== 'position' && m.target === 0))
    if (!m.on || holds) {
      const max = holds ? IDEAL : stall * Math.min(1, Math.max(0, m.brake))
      if (!max) m.hold = undefined
      else m.hold ??= now
      return { want: max ? (m.hold! - now) * 20 : 0, max }
    }
    m.hold = undefined
    if (m.mode === 'force') {
      const f = Math.sign(m.target) * Math.min(stall, Math.abs(m.target))
      return { want: Math.sign(f) * (m.speed ?? 1000), max: Math.abs(f) }
    }
    const top = m.speed ?? Infinity
    const raw = m.mode === 'speed' ? m.target : (m.target - now) * 12
    const want = Math.sign(raw) * Math.min(top, Math.abs(raw))
    // Torque falls from stall to nothing at the no-load speed; slowing down has all of it.
    return { want, max: stall * Math.min(1, Math.max(0, 1 - (Math.sign(want - speed) * speed) / top)) }
  }
  const felt = (m: Motor, torque: number, want: number, max: number, speed: number) => {
    m.gives += (torque - m.gives) * 0.08
    m.stalled = m.on && max < IDEAL && Math.abs(want) > 1e-3 && Math.abs(torque) > max * 0.95 && Math.abs(speed) < Math.abs(want) * 0.05
  }
  const relSpeed = (l: Link) => {
    const axis = rotate(quat(l.parent!.rb), l.axis)
    return l.kind === 'rotate' ? dot3(sub3(from(l.rb.angvel()), from(l.parent!.rb.angvel())), axis) : dot3(sub3(from(l.rb.linvel()), from(l.parent!.rb.velocityAtPoint(l.rb.translation()))), axis)
  }
  const zero = new Map(rows.filter((r) => r.dof === 1).map((r) => [r.body, r.kind === 'slider' ? r.offset * MM : r.angle * RAD]))
  /** What a free joint moves: itself and everything hanging on it, about its axis. */
  const carried = new Map<Link, number>()
  for (const l of links) {
    if (!l.joint || l.motion) continue
    const under = links.filter((x) => { for (let p: Link | undefined = x; p; p = p.parent) if (p === l) return true; return false })
    carried.set(l, under.reduce((sum, x) => sum + (l.kind === 'rotate' ? about(x.mass, l.axis, l.origin) : x.mass.m), 0))
  }
  /** Kilograms of loose bodies resting on a joint's parts (or on each other there): a motor must be stiff for them too. */
  const loadOn = (l: Link): number => {
    if (!plan.physics.length) return 0
    const seen = new Set<Link>([...links.filter((x) => { for (let p: Link | undefined = x; p; p = p.parent) if (p === l) return true; return false })])
    let kg = 0
    for (const x of seen) {
      for (let i = 0; i < x.rb.numColliders(); i++) {
        world.contactPairsWith(x.rb.collider(i), (o) => {
          const y = looseLinks.get(o.parent()?.handle ?? -1)
          if (!y || seen.has(y)) return
          seen.add(y)
          kg += y.mass.m
        })
      }
    }
    return kg
  }
  const looseLinks = new Map(links.filter((l) => looseSet.has(l.names[0])).map((l) => [l.rb.handle, l]))
  const freeMotors = new Map<Link, { m: Motor; want: number; max: number; stiff: number; to: number }>()
  /** Motors on joints of their own push through Rapier, which also gives the reaction to what carries them. */
  const pushFree = () => {
    for (const l of carried.keys()) {
      const m = allMotors().filter((x) => linkOf.get(x.body) === l).at(-1)
      const was = freeMotors.get(l)
      if (!m) {
        if (was) { l.joint!.setMotorMaxForce(0); freeMotors.delete(l) }
        continue
      }
      const a = aim(m, l.amount + (zero.get(m.body) ?? 0), relSpeed(l))
      const inertia = Math.max(carried.get(l)!, 1e-10)
      const load = loadOn(l) * (l.kind === 'rotate' ? l.arm * l.arm : 1)
      let stiff = (inertia + load) * 400
      // A force is given in full until close to the top speed.
      if (m.on && m.mode === 'force' && a.want) stiff = Math.max(stiff, (a.max / Math.abs(a.want)) * 10)
      // The limit follows the torque-speed line no faster than the link itself speeds up: a strong motor on a light link would chatter.
      if (was?.m === m && m.speed && m.torque && a.max < IDEAL) a.max = was.max + (a.max - was.max) / (1 + ((m.torque / m.speed) * STEP) / (inertia + load))
      // What the load bends the speed by, added: the joint reaches its place under load.
      const lag = a.max && m.mode !== 'force' ? Math.max(-a.max, Math.min(a.max, m.gives)) / stiff : 0
      const to = a.want + lag
      l.joint!.configureMotorModel(RAPIER.MotorModel.ForceBased)
      l.joint!.configureMotorVelocity(to, a.max ? stiff : 0)
      l.joint!.setMotorMaxForce(a.max)
      freeMotors.set(l, { m, ...a, stiff, to })
    }
  }
  const feelFree = () => {
    for (const [l, f] of freeMotors) {
      const speed = relSpeed(l)
      felt(f.m, Math.max(-f.max, Math.min(f.max, f.stiff * (f.to - speed))), f.want, f.max, speed)
    }
  }
  const turnScrews = () => {
    for (const x of screws) {
      const m = allMotors().filter((y) => y.body === x.plan.body && y.on).at(-1)
      const now = x.run.angle
      if (!m) { x.run.rest(); continue }
      const { want, max } = aim(m, now, x.run.speed)
      felt(m, x.run.turn(want * STEP, max, STEP), want, max, x.run.speed)
    }
  }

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
    let motor = 0
    // Plain forces first, so a motor that keeps a speed answers them in the same step.
    for (const m of allMotors().sort((x, y) => Number(y.mode === 'force') - Number(x.mode === 'force'))) {
      const mv = linkOf.get(m.body)?.motion ?? followers.find((f) => f.names.includes(m.body))?.motion
      if (!mv) continue
      const r = ratio(mv)
      const speed = r * vdot
      const a = aim(m, amountOf(mv, v - plan.base) * toSI(mv) + (zero.get(m.body) ?? 0), speed)
      // At a dead point (a crank slide at its end) the motor cannot move the mechanism.
      if (!a.max || Math.abs(r) < 1e-9) {
        felt(m, 0, a.want, a.max, speed)
        m.stalled = m.on && a.max > 0 && Math.abs(a.want) > 1e-3
        continue
      }
      const goal = a.want / r
      const need = sum * goal + Math.sign(goal) * drag - top
      let most = a.max * Math.abs(r) * STEP
      if (m.on && m.speed && m.torque && m.mode !== 'force' && a.max < IDEAL) {
        // The torque-speed line at the speed this step ends with: with the speed before it, light gears would chatter.
        const stall = m.torque * Math.abs(r) * STEP
        const slope = (stall * Math.abs(r)) / (m.speed * sum)
        most = Math.max(0, Math.min(stall, (stall * (1 - (Math.sign(need) * Math.abs(r) * (top - Math.sign(goal) * drag)) / (m.speed * sum))) / (1 + slope)))
      }
      const give = Math.max(-most, Math.min(most, need))
      top += give
      motor += give
      felt(m, give / r / STEP, a.want, most / Math.abs(r) / STEP, speed)
    }
    vdot = (Math.sign(top) * Math.max(0, Math.abs(top) - drag) / sum) * Math.exp(-0.2 * STEP)
    // The motors sit on the still parts: what they give the joints pushes back there.
    if (motor && !opts.held)
      for (const s of state) {
        const back = v3(mul3(s.axis, (-motor * s.l.inertia * s.r) / sum))
        if (s.l.kind === 'rotate') base.rb.applyTorqueImpulse(back, true)
        else base.rb.applyImpulseAtPoint(back, s.l.rb.translation(), true)
      }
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
  const slow = (motored: boolean) => {
    for (const l of links) {
      // Before the step where a motor answers it, after it elsewhere.
      if (!l.parent || l.motion || freeMotors.has(l) !== motored) continue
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
    const screw = screwOf.get(riding.get(body)?.screw ?? body)
    if (screw) return screw.plan.into ? holdOf(screw.plan.into) : { link: base }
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
    // A force over the whole step, not a knock at its start: friction and grips hold against it.
    if (h.link) return void h.link.rb.addForceAtPoint(v3(force), v3(at), true)
    // What the mechanism gives way to turns it; the rest is carried by the base.
    pending += dot3(rotate(inv(quat(base.rb)), impulse), followAt(h.follower!.motion, h.p).dp)
    if (!opts.held) base.rb.addForceAtPoint(v3(force), v3(at), true)
  }
  let hand: (Hold & { to: V3; last: V3 }) | undefined
  let pushes: (Hold & { force: V3 })[] = []

  /** Pose of a link's or follower's bodies (mm). */
  const poseOf = (l: Link): Pose => {
    const q = quat(l.rb)
    return { q, t: mul3(sub3(from(l.rb.translation()), rotate(q, l.mass.c)), 1 / MM) }
  }
  const after = (b: Pose, o: Pose): Pose => {
    const [ax, ay, az, aw] = b.q
    const [bx, by, bz, bw] = o.q
    return { q: [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz], t: add3(rotate(b.q, o.t), b.t) }
  }
  const poseNow = (body: string): Pose => {
    const ride = riding.get(body)
    if (ride?.turns) return poseNow(ride.screw)
    if (ride) {
      const s = screwOf.get(ride.screw)!
      return after(poseOf(base), { q: [0, 0, 0, 1], t: mul3(s.plan.axis, (s.run.angle * s.plan.pitch) / (2 * Math.PI)) })
    }
    const x = screwOf.get(body)
    if (x) return after(x.plan.into && x.plan.into !== body ? poseNow(x.plan.into) : poseOf(base), x.run.pose())
    const l = linkOf.get(body)
    if (l) return poseOf(l)
    const f = followers.find((y) => y.names.includes(body))
    return f ? after(poseOf(base), drivenPose(f.motion, v - plan.base)) : poseOf(base)
  }
  const put = (p: Pose, at: V3): V3 => add3(rotate(p.q, at), p.t)
  const middle = new Map<string, V3>()
  const middleOf = (body: string): V3 => {
    let c = middle.get(body)
    if (!c) {
      const m = mesh.get(body)
      if (!m) throw new Error(`no body "${body}"`)
      const a: V3 = [Infinity, Infinity, Infinity]
      const b: V3 = [-Infinity, -Infinity, -Infinity]
      m.vertices.forEach((x, i) => { a[i % 3] = Math.min(a[i % 3], x); b[i % 3] = Math.max(b[i % 3], x) })
      middle.set(body, (c = mul3(add3(a, b), 0.5)))
    }
    return c
  }
  const jointNow = (of: string): JointNow | undefined => {
    const body = turnedBy(of)
    const x = screwOf.get(body)
    if (x) {
      const p = poseNow(x.plan.into && x.plan.into !== body ? x.plan.into : '')
      return { kind: 'rotate', amount: x.run.angle / RAD, speed: x.run.speed / RAD, axis: rotate(p.q, mul3(x.plan.axis, x.plan.left ? -1 : 1)), origin: put(p, x.plan.origin) }
    }
    const l = linkOf.get(body)
    const mv = l?.motion ?? followers.find((f) => f.names.includes(body))?.motion
    const at = zero.get(body) ?? 0
    if (mv) {
      const p = mv.then ? after(poseOf(base), drivenPose(mv.then, v - plan.base)) : poseOf(base)
      const unit = toSI(mv)
      return { kind: mv.kind, amount: amountOf(mv, v - plan.base) + at / unit, speed: (ratio(mv) * vdot) / unit, axis: rotate(p.q, mv.axis), origin: put(p, mv.origin) }
    }
    if (!l?.kind) return undefined
    const p = poseOf(l.parent!)
    const unit = l.kind === 'rotate' ? RAD : MM
    return { kind: l.kind, amount: (l.amount + at) / unit, speed: relSpeed(l) / unit, axis: rotate(p.q, l.axis), origin: put(p, mul3(l.origin, 1 / MM)) }
  }

  const turnedBy = (body: string) => { const r = riding.get(body); return r?.turns ? r.screw : body }

  let acc = 0
  return {
    notes,
    mass: total,
    step(dt) {
      acc += Math.min(dt, 0.1)
      for (let n = 0; acc >= STEP && n < 30; n++) {
        acc -= STEP
        for (const l of links) {
          l.rb.resetForces(false)
          l.rb.resetTorques(false)
        }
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
        slow(true)
        pushFree()
        world.step()
        feelFree()
        couple()
        turnScrews()
        slow(false)
        for (const l of links) if (l.parent && !l.motion) jointAmount(l)
      }
      if (acc > STEP) acc = 0
    },
    poses() {
      const out = new Map<string, Pose>()
      for (const l of links) {
        const p = poseOf(l)
        for (const n of l.names) out.set(n, p)
      }
      for (const f of followers) for (const n of f.names) out.set(n, poseNow(n))
      for (const x of screws) out.set(x.plan.body, poseNow(x.plan.body))
      for (const n of riding.keys()) out.set(n, poseNow(n))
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
    turn(of, angle = 0, torque) {
      if (!of) {
        twist = undefined
        return true
      }
      const body = turnedBy(of)
      const j = twist?.body === body ? undefined : jointNow(body)
      if (j) {
        if (j.kind !== 'rotate') return false
        // Faster than a hand turns only for screws: a screwdriver spun between the fingers.
        twist = { body, torque, speed: screwOf.has(body) ? 40 : 15, locks: false, mode: 'position', target: 0, on: true, brake: 0, gives: 0, stalled: false, from: j.amount * RAD }
      }
      if (twist?.body !== body) return false
      twist.torque = torque
      twist.target = twist.from + angle * RAD
      return true
    },
    threaded(body) {
      const x = screwOf.get(riding.get(body)?.screw ?? body)
      if (!x) return undefined
      const at = (x.run.angle * x.plan.pitch) / (2 * Math.PI)
      const end = !!x.plan.stops && (at <= x.plan.stops[0] + 1e-6 || at >= x.plan.stops[1] - 1e-6)
      return { screw: x.plan.body, left: x.plan.left, end, stuck: end || (!x.plan.stops && x.run.now().state !== 'loose') }
    },
    drive(name, d) {
      const m = motors.get(name)
      if (!m) throw new Error(`no actuator "${name}"; there are: ${[...motors.keys()].join(', ') || '(none)'}`)
      Object.assign(m, d)
    },
    motor(name) {
      const m = motors.get(name)
      return { torque: m?.gives ?? 0, stalled: !!m?.stalled }
    },
    joint: jointNow,
    screws: () => screws.filter((x) => !x.plan.stops).map((x) => ({ body: x.plan.body, ...x.run.now() })),
    point: (body, at) => put(poseNow(body), at ?? middleOf(body)),
    touching(body, other) {
      const l = linkOf.get(body)
      if (!l) return false
      let hit = false
      for (let i = 0; i < l.rb.numColliders() && !hit; i++) {
        const c = l.rb.collider(i)
        world.contactPairsWith(c, (o) => {
          const rb = o.parent()
          const with_ = links.find((x) => x.rb.handle === rb?.handle)
          if (hit || rb?.handle === l.rb.handle || (other !== undefined && (other === 'floor' ? rb?.handle !== fixed.handle : !with_?.names.includes(other)))) return
          world.contactPair(c, o, (m) => { if (m.numContacts() > 0) hit = true })
        })
      }
      return hit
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

/**
 * A drive that only plays an animation (every motion an expression of a
 * time) couples nothing: by hand each screw in it (a rotate joint with
 * lead) turns alone, as far as the animation takes it, and carries what
 * makes the same movement.
 */
function timelineScrews(plan: MotionPlan, names: Set<string>): { screws: ScrewPlan[]; riding: Map<string, { screw: string; turns: boolean }> } {
  const screws: ScrewPlan[] = []
  const riding = new Map<string, { screw: string; turns: boolean }>()
  const moves = plan.moves.filter((m) => names.has(m.body))
  if (!moves.length || moves.some((m) => m.from !== 'joint' || m.curve?.kind !== 'expr' || m.orbit)) return { screws, riding }
  const [from_, to] = plan.range ?? [plan.base, plan.base + 360]
  const samples = Array.from({ length: 401 }, (_, i) => from_ + ((to - from_) * i) / 400 - plan.base)
  const travel = (m: BodyMotion) => samples.map((d) => amountOf(m, d))
  const same = (a: BodyMotion, b: BodyMotion) => {
    const pose = (m: BodyMotion, d: number) => { const p = drivenPose(m, d); return [...p.q, ...p.t] }
    return samples.every((d) => { const q = pose(b, d); return pose(a, d).every((x, i) => Math.abs(x - q[i]) < 1e-3) })
  }
  const known: { m: BodyMotion; path: number[]; axis: V3 }[] = []
  for (const m of moves) {
    const s = m.then
    if (m.kind !== 'rotate' || s?.kind !== 'slide' || s.then || Math.abs(dot3(m.axis, s.axis)) < 0.9999) continue
    const twin = known.find((k) => same(k.m, m))
    if (twin) { riding.set(m.body, { screw: twin.m.body, turns: true }); continue }
    const turns = travel(m)
    const path = travel(s)
    const at = turns.reduce((b, x, i) => (Math.abs(x) > Math.abs(turns[b]) ? i : b), 0)
    if (Math.abs(turns[at]) < 1 || Math.abs(path[at]) < 1e-6) continue
    const lead = (path[at] / turns[at]) * 360
    known.push({ m, path, axis: s.axis })
    screws.push({
      body: m.body, axis: s.axis, origin: m.origin, left: lead * dot3(m.axis, s.axis) < 0, pitch: Math.abs(lead),
      seat: 0, start: 0, engagement: 0, stiffness: 0, tighten: 0, loosen: 0, running: 0.002, yield: Infinity,
      stops: [Math.min(0, ...path), Math.max(0, ...path)],
    })
  }
  for (const m of moves) {
    if (m.kind !== 'slide' || m.then) continue
    const path = travel(m)
    if (!path.some((x) => Math.abs(x) > 1e-3)) continue
    const by = known.find((k) => Math.abs(dot3(k.axis, m.axis)) > 0.9999 && path.every((x, i) => Math.abs(x * Math.sign(dot3(k.axis, m.axis)) - k.path[i]) < 1e-3))
    if (by) riding.set(m.body, { screw: by.m.body, turns: false })
  }
  return { screws, riding }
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
