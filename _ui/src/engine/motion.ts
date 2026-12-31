// Motion: what moves when the driven parameter changes. The plan maps each
// moving body to a rigid motion (rotate about an axis, slide along one) as
// a function of the parameter, so playback just poses meshes; nothing is
// rebuilt. Most motions are linear (a rate per unit of the parameter);
// cams, geneva wheels and position expressions follow a curve; a planet
// gear also orbits. Gears, geneva pairs, cams and belts get their motion
// from their features; other bodies from motion joints. Physics bodies are
// listed for the simulator.

import { type Doc, type Expr, type Joint, type Parameter, bodies, effectiveParameters } from './doc'
import { evaluate, namesIn, num, resolveParameters } from './expr'
import { type GearState, GearError, gearStates } from './gears'
import { type LinkModel, linkMotion } from './linkage'
import { type MateInfo, type MateKind, JOINT_DOF, jointLimits, limitProblems } from './mates'
import { beltStates, camStates, genevaAngle, genevaStates } from './mechanisms'
import { type OrigamiState, easeInOut, facetMotion, facetOf } from './origami'
import type { RigPlan } from './rig'
import { type SoftPlan, softPlan } from './soft'
import { dot3 as dot, sub3 as sub } from './vec3'

export type V3 = [number, number, number]

/**
 * A nonlinear motion: the amount (degrees or mm) is f(at + rate·d) − f(at),
 * d = value − base. table: samples over one period, linear between them;
 * geneva: the wheel angle for a drive angle; expr: an expression of the
 * drive parameter (rate 1, at = base) with the other parameters fixed.
 */
export type Curve =
  | { kind: 'table'; period: number; values: number[]; rate: number; at: number }
  | { kind: 'geneva'; slots: number; k: number; rate: number; at: number }
  | { kind: 'expr'; expr: string; param: string; vars: Record<string, number>; rate: number; at: number; defs?: Parameter[] }
  /** 0 up to from, value from to on, at rest at both ends (an origami fold). */
  | { kind: 'ease'; from: number; to: number; value: number; rate: number; at: number }
  /** Values at from, from + step, ... (linear between); with period it repeats, adding drift each period (a link that turns all the way round), else it holds its end values. */
  | { kind: 'samples'; from: number; step: number; values: number[]; period?: number; drift?: number; rate: number; at: number }

export interface BodyMotion {
  body: string
  kind: 'rotate' | 'slide'
  axis: V3
  origin: V3
  /** Degrees or mm per unit of the parameter (ignored when curve is set). */
  rate: number
  curve?: Curve
  /** Also turns about this axis (a planet around its sun), degrees per unit, applied after the own motion. */
  orbit?: { axis: V3; origin: V3; rate: number }
  /** Then moves with this motion too (a mated body riding on the body it is mated to, or the slide of a cylindrical mate), applied after the own motion and orbit. */
  then?: BodyMotion
  /** Where it came from. */
  from: 'gear' | 'joint' | 'cam' | 'geneva' | 'belt' | 'mate' | 'fold'
}

/** A mate as get_mates and get_motion report it. */
export interface MateRow {
  body: string
  to: string
  kind: MateKind
  /** The fixed connector: hinge line (revolute, cylindrical) or slide direction (slider), world coordinates as built. */
  axis: V3
  origin: V3
  /** Values as built: degrees and mm. */
  angle: number
  offset: number
  /** Degrees of freedom the mate leaves (0 = placement only). */
  dof: number
  limits?: { angle?: [number, number]; offset?: [number, number] }
  /** Joint value follows the driven parameter. */
  driven: boolean
  /** The body moves in Play (its own joint and / or the body it is mated to). */
  moves: boolean
  /** The moving body it rides on, when it does. */
  rides_on?: string
  /** Values of the driven parameter where the joint stays within its limits (null = no end). */
  param_range?: [number | null, number | null]
  /** A solve mate of a closed loop: its value is solved from the driven one (Play follows the solve). */
  solved?: boolean
  /** A close joint: the body it closes the loop on. */
  closes_on?: string
}

export interface MotionPlan {
  param?: string
  speed: number
  mode: 'forever' | 'loop' | 'bounce'
  range?: [number, number]
  /** Value of the parameter in the document (the pose the meshes were built at). */
  base: number
  moves: BodyMotion[]
  physics: { name: string; density: number; friction: number; restitution: number; velocity: V3; spin: V3; soft?: SoftPlan }[]
  gravity: number
  floor: boolean
  /** Every mate: kind, bodies, axis, value, limits and whether it moves. */
  mates: MateRow[]
  /** Values of the driven parameter where every joint mate stays within its limits; Play bounces in it and sweep_motion sweeps it by default. */
  joint_range?: [number, number]
  /** Closed loops (solve / close mates): the model solve_linkage samples. */
  links?: LinkModel
  /** Motors, screws, sensors and controls for Try it. */
  rig?: RigPlan
  problems: string[]
}

const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

function curveValue(c: Curve, x: number): number {
  switch (c.kind) {
    case 'table': {
      const n = c.values.length
      const p = (((x % c.period) + c.period) % c.period) / (c.period / n)
      const i = Math.floor(p)
      const f = p - i
      return c.values[i % n] * (1 - f) + c.values[(i + 1) % n] * f
    }
    case 'geneva':
      return genevaAngle(c.slots, c.k, x)
    case 'ease':
      return c.value * easeInOut((x - c.from) / (c.to - c.from))
    case 'samples': {
      let u = x - c.from
      let add = 0
      if (c.period) {
        const k = Math.floor(u / c.period)
        u -= k * c.period
        add = k * (c.drift ?? 0)
      }
      const n = c.values.length
      const p = Math.max(0, Math.min(n - 1, u / c.step))
      const i = Math.min(n - 2, Math.floor(p))
      if (n < 2) return (c.values[0] ?? 0) + add
      const f = p - i
      return c.values[i] * (1 - f) + c.values[i + 1] * f + add
    }
    case 'expr': {
      if (!c.defs?.length) return evaluate(c.expr, (n) => (n === c.param ? x : c.vars[n]))
      // Parameters derived from the driven one follow it.
      const outer = (n: string) => (n === c.param ? x : c.vars[n])
      const derived = resolveParameters(c.defs, outer)
      return evaluate(c.expr, (n) => derived.get(n) ?? outer(n))
    }
  }
}

/** How far a body has turned (degrees) or slid (mm) at parameter offset d. */
export function amountOf(mv: BodyMotion, d: number): number {
  const c = mv.curve
  if (!c) return mv.rate * d
  try {
    return curveValue(c, c.at + c.rate * d) - curveValue(c, c.at)
  } catch {
    return 0
  }
}

/** The parameter that drives the model: the motion drive, or the first gear's (or mechanism's, or joint mate's) rotation parameter. */
function driveParam(doc: Doc): string | undefined {
  if (doc.motion?.drive?.param) return doc.motion.drive.param
  const isName = (e: unknown) => typeof e === 'string' && /^[A-Za-z_]\w*$/.test(e.trim())
  for (const f of doc.features) {
    if (f.type === 'gear' && !f.mesh && !f.coaxial && isName(f.rotation)) return (f.rotation as string).trim()
    if (f.type === 'cam' && isName(f.rotation)) return (f.rotation as string).trim()
    if (f.type === 'geneva' && f.part === 'drive' && isName(f.angle)) return (f.angle as string).trim()
    if (f.type === 'origami' && isName(f.at)) return (f.at as string).trim()
  }
  for (const f of doc.features) {
    if (!('mate' in f) || !f.mate || f.mate.solve) continue
    const d = JOINT_DOF[f.mate.kind]
    if (d.rotate && isName(f.mate.angle)) return (f.mate.angle as string).trim()
    if (d.slide && isName(f.mate.offset)) return (f.mate.offset as string).trim()
  }
  return undefined
}

/** Parameters whose value follows param (directly or through others). */
function dependents(doc: Doc, param: string): Set<string> {
  const ps = effectiveParameters(doc)
  const out = new Set<string>([param])
  for (let changed = true; changed; ) {
    changed = false
    for (const p of ps) {
      if (out.has(p.name) || typeof p.expr !== 'string') continue
      if (namesIn(p.expr).some((n) => out.has(n))) {
        out.add(p.name)
        changed = true
      }
    }
  }
  return out
}

/**
 * Motions of mated bodies: a revolute / cylindrical mate whose angle (a
 * slider / cylindrical whose offset) follows the driven parameter turns
 * (slides) about the fixed connector's axis as built; a body mated to a
 * moving body moves with it too. Mates come in feature order, so the body
 * mated to is done first and chains compose.
 */
function mateMotions(doc: Doc, params: Map<string, number>, plan: MotionPlan, infos: MateInfo[], byBody: Map<string, BodyMotion>, visible: Set<string>, final: boolean, solved = new Map<string, Curve>()) {
  const param = plan.param
  const deps = param ? dependents(doc, param) : new Set<string>()
  const ps = effectiveParameters(doc)
  const defs = ps.filter((p) => deps.has(p.name) && p.name !== param)
  const vars = Object.fromEntries([...params].filter(([k]) => !deps.has(k)))
  const follows = (e: Expr | undefined) => typeof e === 'string' && namesIn(e).some((n) => deps.has(n))
  const feats = new Map(doc.features.map((f) => [f.name, f]))
  const rows: MateRow[] = []
  for (const info of infos) {
    const f = feats.get(info.body)
    const m = f && 'mate' in f ? f.mate : undefined
    if (!m) continue
    const dof = JOINT_DOF[m.kind]
    const lim = jointLimits(m)
    const turns = !!param && !m.solve && dof.rotate && follows(m.angle)
    const slides = !!param && !m.solve && dof.slide && follows(m.offset)
    if (final && param && !dof.dof && (follows(m.angle) || follows(m.offset))) plan.problems.push(`mate on "${info.body}" is ${m.kind}: its ${follows(m.angle) ? 'angle' : 'offset'} follows ${param}, but a ${m.kind} mate is a placement, not a joint, so Play does not move it; use kind revolute (angle), slider (offset) or cylindrical (both)`)
    let own: BodyMotion | undefined
    const curve = (e: Expr): Curve => ({ kind: 'expr', expr: String(e), param: param!, vars, rate: 1, at: plan.base, ...(defs.length ? { defs } : {}) })
    if (turns) own = { body: info.body, kind: 'rotate', axis: info.axis, origin: info.origin, rate: 0, curve: curve(m.angle!), from: 'mate' }
    // A solve mate of a closed loop: its value follows the loop solve.
    const sc = m.solve ? solved.get(info.body) : undefined
    if (sc) own = { body: info.body, kind: m.kind === 'slider' ? 'slide' : 'rotate', axis: info.axis, origin: info.origin, rate: 0, curve: sc, from: 'mate' }
    if (slides) {
      const s: BodyMotion = { body: info.body, kind: 'slide', axis: info.axis, origin: info.origin, rate: 0, curve: curve(m.offset!), from: 'mate' }
      own = own ? { ...own, then: s } : s
    }
    const existing = byBody.get(info.body)
    const parent = byBody.get(info.to)
    if (existing && existing.from !== 'mate') {
      if (final && (own || parent)) plan.problems.push(`"${info.body}" moves by its ${existing.from}; that motion replaces the motion of its ${m.kind} mate`)
    } else if (visible.has(info.body)) {
      let mv: BodyMotion | undefined = own
      if (parent) mv = mv ? appendThen(mv, parent) : { ...parent, body: info.body, from: 'mate' }
      if (mv) byBody.set(info.body, mv)
      else byBody.delete(info.body)
    }
    if (!final) continue
    const row: MateRow = {
      body: info.body,
      to: info.to,
      kind: m.kind,
      axis: info.axis.map(r6) as V3,
      origin: info.origin.map(r6) as V3,
      angle: r6(info.angle),
      offset: r6(info.offset),
      dof: dof.dof,
      ...(lim.angle || lim.offset ? { limits: lim } : {}),
      driven: turns || slides || !!sc,
      ...(m.solve ? { solved: true } : {}),
      ...(m.close ? { closes_on: m.close.to } : {}),
      moves: byBody.get(info.body)?.from === 'mate' || (!!existing && existing.from !== 'mate'),
      ...(parent ? { rides_on: info.to } : {}),
    }
    if (!sc) for (const p of limitProblems(m, info.angle, info.offset, `"${info.body}": `)) plan.problems.push(`${p}; change ${turns || slides ? param : 'its angle / offset'} or the limits`)
    // Where the driven parameter keeps the joint within its limits (linear expressions).
    if (param && (turns || slides)) {
      let range: [number, number] = [-Infinity, Infinity]
      let nonlinear = false
      const fit = (e: Expr, l: [number, number] | undefined) => {
        if (!l) return
        const c = curve(e)
        const v = (x: number) => curveValue(c, x)
        const b = plan.base
        try {
          const f0 = v(b)
          const rate = v(b + 1) - f0
          if (Math.abs(v(b + 37) - f0 - 37 * rate) > 1e-6 || Math.abs(v(b - 53) - f0 + 53 * rate) > 1e-6) {
            nonlinear = true
            return
          }
          if (Math.abs(rate) < 1e-12) return
          const a = b + (l[0] - f0) / rate
          const z = b + (l[1] - f0) / rate
          range = [Math.max(range[0], Math.min(a, z)), Math.min(range[1], Math.max(a, z))]
        } catch {
          nonlinear = true
        }
      }
      if (turns) fit(m.angle!, lim.angle)
      if (slides) fit(m.offset!, lim.offset)
      if (nonlinear) plan.problems.push(`"${info.body}": its ${m.kind} value is not linear in ${param}, so its limits are checked only at the current value`)
      if (range[0] > -Infinity || range[1] < Infinity) {
        row.param_range = [Number.isFinite(range[0]) ? r6(range[0]) : null, Number.isFinite(range[1]) ? r6(range[1]) : null]
        const j = plan.joint_range ?? [-Infinity, Infinity]
        plan.joint_range = [Math.max(j[0], range[0]), Math.min(j[1], range[1])]
      }
    }
    rows.push(row)
  }
  if (final) plan.mates = rows
}

/** mv, then also outer (a parent's motion) after it. */
function appendThen(mv: BodyMotion, outer: BodyMotion): BodyMotion {
  return { ...mv, then: mv.then ? appendThen(mv.then, outer) : outer }
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6 || 0

export function motionPlan(doc: Doc, params: Map<string, number>, mates: MateInfo[] = [], links?: LinkModel): MotionPlan {
  const problems: string[] = []
  const m = doc.motion ?? {}
  const param = driveParam(doc)
  const plan: MotionPlan = {
    param,
    speed: m.drive?.speed ?? 30,
    mode: m.drive?.mode ?? 'forever',
    range: m.drive?.range,
    base: param ? (params.get(param) ?? 0) : 0,
    moves: [],
    physics: [],
    gravity: m.physics?.gravity ?? 9810,
    floor: m.physics?.floor ?? true,
    mates: [],
    problems,
  }
  const visible = new Set(bodies(doc).map((f) => f.name))
  let bumped: Map<string, number> | undefined
  if (param) {
    try {
      bumped = resolveParameters(effectiveParameters(doc).map((p) => (p.name === param ? { ...p, expr: plan.base + 1 } : p)))
    } catch (e) {
      problems.push(`cannot vary ${param}: ${(e as Error).message}`)
    }
  }
  const byBody = new Map<string, BodyMotion>()

  // Gears: rates by finite difference on the driven parameter. A gear turns
  // in place when its center stays put; a planet whose center circles the
  // axis of a gear it hangs from also orbits.
  if (param && bumped && doc.features.some((f) => f.type === 'gear')) {
    const g0 = gearStates(doc, params)
    const g1 = gearStates(doc, bumped)
    for (const [name, a] of g0) {
      const b = g1.get(name)
      if (a instanceof GearError || !b || b instanceof GearError || !visible.has(name)) continue
      const moved = Math.hypot(...sub(a.center, b.center)) > 1e-9
      if (a.kind === 'rack') {
        const rate = b.travel - a.travel
        if (moved) problems.push(`rack "${name}" changes place with ${param}; it is shown still`)
        else if (Math.abs(rate) > 1e-12) byBody.set(name, { body: name, kind: 'slide', axis: a.frame.u, origin: a.center, rate, from: 'gear' })
        continue
      }
      let orbit: BodyMotion['orbit']
      if (moved) {
        orbit = orbitOf(a, b, g0, g1)
        if (!orbit) {
          problems.push(`gear "${name}" changes place with ${param} in a way that is not a turn about a fixed gear axis; it is shown still`)
          continue
        }
      }
      // Turning the planet with the carrier already adds the orbit angle to its own spin.
      const spin = b.rotation - a.rotation - (orbit ? orbit.rate * dot(orbit.axis, a.frame.a) : 0)
      if (Math.abs(spin) < 1e-12 && !orbit) continue
      byBody.set(name, { body: name, kind: 'rotate', axis: a.frame.a, origin: a.center, rate: spin, from: 'gear', ...(orbit ? { orbit } : {}) })
    }
  }

  // Geneva pairs and cams turn from their angle expression.
  const genevas = genevaStates(doc, params)
  const genevas1 = bumped ? genevaStates(doc, bumped) : undefined
  for (const [name, g] of genevas) {
    if (g instanceof Error) continue
    const b = genevas1?.get(name)
    const rate = b && !(b instanceof Error) ? b.angle - g.angle : 0
    if (visible.has(g.drive) && Math.abs(rate) > 1e-12) byBody.set(g.drive, { body: g.drive, kind: 'rotate', axis: g.axis, origin: g.center, rate, from: 'geneva' })
  }
  const cams = camStates(doc, params)
  const cams1 = bumped ? camStates(doc, bumped) : undefined
  for (const [name, c] of cams) {
    if (c instanceof Error) continue
    const b = cams1?.get(name)
    const rate = b && !(b instanceof Error) ? b.rotation - c.rotation : 0
    if (visible.has(name) && Math.abs(rate) > 1e-12) byBody.set(name, { body: name, kind: 'rotate', axis: c.axis, origin: c.center, rate, from: 'cam' })
  }

  // Folded paper: every facet follows the folds with the progress of its sheet.
  if (param && bumped) {
    const solved = new Map<string, OrigamiState>()
    const bent = new Set<string>()
    for (const f of doc.features) {
      if (f.type !== 'origami_facet' || !visible.has(f.name)) continue
      try {
        const { state, paper, index } = facetOf(doc, f, params, solved)
        const rate = num(paper.at, bumped, `${paper.name}.at`, 0) - state.at
        if (Math.abs(rate) < 1e-12) continue
        const half = resolveParameters(effectiveParameters(doc).map((p) => (p.name === param ? { ...p, expr: plan.base + 0.5 } : p)))
        if (Math.abs(num(paper.at, half, `${paper.name}.at`, 0) - state.at - rate / 2) > 1e-6 && !bent.has(paper.name)) {
          bent.add(paper.name)
          problems.push(`"${paper.name}": at is not linear in ${param}, so Play folds at another pace than the build; make at the parameter itself, or a multiple of it`)
        }
        const mv = facetMotion(state, index, f.name, rate)
        if (mv) byBody.set(f.name, mv)
        if (!plan.range) {
          const ends = [0, state.total].map((v) => r6(plan.base + (v - state.at) / rate)).sort((a, b) => a - b)
          plan.range = [ends[0], ends[1]]
          if (!m.drive?.mode) plan.mode = 'bounce'
        }
      } catch (e) {
        if (!problems.includes((e as Error).message)) problems.push((e as Error).message)
      }
    }
  }

  // Joints.
  const pending: Joint[] = []
  for (const j of m.joints ?? []) {
    if (!visible.has(j.body)) {
      problems.push(`joint on "${j.body}": not a visible body`)
      continue
    }
    if (j.kind === 'follow' || j.kind === 'cam') {
      pending.push(j)
      continue
    }
    if (j.param && j.param !== param) {
      problems.push(`joint on "${j.body}" is driven by ${j.param}, but Play drives ${param ?? '(nothing)'}; set motion drive to ${j.param}`)
      continue
    }
    try {
      const axis = unit(j.axis!.map((v, i) => num(v, params, `joint ${j.body}.axis[${i}]`)) as V3)
      const origin = (j.origin ?? [0, 0, 0]).map((v, i) => num(v, params, `joint ${j.body}.origin[${i}]`)) as V3
      const rate = num(j.rate ?? 1, params, `joint ${j.body}.rate`)
      const mv: BodyMotion = { body: j.body, kind: j.kind === 'slide' ? 'slide' : 'rotate', axis, origin, rate, from: 'joint' }
      if (j.position) {
        if (!param) throw new Error(`joint on "${j.body}": position needs a driven parameter (set motion drive)`)
        const vars = Object.fromEntries([...params].filter(([k]) => k !== param))
        evaluate(j.position, (n) => (n === param ? plan.base : vars[n]))
        mv.curve = { kind: 'expr', expr: j.position, param, vars, rate: 1, at: plan.base }
      }
      if (j.lead !== undefined) {
        const lead = num(j.lead, params, `joint ${j.body}.lead`)
        const slide: BodyMotion = { ...mv, kind: 'slide', rate: rate * lead / 360 }
        if (mv.curve?.kind === 'expr') slide.curve = { ...mv.curve, expr: `(${j.position})*(${lead})/360` }
        mv.then = slide
      }
      if (byBody.has(j.body)) problems.push(`"${j.body}" already moves (${byBody.get(j.body)!.from}); its joint replaces that motion`)
      byBody.set(j.body, mv)
    } catch (e) {
      problems.push((e as Error).message)
    }
  }

  // Closed loops: the solve mates follow the driven parameter through the loop solve.
  const solved = new Map<string, Curve>()
  if (links) plan.links = links
  if (links && param) {
    const lm = linkMotion(links, param, plan.base, m.drive?.range)
    for (const [body, c] of lm.curves) solved.set(body, c)
    problems.push(...lm.problems)
    if (lm.range && !plan.range) {
      plan.range = lm.range
      if (!m.drive?.mode) plan.mode = 'bounce'
    }
  } else if (links && !param) problems.push('the closed loop has no driven parameter: make the driving joint\'s angle (offset) a parameter, e.g. angle: "crank"')

  const resolvePending = (final: boolean) => {
    for (const j of [...pending]) {
      if (j.kind === 'follow') {
        const src = byBody.get(j.follow!)
        if (!src) {
          if (final) problems.push(`joint on "${j.body}" follows "${j.follow}", which does not move`)
          continue
        }
        byBody.set(j.body, { ...src, body: j.body, from: 'joint' })
        pending.splice(pending.indexOf(j), 1)
        continue
      }
      const c = cams.get(j.cam!)
      pending.splice(pending.indexOf(j), 1)
      if (!c || c instanceof Error) {
        problems.push(`joint on "${j.body}": no cam "${j.cam}"${c ? `: ${c.message}` : ''}`)
        continue
      }
      const cm = byBody.get(j.cam!)
      if (!cm || cm.kind !== 'rotate' || cm.curve) {
        problems.push(`joint on "${j.body}" follows cam "${j.cam}", which does not turn; make its rotation an expression of the drive parameter`)
        continue
      }
      // The follower sits at a fixed angle; the cam angle under it falls as the cam turns.
      const sign = dot(cm.axis, c.axis) >= 0 ? 1 : -1
      byBody.set(j.body, {
        body: j.body,
        kind: 'slide',
        axis: c.followerDir,
        origin: c.center,
        rate: 0,
        curve: { kind: 'table', period: 360, values: c.lift, rate: -cm.rate * sign, at: c.followerAt - c.rotation },
        from: 'cam',
      })
    }
  }

  // Bodies driven by other moving bodies: geneva wheels, belts, cam
  // followers, follow joints. Repeat so chains resolve in any order.
  const belts = beltStates(doc, params)
  for (let round = 0; round < 6; round++) {
    mateMotions(doc, params, plan, mates, byBody, visible, false, solved)
    resolvePending(false)
    for (const [, g] of genevas) {
      if (g instanceof Error || byBody.has(g.wheel) || !visible.has(g.wheel)) continue
      const d = byBody.get(g.drive)
      if (!d || d.kind !== 'rotate' || d.curve || d.orbit) continue
      const sign = dot(d.axis, g.axis) >= 0 ? 1 : -1
      byBody.set(g.wheel, {
        body: g.wheel,
        kind: 'rotate',
        axis: g.axis,
        origin: g.wheelCenter,
        rate: 0,
        curve: { kind: 'geneva', slots: g.slots, k: g.k, rate: d.rate * sign, at: g.angle },
        from: 'geneva',
      })
    }
    for (const [name, b] of belts) {
      if (b instanceof Error) continue
      const driver = b.pulleys.find((p) => p.body && byBody.has(p.body) && byBody.get(p.body)!.kind === 'rotate' && !byBody.get(p.body)!.curve)
      if (!driver) continue
      const d = byBody.get(driver.body!)!
      const sign = dot(d.axis, b.normal) >= 0 ? 1 : -1
      for (const p of b.pulleys) {
        if (!p.body || byBody.has(p.body) || !visible.has(p.body)) continue
        // A back idler turns against the pulleys the belt runs around.
        const turn = (driver.back ? -1 : 1) * (p.back ? -1 : 1)
        byBody.set(p.body, { body: p.body, kind: 'rotate', axis: b.normal, origin: p.center, rate: (d.rate * sign * turn * driver.r) / p.r, from: 'belt' })
      }
      void name
    }
  }
  resolvePending(true)
  // A moving body changed in place later (holes drilled, filleted, a union onto it): the visible
  // result moves like its input. Mates name the input, so carry the motion down the chain.
  const all = new Set([...visible, ...doc.features.map((f) => f.name)])
  for (let round = 0; round < 50; round++) {
    mateMotions(doc, params, plan, mates, byBody, all, false, solved)
    let changed = false
    for (const f of doc.features) {
      if (byBody.has(f.name) || f.type === 'transform' || f.type === 'instance') continue
      // Screws on a hole stack move with the part their heads are on (the first hole's body).
      const input = f.type === 'fasteners' ? f.holes : f.type === 'boolean' ? f.target : 'target' in f && typeof f.target === 'string' ? f.target : undefined
      const mv = input ? byBody.get(input) : undefined
      if (!mv) continue
      byBody.set(f.name, { ...mv, body: f.name })
      changed = true
    }
    if (!changed) break
  }
  // Mates onto a body that moves through such a chain ride on it too.
  mateMotions(doc, params, plan, mates, byBody, visible, true, solved)
  for (const [name] of byBody) if (!visible.has(name)) byBody.delete(name)
  if (plan.joint_range) {
    const [lo, hi] = plan.joint_range
    if (lo > hi) {
      problems.push(`no value of ${param} keeps every joint mate within its limits (they need ${param} ≥ ${r6(lo)} and ≤ ${r6(hi)}); widen the limits`)
      delete plan.joint_range
    } else {
      plan.joint_range = [r6(lo), r6(hi)]
      if (plan.base < lo - 1e-9 || plan.base > hi + 1e-9) problems.push(`${param} = ${r6(plan.base)} puts a joint mate outside its limits; within them ${param} runs ${r6(lo)}..${r6(hi)}`)
      // Play stays within the limits unless the drive gives its own range.
      if (!plan.range && Number.isFinite(lo) && Number.isFinite(hi)) {
        plan.range = [r6(lo), r6(hi)]
        if (!m.drive?.mode) plan.mode = 'bounce'
      }
    }
  }
  plan.moves = [...byBody.values()]

  for (const b of m.physics?.bodies ?? []) {
    if (!visible.has(b.name)) {
      problems.push(`physics body "${b.name}": not a visible body`)
      continue
    }
    if (byBody.has(b.name)) {
      problems.push(`"${b.name}" is both driven and loose; drop it from physics or from the joints`)
      continue
    }
    let soft: SoftPlan | undefined
    if (b.soft) {
      try {
        soft = softPlan(b.soft, b.density, `physics body "${b.name}" soft`)
      } catch (e) {
        problems.push((e as Error).message)
        continue
      }
      if (soft.pin && !visible.has(soft.pin)) {
        problems.push(`physics body "${b.name}" soft.pin: "${soft.pin}" is not a visible body`)
        continue
      }
      if (soft.pin && (m.physics?.bodies ?? []).some((o) => o.name === soft!.pin)) {
        problems.push(`physics body "${b.name}" soft.pin: "${soft.pin}" is loose itself; pin to a still or driven body`)
        continue
      }
    }
    plan.physics.push({
      name: b.name,
      density: soft?.density ?? b.density ?? 1.25,
      friction: b.friction ?? 0.5,
      restitution: b.restitution ?? 0.2,
      velocity: b.velocity ?? [0, 0, 0],
      spin: b.spin ?? [0, 0, 0],
      ...(soft ? { soft } : {}),
    })
  }
  return plan
}

/**
 * A gear whose center moves: find a gear up its chain whose center stays
 * put and whose axis is parallel, and check the center circles that axis.
 * Returns the orbit rate in degrees per unit of the parameter.
 */
function orbitOf(a: GearState, b: GearState, g0: Map<string, GearState | GearError>, g1: Map<string, GearState | GearError>): BodyMotion['orbit'] {
  let p = a.partner
  for (let i = 0; i < 20 && p; i++) {
    const s0 = g0.get(p)
    const s1 = g1.get(p)
    if (!s0 || !s1 || s0 instanceof GearError || s1 instanceof GearError) return undefined
    if (Math.hypot(...sub(s0.center, s1.center)) < 1e-9) {
      const ax = s0.frame.a
      if (Math.abs(Math.abs(dot(ax, a.frame.a)) - 1) > 1e-9) return undefined
      const ra = sub(a.center, s0.center)
      const rb = sub(b.center, s0.center)
      const ha = dot(ra, ax)
      const hb = dot(rb, ax)
      const pa = sub(ra, [ax[0] * ha, ax[1] * ha, ax[2] * ha])
      const pb = sub(rb, [ax[0] * hb, ax[1] * hb, ax[2] * hb])
      if (Math.abs(ha - hb) > 1e-7 || Math.abs(Math.hypot(...pa) - Math.hypot(...pb)) > 1e-7) return undefined
      const c: V3 = [pa[1] * pb[2] - pa[2] * pb[1], pa[2] * pb[0] - pa[0] * pb[2], pa[0] * pb[1] - pa[1] * pb[0]]
      const rate = (Math.atan2(dot(c, ax), dot(pa, pb)) * 180) / Math.PI
      return { axis: ax, origin: s0.center, rate }
    }
    p = s0.partner
  }
  return undefined
}

/** Rotation quaternion (x, y, z, w) about a unit axis by degrees. */
export function quatOf(axis: V3, deg: number): [number, number, number, number] {
  const h = (deg * Math.PI) / 360
  const s = Math.sin(h)
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)]
}
