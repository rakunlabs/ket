// The plan of a design that several agents build together: modules (who builds
// what, in which space, drawn as a rough sketch until it is built) and the
// interfaces where they meet. A module owns the names "<module>" and
// "<module>_...", so its parts can be told apart, protected and checked.

import { type Doc, type Plan, type PlanInterface, type PlanModule, type PlanShape, type Vec3E, effectiveParameters } from './doc'
import { num, resolveParameters } from './expr'
import type { BuildResult } from './kernel/types'
import type { KernelAPI } from './registry'
import { type V3, dot3, len3, norm3, round, sub3 } from './vec3'

/** Line colours of modules without one of their own. */
export const MODULE_COLORS = ['#c8603f', '#2f6fb3', '#2f8a56', '#8a4fb0', '#b07d12', '#14808a', '#b0406f', '#5b6b2a']

/** A rough shape with its numbers resolved, for drawing. */
export type DrawnShape =
  | { kind: 'box'; center: V3; size: V3; rotate: V3 }
  | { kind: 'cylinder'; from: V3; to: V3; r: number; r2: number }
  | { kind: 'sphere'; center: V3; r: number }
  | { kind: 'outline'; plane: 'XY' | 'XZ' | 'YZ'; points: [number, number][]; from: number; to: number }

export interface DrawnModule {
  name: string
  title: string
  color: string
  owner?: string
  status: 'planned' | 'building' | 'done'
  envelope: [V3, V3]
  shapes: DrawnShape[]
}

const point = (v: Vec3E, params: Map<string, number>, what: string): V3 => [num(v[0], params, what), num(v[1], params, what), num(v[2], params, what)]

export function moduleColor(plan: Plan, name: string): string {
  const i = plan.modules.findIndex((m) => m.name === name)
  return plan.modules[i]?.color ?? MODULE_COLORS[Math.max(0, i) % MODULE_COLORS.length]
}

/** The module a feature, sketch or parameter belongs to: listed in its bodies, else by its name. */
export function moduleOf(plan: Plan | undefined, name: string): string | undefined {
  if (!plan) return undefined
  const listed = plan.modules.find((m) => m.bodies?.includes(name))
  if (listed) return listed.name
  // The parts on the board go where the board goes.
  if (name.startsWith('part_')) return moduleOf(plan, 'board')
  return plan.modules.find((m) => name === m.name || name.startsWith(`${m.name}_`))?.name
}

export function envelopeOf(m: PlanModule, params: Map<string, number>): [V3, V3] {
  const lo = point(m.envelope[0], params, `module ${m.name}.envelope`)
  const hi = point(m.envelope[1], params, `module ${m.name}.envelope`)
  for (const i of [0, 1, 2]) if (!(hi[i] > lo[i])) throw new Error(`module ${m.name}: the envelope is empty along ${'XYZ'[i]} (${lo[i]} to ${hi[i]}); give [min corner, max corner]`)
  return [lo, hi]
}

function drawShape(s: PlanShape, params: Map<string, number>, what: string): DrawnShape {
  switch (s.kind) {
    case 'box':
      return { kind: 'box', center: point(s.center, params, what), size: point(s.size, params, what), rotate: s.rotate ? point(s.rotate, params, what) : [0, 0, 0] }
    case 'cylinder': {
      const r = num(s.r, params, what)
      const from = point(s.from, params, what)
      const to = point(s.to, params, what)
      if (len3(sub3(to, from)) < 1e-6) throw new Error(`${what}: the cylinder's from and to are the same point`)
      return { kind: 'cylinder', from, to, r, r2: num(s.r2, params, what, r) }
    }
    case 'sphere':
      return { kind: 'sphere', center: point(s.center, params, what), r: num(s.r, params, what) }
    case 'outline':
      return { kind: 'outline', plane: s.plane, points: s.points.map((p) => [num(p[0], params, what), num(p[1], params, what)]), from: num(s.from, params, what), to: num(s.to, params, what) }
  }
}

export function drawnModule(plan: Plan, m: PlanModule, params: Map<string, number>): DrawnModule {
  const envelope = envelopeOf(m, params)
  const [lo, hi] = envelope
  const shapes = m.sketch?.map((s, i) => drawShape(s, params, `module ${m.name}.sketch.${i}`))
  return {
    name: m.name,
    title: m.title ?? m.name.replaceAll('_', ' '),
    color: moduleColor(plan, m.name),
    ...(m.owner ? { owner: m.owner } : {}),
    status: m.status ?? 'planned',
    envelope,
    // Without a sketch the space it may use stands for it.
    shapes: shapes?.length ? shapes : [{ kind: 'box', center: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], size: sub3(hi, lo), rotate: [0, 0, 0] }],
  }
}

/** The modules to draw as a sketch: those with nothing built yet, or all of them. */
export function planDrawing(doc: Doc, params: Map<string, number>, built: string[], all = false): DrawnModule[] {
  const plan = doc.plan
  if (!plan) return []
  const has = new Set(built.map((b) => moduleOf(plan, b)))
  const out: DrawnModule[] = []
  for (const m of plan.modules) {
    if (!all && has.has(m.name)) continue
    try {
      out.push(drawnModule(plan, m, params))
    } catch {
      // A parameter it uses is broken: the build reports that.
    }
  }
  return out
}

/** Everything in the plan that can be wrong without building it. */
export function validatePlan(doc: Doc, plan: Plan) {
  const params = resolveParameters(effectiveParameters(doc))
  const names = new Set<string>()
  for (const m of plan.modules) {
    if (names.has(m.name)) throw new Error(`two modules are named "${m.name}"; give each its own name`)
    names.add(m.name)
    drawnModule(plan, m, params)
  }
  for (const a of names) for (const b of names) if (b.startsWith(`${a}_`)) throw new Error(`modules "${a}" and "${b}": names starting with ${a}_ belong to ${a}, so ${b} would be part of it; rename one`)
  const seen = new Set<string>()
  for (const i of plan.interfaces ?? []) {
    if (seen.has(i.name)) throw new Error(`two interfaces are named "${i.name}"; give each its own name`)
    seen.add(i.name)
    for (const side of [i.a, i.b]) if (!names.has(side)) throw new Error(`interface ${i.name}: no module "${side}"; modules are ${[...names].join(', ')}`)
    if (i.a === i.b) throw new Error(`interface ${i.name}: a and b are both "${i.a}"; an interface joins two modules`)
    const axis = point(i.axis, params, `interface ${i.name}.axis`)
    if (len3(axis) < 1e-9) throw new Error(`interface ${i.name}: the axis is zero; give a direction such as [0, 0, 1]`)
    point(i.at, params, `interface ${i.name}.at`)
    if (i.kind !== 'face' && i.d === undefined) throw new Error(`interface ${i.name}: a ${i.kind} needs d, its nominal diameter in mm`)
  }
}

/** What a side of an interface has to have, in words for its builder. */
export function interfaceDuty(i: PlanInterface, module: string, params: Map<string, number>): string {
  const at = point(i.at, params, `interface ${i.name}.at`).map((v) => round(v)).join(', ')
  const n = norm3(point(i.axis, params, `interface ${i.name}.axis`))
  const axis = n.map((v) => round(v, 4)).join(', ')
  const d = i.d === undefined ? undefined : round(num(i.d, params, `interface ${i.name}.d`))
  if (i.kind === 'shaft') {
    if (module === i.a) return `a shaft Ø${d} on the axis through [${at}] along [${axis}]`
    const gap = num(i.gap, params, `interface ${i.name}.gap`, 0.5)
    return `a bore for a Ø${d} shaft (Ø${d} to Ø${round(d! + gap)}) on the axis through [${at}] along [${axis}]`
  }
  if (i.kind === 'bolt') return `a hole for an M${d} screw (clearance, tapped or insert) on the axis through [${at}] along [${axis}]`
  const out = module === i.a ? n : ([-n[0], -n[1], -n[2]] as V3)
  return `a flat face through [${at}] facing [${out.map((v) => round(v, 4) || 0).join(', ')}]`
}

export interface PlanProblem {
  rule: 'missing' | 'failed' | 'envelope' | 'interface' | 'clash' | 'unassigned'
  severity: 'error' | 'warning'
  modules: string[]
  objects: string[]
  message: string
}

export interface PlanReport {
  ok: boolean
  modules: { name: string; status: string; owner?: string; bodies: string[]; ok: boolean }[]
  interfaces: { name: string; state: 'ok' | 'failed' | 'pending' | 'unverified'; detail: string }[]
  problems: PlanProblem[]
}

interface Face {
  type: string
  origin?: V3
  z?: V3
  diameter?: number
  start?: V3
  end?: V3
  hole?: boolean
}

const PARALLEL = Math.cos((0.5 * Math.PI) / 180)

/** Distance of a point from the line through o along unit d, and its position on it. */
function offLine(p: V3, o: V3, d: V3): { off: number; t: number } {
  const v = sub3(p, o)
  const t = dot3(v, d)
  return { off: len3([v[0] - d[0] * t, v[1] - d[1] * t, v[2] - d[2] * t]), t }
}

/** Whether a body side has what the interface asks for; undefined when it does, else what is wrong. */
function roundFace(faces: Face[], at: V3, axis: V3, hole: boolean, range: [number, number], tol: number): string | undefined {
  const kind = hole ? 'hole' : 'shaft'
  let best: { score: number; text: string } | undefined
  const note = (score: number, text: string) => {
    if (!best || score < best.score) best = { score, text }
  }
  for (const f of faces) {
    if (f.type !== 'cylinder' || !f.origin || !f.z || f.diameter === undefined || !!f.hole !== hole) continue
    if (Math.abs(dot3(norm3(f.z), axis)) < PARALLEL) continue
    const { off } = offLine(f.origin, at, axis)
    const size = `Ø${round(f.diameter)}`
    if (off > tol) {
      note(1000 + off, `its nearest parallel ${kind} (${size}) is ${round(off)} mm off the axis`)
      continue
    }
    const ends = [f.start, f.end].filter((p): p is V3 => !!p).map((p) => offLine(p, at, axis).t)
    const away = ends.length === 2 && ends[0] * ends[1] > 0 ? Math.min(...ends.map(Math.abs)) : 0
    if (away > Math.max(1, range[1])) {
      note(500 + away, `its ${kind} on the axis (${size}) ends ${round(away)} mm before the interface point`)
      continue
    }
    if (f.diameter >= range[0] - 1e-3 && f.diameter <= range[1] + 1e-3) return undefined
    const miss = Math.max(range[0] - f.diameter, f.diameter - range[1])
    note(miss, `its ${kind} on the axis is ${size}, wanted Ø${round(range[0])}${range[1] - range[0] > 1e-6 ? ` to Ø${round(range[1])}` : ''}`)
  }
  return best?.text ?? `it has no ${kind} parallel to the axis`
}

async function checkInterface(kernel: KernelAPI, i: PlanInterface, params: Map<string, number>, bodiesOf: Map<string, string[]>, facesOf: (body: string) => Promise<Face[]>): Promise<PlanReport['interfaces'][number] & { guilty: string[] }> {
  const at = point(i.at, params, `interface ${i.name}.at`)
  const axis = norm3(point(i.axis, params, `interface ${i.name}.axis`))
  const tol = num(i.tol, params, `interface ${i.name}.tol`, 0.05)
  const d = num(i.d, params, `interface ${i.name}.d`, 0)
  const gap = num(i.gap, params, `interface ${i.name}.gap`, 0.5)
  const wrong: string[] = []
  const guilty: string[] = []
  const pending: string[] = []
  const unsure: string[] = []
  for (const side of [i.a, i.b]) {
    const names = bodiesOf.get(side) ?? []
    if (!names.length) {
      pending.push(side)
      continue
    }
    const faces = (await Promise.all(names.map(facesOf))).flat()
    let fault: string | undefined
    if (i.kind === 'face') {
      const out = side === i.a ? 1 : -1
      const planes = faces.filter((f) => f.type === 'plane' && f.origin && f.z && dot3(norm3(f.z), axis) * out > PARALLEL)
      const offs = planes.map((f) => dot3(sub3(f.origin!, at), axis))
      const near = offs.reduce<number | undefined>((m, v) => (m === undefined || Math.abs(v) < Math.abs(m) ? v : m), undefined)
      if (near === undefined) fault = 'it has no flat face facing that way'
      else if (Math.abs(near) > tol) fault = `its nearest face is ${round(Math.abs(near))} mm ${near * out > 0 ? 'past' : 'short of'} the interface plane`
      else {
        const reach: number[] = []
        for (const n of names) reach.push(Number((await kernel.between(at, n)).distance))
        const far = Math.min(...reach)
        if (far > d / 2 + tol) fault = `its face is in the plane but ends ${round(far)} mm beside the interface point`
      }
    } else if (i.kind === 'shaft') fault = side === i.a ? roundFace(faces, at, axis, false, [d - tol, d + tol], tol) : roundFace(faces, at, axis, true, [d, d + gap], tol)
    // Tap drill to a heat-set insert's hole: anything a screw of that size can go through or into.
    else fault = roundFace(faces, at, axis, true, [d * 0.75, d * 1.5], tol)
    if (!fault) continue
    if (!faces.length) unsure.push(side)
    else {
      wrong.push(`${side}: ${fault}`)
      guilty.push(side)
    }
  }
  if (wrong.length) return { name: i.name, state: 'failed', detail: wrong.join('; '), guilty }
  if (unsure.length) return { name: i.name, state: 'unverified', detail: `${unsure.join(' and ')} is a triangle mesh without faces to check; measure it`, guilty }
  if (pending.length) return { name: i.name, state: 'pending', detail: `${pending.join(' and ')} not built yet`, guilty }
  return { name: i.name, state: 'ok', detail: i.kind === 'face' ? 'both faces are in the plane' : `both sides are on the axis, Ø${round(d)} fits`, guilty }
}

const apart = (a: [V3, V3], b: [V3, V3]) => [0, 1, 2].some((k) => a[1][k] <= b[0][k] + 1e-6 || b[1][k] <= a[0][k] + 1e-6)

/** Checks the built parts against the plan. only: just these modules and what they touch. */
export async function checkPlan(kernel: KernelAPI, doc: Doc, only?: string[]): Promise<PlanReport> {
  const plan = doc.plan
  if (!plan) throw new Error('the design has no plan; make one with set_plan')
  const unknown = (only ?? []).filter((n) => !plan.modules.some((m) => m.name === n))
  if (unknown.length) throw new Error(`no module ${unknown.join(', ')}; modules are ${plan.modules.map((m) => m.name).join(', ')}`)
  const build: BuildResult = await kernel.build()
  const params = new Map(Object.entries(build.parameters))
  const wanted = (m: string | undefined) => !only?.length || (!!m && only.includes(m))
  const problems: PlanProblem[] = []
  const box = new Map(build.features.filter((f) => f.bbox).map((f) => [f.name, f.bbox!]))
  const bodiesOf = new Map<string, string[]>()
  const loose: string[] = []
  for (const b of build.bodies) {
    const m = moduleOf(plan, b)
    if (m) bodiesOf.set(m, [...(bodiesOf.get(m) ?? []), b])
    else if (b !== 'board' && !b.startsWith('part_')) loose.push(b)
  }
  if (loose.length && !only?.length) problems.push({ rule: 'unassigned', severity: 'warning', modules: [], objects: loose, message: `${loose.join(', ')} belong${loose.length === 1 ? 's' : ''} to no module; name parts <module>_..., or list them in the module's bodies (update_module)` })

  for (const m of plan.modules) {
    if (!wanted(m.name)) continue
    const names = bodiesOf.get(m.name) ?? []
    if (!names.length && m.status === 'done') problems.push({ rule: 'missing', severity: 'error', modules: [m.name], objects: [m.name], message: `${m.name} is marked done but has no bodies; name them ${m.name}_...` })
    for (const f of build.features) if (!f.ok && moduleOf(plan, f.name) === m.name) problems.push({ rule: 'failed', severity: 'error', modules: [m.name], objects: [f.name], message: `${f.name} does not build: ${f.error ?? 'failed'}` })
    const [lo, hi] = envelopeOf(m, params)
    for (const b of names) {
      const bb = box.get(b)
      if (!bb) continue
      const over = [0, 1, 2].flatMap((k) => [
        ...(lo[k] - bb[0][k] > 0.05 ? [`${round(lo[k] - bb[0][k], 2)} mm past -${'XYZ'[k]}`] : []),
        ...(bb[1][k] - hi[k] > 0.05 ? [`${round(bb[1][k] - hi[k], 2)} mm past +${'XYZ'[k]}`] : []),
      ])
      if (over.length) problems.push({ rule: 'envelope', severity: 'error', modules: [m.name], objects: [b], message: `${b} leaves the space of ${m.name}: ${over.join(', ')}` })
    }
  }

  const cache = new Map<string, Promise<Face[]>>()
  const facesOf = (body: string) => {
    let p = cache.get(body)
    if (!p) cache.set(body, (p = kernel.connectors(body, undefined, 2000).then((r) => (r.faces ?? []) as Face[])))
    return p
  }
  const interfaces: PlanReport['interfaces'] = []
  for (const i of plan.interfaces ?? []) {
    if (!wanted(i.a) && !wanted(i.b)) continue
    const { guilty, ...r } = await checkInterface(kernel, i, params, bodiesOf, facesOf)
    interfaces.push(r)
    if (r.state === 'failed' && guilty.some(wanted)) problems.push({ rule: 'interface', severity: 'error', modules: guilty, objects: guilty.flatMap((g) => bodiesOf.get(g) ?? []), message: `interface ${i.name} (${i.kind}): ${r.detail}` })
  }

  const owned = [...bodiesOf].flatMap(([m, names]) => names.map((name) => ({ m, name })))
  for (let x = 0; x < owned.length; x++)
    for (let y = x + 1; y < owned.length; y++) {
      const [a, b] = [owned[x], owned[y]]
      if (a.m === b.m || (!wanted(a.m) && !wanted(b.m))) continue
      const [ba, bb] = [box.get(a.name), box.get(b.name)]
      if (!ba || !bb || apart(ba, bb)) continue
      const v = Number((await kernel.measure(a.name, b.name)).overlap_volume ?? 0)
      const allow = (plan.interfaces ?? []).filter((i) => (i.a === a.m && i.b === b.m) || (i.a === b.m && i.b === a.m)).reduce((s, i) => s + (i.overlap ?? 0), 0)
      if (v > allow + 0.01) problems.push({ rule: 'clash', severity: 'error', modules: [a.m, b.m], objects: [a.name, b.name], message: `${a.name} and ${b.name} overlap by ${round(v)} mm³` })
    }

  return {
    ok: !problems.some((p) => p.severity === 'error'),
    modules: plan.modules.filter((m) => wanted(m.name)).map((m) => ({ name: m.name, status: m.status ?? 'planned', ...(m.owner ? { owner: m.owner } : {}), bodies: bodiesOf.get(m.name) ?? [], ok: !problems.some((p) => p.severity === 'error' && p.modules.includes(m.name)) })),
    interfaces,
    problems,
  }
}

/** Display and motion are one per design: a module merged later would replace another's. */
const SHARED = ['motion', 'explode', 'presentation', 'build'] as const

/** What merging a module would change outside it, one line each. */
export function foreignChanges(before: Doc, after: Doc, module: string): string[] {
  const out: string[] = []
  const lists = [
    ['feature', before.features, after.features],
    ['sketch', before.sketches, after.sketches],
    ['parameter', before.parameters, after.parameters],
    ['check', before.checks, after.checks],
  ] as const
  for (const [what, a, b] of lists) {
    const next = new Map((b as readonly { name: string }[]).map((x) => [x.name, x]))
    const prev = new Set<string>()
    for (const x of a as readonly { name: string }[]) {
      prev.add(x.name)
      if (moduleOf(before.plan, x.name) === module) continue
      const y = next.get(x.name)
      if (!y) out.push(`removes ${what} ${x.name}`)
      else if (JSON.stringify(x) !== JSON.stringify(y)) out.push(`changes ${what} ${x.name}`)
    }
    if (what === 'feature' || what === 'sketch') for (const y of next.keys()) if (!prev.has(y) && moduleOf(before.plan, y) !== module) out.push(`adds ${what} ${y}, which is not named ${module}_...`)
  }
  for (const k of SHARED) if (before[k] && JSON.stringify(before[k]) !== JSON.stringify(after[k])) out.push(`replaces the design's ${k}`)
  if (before.pcb && moduleOf(before.plan, 'board') !== module && JSON.stringify(before.pcb) !== JSON.stringify(after.pcb)) out.push('changes the board, which is not listed in its bodies')
  if (JSON.stringify(before.plan) !== JSON.stringify(after.plan)) out.push('changes the plan')
  return out
}
