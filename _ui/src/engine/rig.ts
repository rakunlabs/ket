// The rig: what makes a design run in Try it. Actuators drive joints with a
// real torque and speed, screws turn in their thread and clamp, sensors read
// the running machine and controls are its panel. This file resolves the
// document's rig against the built model; try-world.ts runs the physics and
// rig-run.ts the panel and the expressions.

import { ACTUATORS, actuatorKey } from './actuators'
import { type Actuator, type Control, type Doc, type Rig, type Sensor, bodies, placeChain } from './doc'
import { namesIn } from './expr'
import type { MotionPlan, V3 } from './motion'
import { SERVOS, servoKey, servoTorque } from './servos'
import { METRIC_SIZES } from './stdparts'
import { len3, mul3 } from './vec3'

/** An actuator with its limits in SI: N·m and rad/s (N and m/s on a slide). */
export interface ActuatorPlan extends Omit<Actuator, 'torque' | 'speed'> {
  joint: 'rotate' | 'slide'
  /** Undefined: as strong (fast) as needed. */
  torque?: number
  speed?: number
}

export interface ScrewPlan {
  body: string
  into?: string
  /** Unit direction it moves when tightened, and a point on the axis (mm). */
  axis: V3
  origin: V3
  left: boolean
  pitch: number
  /** Travel (mm) from as built to seated, and where Try it starts. */
  seat: number
  start: number
  engagement: number
  /** N per mm of travel past the seat. */
  stiffness: number
  /** N·m per N of clamp force, turning tighter and looser. */
  tighten: number
  loosen: number
  running: number
  /** A screw known only from its motion: it turns between these travels (mm from as built) and does not clamp. */
  stops?: [number, number]
  /** Clamp force where a class 8.8 screw yields, N. */
  yield: number
}

export interface RigPlan {
  title?: string
  held: boolean
  actuators: ActuatorPlan[]
  sensors: Sensor[]
  controls: Control[]
  screws: ScrewPlan[]
  /** Parameter values the expressions may use. */
  params: Record<string, number>
  /** A mated body that later steps changed in place → the visible body. */
  alias: Record<string, string>
}

/** The thread frame and size of a library screw or bolt. */
export interface ScrewFrame {
  axis: V3
  origin: V3
  d: number
  pitch: number
  head_d: number
}

/** Words the expressions know besides parameters, controls and sensors. */
export const RIG_TIME = 't'

const known = (doc: Doc) => new Set([RIG_TIME, ...doc.parameters.map((p) => p.name), ...(doc.rig?.controls ?? []).map((c) => c.name), ...(doc.rig?.sensors ?? []).map((s) => s.name)])

/** Expressions that use a name nothing defines (yet). */
export function rigUnknowns(doc: Doc): string[] {
  const names = known(doc)
  const out: string[] = []
  for (const x of [...(doc.rig?.controls ?? []), ...(doc.rig?.sensors ?? [])]) if (doc.parameters.some((p) => p.name === x.name)) out.push(`"${x.name}" is a parameter and a control or sensor; expressions read the control or sensor, so rename one`)
  const look = (where: string, e: string | undefined) => {
    if (e === undefined) return
    for (const n of new Set(namesIn(e))) if (!names.has(n)) out.push(`${where} = "${e}": "${n}" is no control, sensor or parameter`)
  }
  for (const a of doc.rig?.actuators ?? []) {
    look(`actuator ${a.name} command`, a.command)
    look(`actuator ${a.name} power`, a.power)
    look(`actuator ${a.name} brake`, a.brake)
  }
  for (const s of doc.rig?.sensors ?? []) look(`sensor ${s.name}`, s.expr)
  return out
}

export function rigPlan(doc: Doc, params: Map<string, number>, plan: MotionPlan, frame: (body: string) => ScrewFrame | undefined): RigPlan {
  const rig = doc.rig!
  const problems = plan.problems
  const visible = new Set(bodies(doc).map((f) => f.name))
  const alias: Record<string, string> = {}
  const shown = (n: string) => {
    if (visible.has(n)) return n
    const end = placeChain(doc, n).at(-1)?.name
    if (end && visible.has(end)) return (alias[n] = end)
    return n
  }
  for (const r of plan.mates) { shown(r.body); shown(r.to) }

  const screws: ScrewPlan[] = []
  for (const s of rig.screws ?? []) {
    const body = shown(s.body)
    if (!visible.has(body)) { problems.push(`screw "${s.body}": not a visible body`); continue }
    const lib = frame(body)
    const size = s.size ? METRIC_SIZES[s.size.toUpperCase()] : undefined
    const d = s.d ?? size?.d ?? lib?.d
    const pitch = s.pitch ?? size?.pitch ?? lib?.pitch
    const axis = s.axis ?? lib?.axis
    const origin = s.origin ?? lib?.origin
    if (!d || !pitch || !axis || !origin) { problems.push(`screw "${s.body}": give ${[!d || !pitch ? 'size (or d and pitch)' : '', !axis ? 'axis (the way it moves when tightened)' : '', !origin ? 'origin' : ''].filter(Boolean).join(', ')}; only library screws and bolts (std_part) know theirs`); continue }
    const intoScrew = !!s.into && rig.screws!.some((x) => shown(x.body) === shown(s.into!))
    if (intoScrew) problems.push(`screw "${s.body}": into "${s.into}" is a screw itself; name the part that holds both (it is held by the still parts)`)
    if (s.into && !visible.has(shown(s.into))) problems.push(`screw "${s.body}": into "${s.into}" is not a visible body; it is held by the still parts`)
    const head = s.head_d ?? lib?.head_d ?? d * 1.8
    const mu = s.friction ?? 0.15
    const engagement = s.engagement ?? d * 1.5
    const seat = s.to_seat ?? 0
    const out = s.start_out ?? seat
    if (out > engagement) problems.push(`screw "${s.body}": it starts ${out} mm out, but only ${engagement} mm of thread hold it; it starts at the end of the thread`)
    const grip = s.grip ?? d * 2
    const stress = (Math.PI / 4) * (d - 0.9382 * pitch) ** 2
    const spread = head + 0.3 * grip
    const bolt = (205_000 * stress) / (grip + 0.8 * d)
    const parts = ((s.clamped_E ?? 2300) * (Math.PI / 4) * Math.max(d * d, spread ** 2 - (1.1 * d) ** 2)) / grip
    const lead = pitch / (2 * Math.PI)
    const rub = (mu * (d - 0.6495 * pitch)) / (2 * Math.cos(Math.PI / 6)) + (mu * (head + 1.1 * d)) / 4
    screws.push({
      body,
      ...(s.into && !intoScrew && visible.has(shown(s.into)) ? { into: shown(s.into) } : {}),
      axis: mul3(axis, 1 / (len3(axis) || 1)),
      origin,
      left: !!s.left_hand,
      pitch,
      seat,
      start: seat - Math.min(out, engagement),
      engagement,
      stiffness: 1 / (1 / bolt + 1 / parts),
      tighten: (rub + lead) / 1000,
      loosen: Math.max(0, rub - lead) / 1000,
      running: s.running_torque ?? 0.002,
      yield: 640 * stress,
    })
  }

  const actuators: ActuatorPlan[] = []
  for (const a of rig.actuators ?? []) {
    const body = shown(a.body)
    const row = plan.mates.find((r) => shown(r.body) === body && r.dof > 0)
    const move = plan.moves.find((m) => m.body === body)
    const joint = screws.some((s) => s.body === body) ? 'rotate' : row?.dof === 1 ? (row.kind === 'slider' ? 'slide' : 'rotate') : move?.kind
    if (!visible.has(body)) { problems.push(`actuator ${a.name}: "${a.body}" is not a visible body`); continue }
    if (!joint) { problems.push(`actuator ${a.name}: "${a.body}" has no joint to drive; mate it with kind revolute or slider, make it a gear of a driven train, or give it a joint with set_motion`); continue }
    if (plan.physics.some((p) => p.name === body)) { problems.push(`actuator ${a.name}: "${a.body}" is a loose body; drive the part that pushes it`); continue }
    const { torque: ownTorque, speed: ownSpeed, ...rest } = a
    let torque = ownTorque
    let speed = ownSpeed === undefined ? undefined : joint === 'rotate' ? (ownSpeed * 2 * Math.PI) / 60 : ownSpeed / 1000
    if (a.part && joint === 'slide') problems.push(`actuator ${a.name}: part "${a.part}" turns, but "${a.body}" slides; give torque (N) and speed (mm/s)`)
    else if (a.part) {
      const lim = partLimits(a.part)
      torque ??= lim?.torque
      speed ??= lim?.speed
    }
    actuators.push({ ...rest, body, joint, ...(torque !== undefined ? { torque } : {}), ...(speed !== undefined ? { speed } : {}) })
  }

  const sensors = (rig.sensors ?? []).flatMap((s): Sensor[] => {
    const at = s.body && shown(s.body)
    const to = s.to && s.to !== 'floor' ? shown(s.to) : s.to
    for (const n of [at, to]) if (n && n !== 'floor' && !visible.has(n)) { problems.push(`sensor ${s.name}: "${n}" is not a visible body`); return [] }
    if (s.kind === 'torque' && !actuators.some((a) => a.name === s.actuator)) { problems.push(`sensor ${s.name}: no working actuator "${s.actuator}"`); return [] }
    if (s.kind === 'clamp' && !screws.some((x) => x.body === at)) { problems.push(`sensor ${s.name}: "${s.body}" is not a screw of set_screws`); return [] }
    const row = plan.mates.find((r) => shown(r.body) === at && r.dof === 1)
    const kind = screws.some((x) => x.body === at) ? 'rotate' : row ? (row.kind === 'slider' ? 'slide' : 'rotate') : plan.moves.find((m) => m.body === at)?.kind
    if ((s.kind === 'angle' || s.kind === 'position' || s.kind === 'speed') && !kind) { problems.push(`sensor ${s.name}: "${s.body}" has no joint; use kind coordinate for where a body is`); return [] }
    if (s.kind === 'angle' && kind === 'slide') { problems.push(`sensor ${s.name}: "${s.body}" slides; use kind position`); return [] }
    if (s.kind === 'position' && kind === 'rotate') { problems.push(`sensor ${s.name}: "${s.body}" turns; use kind angle`); return [] }
    const units: Partial<Record<Sensor['kind'], string>> = { angle: '°', position: 'mm', speed: kind === 'slide' ? 'mm/s' : 'rpm', torque: actuators.find((a) => a.name === s.actuator)?.joint === 'slide' ? 'N' : 'N·m', clamp: 'N', coordinate: 'mm', distance: 'mm', tilt: '°' }
    return [{ ...s, ...(at ? { body: at } : {}), ...(to ? { to } : {}), unit: s.unit ?? units[s.kind] ?? '' }]
  })
  problems.push(...rigUnknowns(doc))
  return { ...(rig.title ? { title: rig.title } : {}), held: rig.held ?? true, actuators, sensors, controls: rig.controls ?? [], screws, params: Object.fromEntries(params), alias }
}

/** Stall torque (N·m) and no-load speed (rad/s) of a library servo or actuator. */
export function partLimits(part: string): { torque: number; speed: number } | undefined {
  const a = actuatorKey(part)
  if (a) return { torque: ACTUATORS[a].peak_nm, speed: (ACTUATORS[a].noload_rpm * 2 * Math.PI) / 60 }
  const s = SERVOS[servoKey(part)]
  if (!s) return undefined
  return { torque: servoTorque(part).stall_nm, speed: Math.PI / 3 / s.speed.reduce((x, y) => (y.v > x.v ? y : x)).s60 }
}

export function renameInRig(rig: Rig, ren: (n: string) => string): Rig {
  return {
    ...rig,
    ...(rig.actuators ? { actuators: rig.actuators.map((a) => ({ ...a, body: ren(a.body) })) } : {}),
    ...(rig.sensors ? { sensors: rig.sensors.map((s) => ({ ...s, ...(s.body ? { body: ren(s.body) } : {}), ...(s.to ? { to: ren(s.to) } : {}) })) } : {}),
    ...(rig.screws ? { screws: rig.screws.map((s) => ({ ...s, body: ren(s.body), ...(s.into ? { into: ren(s.into) } : {}) })) } : {}),
  }
}

/** Takes what used deleted bodies out of the rig. */
export function dropFromRig(doc: Doc, gone: Set<string>) {
  const rig = doc.rig!
  if (rig.actuators) rig.actuators = rig.actuators.filter((a) => !gone.has(a.body))
  if (rig.sensors) rig.sensors = rig.sensors.filter((s) => !(s.body && gone.has(s.body)) && !(s.to && gone.has(s.to)))
  if (rig.screws) rig.screws = rig.screws.filter((s) => !gone.has(s.body)).map(({ into, ...s }) => (into && !gone.has(into) ? { ...s, into } : s))
}
