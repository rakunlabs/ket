// Dimensions of a body as a person edits them: its overall size, and every
// number in its history (feature fields and sketch constraints) with the
// expression behind it, so the viewport can show them on the model and an
// edit goes back to the field (set_dimension) or the parameter it names.

import { type DisplayUnits, type Doc, type Expr, type Feature, effectiveParameters, inputsOf, sketchesOf } from './doc'
import { namesIn, num } from './expr'
import type { BuildResult } from './kernel/types'
import { type Pose, IDENTITY, applyPose, compose, placePose, rotate } from './mates'
import { sub3 } from './vec3'
import { summarizeConstraint } from './sketch'

type V3 = [number, number, number]
type Axis = 'X' | 'Y' | 'Z'
export type DimUnit = 'mm' | '°' | ''

export interface Dimension {
  /** "<feature>.<field>" or "sketch:<sketch>.<field>": what set_dimension takes. */
  id: string
  feature?: string
  sketch?: string
  /** Path in the feature or sketch, e.g. "size.0", "profile.w", "constraints.3.value". */
  field: string
  label: string
  expr: Expr
  /** Resolved value (undefined when the expression does not resolve). */
  value?: number
  unit: DimUnit
  /** The expression is one parameter's name: editing the number changes that parameter. */
  parameter?: string
  /** Failing checks this dimension can fix (it is, or feeds, a parameter the check reads). */
  failing?: string[]
  /** Where it is on the model (world, as built): a length from a to b, or a radius from the center a to b. */
  anchor?: { kind: 'linear' | 'radius'; a: V3; b: V3; dir: V3; /** Linear: the feature's box and axis (to move the line to the edges facing a viewer). */ box?: [V3, V3]; axis?: Axis }
}

export interface OverallDimension {
  axis: Axis
  length: number
  a: V3
  b: V3
  /** Which way the dimension line sits off the body. */
  dir: V3
  /** The feature dimension that sets this size (a box's width that is the body's width). */
  dimension?: string
  /** Failing checks on this body (min_wall, inside, no_overlap...). */
  failing?: string[]
}

export interface BodyDimensions {
  name: string
  bbox?: [V3, V3]
  overall: OverallDimension[]
  dimensions: Dimension[]
}

type Spec = [field: string, label: string, unit: DimUnit]

const PROFILE: Spec[] = [
  ['profile.w', 'profile width', 'mm'],
  ['profile.h', 'profile height', 'mm'],
  ['profile.r', 'profile radius', 'mm'],
  ['profile.length', 'slot length', 'mm'],
  ['profile.width', 'slot width', 'mm'],
  ['profile.angle', 'slot angle', '°'],
  ['profile.inset', 'inset', 'mm'],
  ['profile.center.0', 'profile center u', 'mm'],
  ['profile.center.1', 'profile center v', 'mm'],
]
const PLACE: Spec[] = [
  ['translate.0', 'position X', 'mm'],
  ['translate.1', 'position Y', 'mm'],
  ['translate.2', 'position Z', 'mm'],
  ['rotate.0', 'rotation X', '°'],
  ['rotate.1', 'rotation Y', '°'],
  ['rotate.2', 'rotation Z', '°'],
  ['mate.offset', 'mate offset', 'mm'],
  ['mate.angle', 'mate angle', '°'],
]

/** The fields of each feature type that are dimensions a person would edit. */
const FIELDS: Partial<Record<Feature['type'], Spec[]>> = {
  box: [['size.0', 'width (X)', 'mm'], ['size.1', 'depth (Y)', 'mm'], ['size.2', 'height (Z)', 'mm']],
  cylinder: [['r', 'radius', 'mm'], ['h', 'height', 'mm']],
  sphere: [['r', 'radius', 'mm']],
  extrude: [['distance', 'distance', 'mm'], ['offset', 'plane offset', 'mm'], ...PROFILE],
  revolve: [['angle', 'angle', '°'], ['offset', 'plane offset', 'mm'], ...PROFILE],
  sweep: [['bend', 'bend radius', 'mm'], ...PROFILE],
  fillet: [['r', 'radius', 'mm']],
  chamfer: [['d', 'distance', 'mm']],
  shell: [['thickness', 'thickness', 'mm']],
  hole: [['d', 'diameter', 'mm'], ['depth', 'depth', 'mm'], ['clearance', 'clearance', 'mm']],
  insert_boss: [['height', 'height', 'mm'], ['d', 'diameter', 'mm']],
  thread: [['d', 'diameter', 'mm'], ['pitch', 'pitch', 'mm'], ['length', 'length', 'mm'], ['clearance', 'clearance', 'mm'], ['lead_in', 'lead-in', 'mm']],
  draft: [['angle', 'angle', '°'], ['offset', 'plane offset', 'mm']],
  shaft_feature: [['at', 'at', 'mm'], ['angle', 'angle', '°'], ['length', 'length', 'mm'], ['width', 'width', 'mm'], ['depth', 'depth', 'mm'], ['d', 'diameter', 'mm']],
  snap_fit: [['length', 'length', 'mm'], ['width', 'width', 'mm'], ['thickness', 'thickness', 'mm'], ['catch', 'catch', 'mm'], ['catch_length', 'catch length', 'mm'], ['clearance', 'clearance', 'mm'], ['wall', 'wall', 'mm']],
  pattern: [['count', 'count', ''], ['count.0', 'count u', ''], ['count.1', 'count v', ''], ['step.0', 'step X/u', 'mm'], ['step.1', 'step Y/v', 'mm'], ['step.2', 'step Z', 'mm'], ['angle', 'angle', '°']],
  mirror: [['offset', 'plane offset', 'mm']],
  text: [['size', 'size', 'mm'], ['depth', 'depth', 'mm'], ['offset', 'plane offset', 'mm'], ['angle', 'angle', '°']],
  sheet_metal: [['thickness', 'thickness', 'mm'], ['bend_radius', 'bend radius', 'mm'], ...PROFILE],
  std_part: [['length', 'length', 'mm']],
  gear: [['teeth', 'teeth', ''], ['module', 'module', 'mm'], ['width', 'width', 'mm'], ['length', 'length', 'mm'], ['bore', 'bore', 'mm'], ['rotation', 'rotation', '°']],
  cam: [['base_r', 'base radius', 'mm'], ['width', 'width', 'mm'], ['roller', 'roller radius', 'mm'], ['bore', 'bore', 'mm'], ['rotation', 'rotation', '°']],
  import: [['scale', 'scale', '']],
  decimate: [['max_triangles', 'triangle budget', ''], ['tolerance', 'tolerance', 'mm']],
  brick_interface: [['depth', 'depth', 'mm'], ['clearance', 'clearance', 'mm']],
}

const SKETCH_KINDS: Record<string, DimUnit> = { distance: 'mm', distance_x: 'mm', distance_y: 'mm', length: 'mm', radius: 'mm', angle: '°' }

/** The dimension fields a feature has (sheet metal flanges by index). */
function specsOf(f: Feature): Spec[] {
  const out = [...(FIELDS[f.type] ?? []), ...PLACE]
  if (f.type === 'sheet_metal')
    (f.flanges ?? []).forEach((_, i) => out.push([`flanges.${i}.length`, `flange ${i} length`, 'mm'], [`flanges.${i}.angle`, `flange ${i} angle`, '°']))
  return out
}

function get(o: unknown, path: string): unknown {
  let cur = o
  for (const k of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[k]
  }
  return cur
}

const isExpr = (v: unknown): v is Expr => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')

function resolve(e: Expr, params: Map<string, number>): number | undefined {
  try {
    return num(e, params, 'dimension')
  } catch {
    return undefined
  }
}

function parameterOf(e: Expr, doc: Doc): string | undefined {
  if (typeof e !== 'string') return undefined
  const t = e.trim()
  return /^[A-Za-z_]\w*$/.test(t) && doc.parameters.some((p) => p.name === t) ? t : undefined
}

/** Features a body is made from, in document order (consumed inputs, an instance's source, a solids pick's source). */
export function historyOf(doc: Doc, body: string): Feature[] {
  const byName = new Map(doc.features.map((f) => [f.name, f]))
  const seen = new Set<string>()
  const walk = (n: string) => {
    if (seen.has(n)) return
    const f = byName.get(n)
    if (!f) return
    seen.add(n)
    for (const i of inputsOf(f)) walk(i)
    if (f.type === 'instance') walk(f.of)
    if (f.type === 'solids') walk(f.source)
  }
  walk(body)
  return doc.features.filter((f) => seen.has(f.name))
}

/** Features that keep their input where it was built (a pattern's and a kept mirror's first copy, a solids pick, too). */
const IN_PLACE = new Set<Feature['type']>(['boolean', 'fillet', 'chamfer', 'shell', 'hole', 'insert_boss', 'shaft_feature', 'draft', 'brick_interface', 'pattern', 'solids', 'decimate'])

/**
 * How each feature in a body's history reaches the body: the move (rotation,
 * reflection, translation) from where the feature built its result to where
 * that geometry is in the body. Transforms, instances, mates, aligns and a
 * mirror that does not keep the original add their move; features that keep
 * their input in place add nothing. A feature missing from the map does not
 * reach the body in one piece we can follow (its dimensions stay in the list).
 */
export function posesToBody(doc: Doc, build: BuildResult, body: string, matePoses: Record<string, Pose> = {}): Map<string, Pose> {
  const params = new Map(Object.entries(build.parameters ?? {}))
  const byName = new Map(doc.features.map((f) => [f.name, f]))
  const boxes = new Map(build.features.map((f) => [f.name, f.bbox]))
  const out = new Map<string, Pose>()
  const ownMove = (f: Feature): Pose | undefined => ('mate' in f && f.mate ? matePoses[f.name] : ownPlacement(f, params))
  const visit = (name: string, P: Pose, depth: number) => {
    if (depth > 500 || out.has(name)) return
    const f = byName.get(name)
    if (!f) return
    out.set(name, P)
    if (IN_PLACE.has(f.type)) {
      for (const i of inputsOf(f)) visit(i, P, depth + 1)
      if (f.type === 'solids') visit(f.source, P, depth + 1)
    } else if (f.type === 'mirror') {
      if (f.keep !== false) return visit(f.target, P, depth + 1)
      const n: V3 = f.plane === 'XY' ? [0, 0, 1] : f.plane === 'XZ' ? [0, 1, 0] : [1, 0, 0]
      const off = resolve(f.offset ?? 0, params)
      if (off === undefined) return
      const r = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => (i === j ? 1 : 0) - 2 * n[i] * n[j]))
      visit(f.target, compose(P, { r, t: [2 * off * n[0], 2 * off * n[1], 2 * off * n[2]] }), depth + 1)
    } else if (f.type === 'transform') {
      if (f.align) {
        // Align moves by the box: the shift is where the result's box is against the input's (without a turn).
        const rot = vec3Of(f.rotate, params)
        const a = boxes.get(f.target)
        const b = boxes.get(f.name)
        if (!a || !b || !rot || rot.some((x) => x !== 0)) return
        return visit(f.target, compose(P, { r: IDENTITY.r, t: [b[0][0] - a[0][0], b[0][1] - a[0][1], b[0][2] - a[0][2]] }), depth + 1)
      }
      const m = ownMove(f)
      if (m) visit(f.target, compose(P, m), depth + 1)
    } else if (f.type === 'instance') {
      const m = ownMove(f)
      if (m) visit(f.of, compose(P, m), depth + 1)
    }
  }
  visit(body, IDENTITY, 0)
  return out
}

/** [x, y, z] resolved ([0, 0, 0] when absent; undefined when a part does not resolve). */
function vec3Of(v: unknown, params: Map<string, number>): V3 | undefined {
  if (v === undefined) return [0, 0, 0]
  if (!Array.isArray(v) || v.length !== 3) return undefined
  const r = v.map((e) => resolve(e as Expr, params))
  return r.every((x) => x !== undefined) ? (r as V3) : undefined
}

/** The move a feature's own fields made (translate / rotate; not a mate or an align, which the kernel resolves). */
function ownPlacement(f: Feature, params: Map<string, number>): Pose | undefined {
  if (('mate' in f && f.mate) || (f.type === 'transform' && f.align)) return undefined
  const rot = vec3Of('rotate' in f ? f.rotate : undefined, params)
  const tr = vec3Of('translate' in f ? f.translate : undefined, params)
  return rot && tr ? placePose(rot, tr) : undefined
}

const isIdentity = (p: Pose) => p.r.every((v, i) => Math.abs(v - IDENTITY.r[i]) < 1e-9) && p.t.every((v) => Math.abs(v) < 1e-9)

/** An anchor moved by a pose; a turned line loses its axis-aligned box (it is drawn where it is). */
function moveAnchor<T extends { kind: 'linear' | 'radius'; a: V3; b: V3; dir: V3; box?: [V3, V3]; axis?: Axis }>(x: T, P: Pose): T {
  if (isIdentity(P)) return x
  const turned = P.r.some((v, i) => Math.abs(v - IDENTITY.r[i]) > 1e-9)
  const { box, axis, ...rest } = x
  const moved = { ...rest, a: applyPose(P, x.a), b: applyPose(P, x.b), dir: rotate(P.r, x.dir) } as T
  if (!turned && box && axis) return { ...moved, box: [applyPose(P, box[0]), applyPose(P, box[1])] as [V3, V3], axis }
  return moved
}

const AX = { X: 0, Y: 1, Z: 2 } as const
const unit = (i: number, s = 1): V3 => [0, 1, 2].map((j) => (j === i ? s : 0)) as V3

/** A length along axis i on the box edge the overall dimensions use (so a feature's size and the body's size can be one line). */
function boxEdge(lo: V3, hi: V3, i: number): { a: V3; b: V3; dir: V3 } {
  if (i === 0) return { a: [lo[0], lo[1], lo[2]], b: [hi[0], lo[1], lo[2]], dir: unit(1, -1) }
  if (i === 1) return { a: [hi[0], lo[1], lo[2]], b: [hi[0], hi[1], lo[2]], dir: unit(0) }
  return { a: [hi[0], lo[1], lo[2]], b: [hi[0], lo[1], hi[2]], dir: unit(0) }
}

const close = (a: number, b: number, tol = 1e-4) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b))

/**
 * The feature's box before its own translate / rotate: worked out from its
 * sizes for primitives (so a turned box still has its width), else the built
 * box moved back when it was only translated. Undefined when it cannot be known.
 */
function localBox(f: Feature, params: Map<string, number>, built: [V3, V3] | undefined): [V3, V3] | undefined {
  const n = (e: Expr | undefined) => (e === undefined ? undefined : resolve(e, params))
  if (f.type === 'box') {
    const s = vec3Of(f.size, params)
    if (!s) return undefined
    const c = f.center === undefined ? [true, true, false] : typeof f.center === 'boolean' ? [f.center, f.center, f.center] : f.center
    const lo = s.map((v, i) => (c[i] ? -v / 2 : 0)) as V3
    return [lo, [lo[0] + s[0], lo[1] + s[1], lo[2] + s[2]]]
  }
  if (f.type === 'cylinder') {
    const r = n(f.r)
    const h = n(f.h)
    if (r === undefined || h === undefined) return undefined
    const ax = AX[f.axis ?? 'Z']
    const lo: V3 = [-r, -r, -r]
    const hi: V3 = [r, r, r]
    lo[ax] = 0
    hi[ax] = h
    return [lo, hi]
  }
  if (f.type === 'sphere') {
    const r = n(f.r)
    return r === undefined ? undefined : [[-r, -r, -r], [r, r, r]]
  }
  if (!built) return undefined
  const rot = vec3Of('rotate' in f ? f.rotate : undefined, params)
  const tr = vec3Of('translate' in f ? f.translate : undefined, params)
  if (!rot || !tr || rot.some((v) => v !== 0)) return undefined
  return [sub3(built[0], tr), sub3(built[1], tr)]
}

/** Where a feature dimension sits on the feature as it was made (before its own translate / rotate), when its box tells it plainly. */
function anchorOf(f: Feature, field: string, value: number | undefined, bbox: [V3, V3] | undefined): Dimension['anchor'] {
  if (!bbox || value === undefined) return undefined
  const [lo, hi] = bbox
  const size = [0, 1, 2].map((i) => hi[i] - lo[i])
  const mid = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2) as V3
  const linear = (i: number) => (close(size[i], value) ? { kind: 'linear' as const, ...boxEdge(lo, hi, i), box: bbox, axis: (['X', 'Y', 'Z'] as const)[i] } : undefined)
  const radius = (axis: number, at: V3) => {
    const across = axis === 0 ? 1 : 0
    if (!close(size[across], 2 * value)) return undefined
    const b = [...at] as V3
    b[across] += value
    return { kind: 'radius' as const, a: at, b, dir: unit(axis) }
  }
  switch (f.type) {
    case 'box': {
      const i = ['size.0', 'size.1', 'size.2'].indexOf(field)
      return i >= 0 ? linear(i) : undefined
    }
    case 'cylinder': {
      const axis = AX[f.axis ?? 'Z']
      if (field === 'h') return linear(axis)
      if (field === 'r') {
        const top = [...mid] as V3
        top[axis] = hi[axis]
        return radius(axis, top)
      }
      return undefined
    }
    case 'sphere':
      return field === 'r' ? radius(2, mid) : undefined
    case 'extrude': {
      if (f.sketch || !f.plane) return undefined
      const normal = { XY: 2, XZ: 1, YZ: 0 }[f.plane]
      const [u, v] = { XY: [0, 1], XZ: [0, 2], YZ: [1, 2] }[f.plane]
      if (field === 'distance') return f.symmetric ? undefined : linear(normal)
      if (f.profile?.inset !== undefined) return undefined
      if (f.profile?.kind === 'rect' && field === 'profile.w') return linear(u)
      if (f.profile?.kind === 'rect' && field === 'profile.h') return linear(v)
      if (f.profile?.kind === 'circle' && field === 'profile.r') {
        const top = [...mid] as V3
        top[normal] = hi[normal]
        const across = u
        if (!close(size[across], 2 * value)) return undefined
        const b = [...top] as V3
        b[across] += value
        return { kind: 'radius', a: top, b, dir: unit(normal) }
      }
      return undefined
    }
    default:
      return undefined
  }
}

/** The body's main line: the body, its target, that one's target... (not the tools cut from or joined to it). */
function mainLine(doc: Doc, body: string): Set<string> {
  const out = new Set<string>()
  let cur: string | undefined = body
  for (let guard = 0; cur && guard < 1000 && !out.has(cur); guard++) {
    out.add(cur)
    const f = doc.features.find((x) => x.name === cur)
    if (!f) break
    cur = f.type === 'instance' ? f.of : f.type === 'solids' ? f.source : 'target' in f && typeof f.target === 'string' ? f.target : undefined
  }
  return out
}

/** Bodies that have dimensions: the built bodies made by features (not board parts or the board). */
export function dimensionBodies(doc: Doc, build: BuildResult): string[] {
  const names = new Set(doc.features.map((f) => f.name))
  return build.bodies.filter((b) => names.has(b))
}

export type SketchAnchors = Record<string, Record<string, { kind: 'linear' | 'radius'; a: V3; b: V3; dir: V3 }>>

/** What the kernel gives get_dimensions: sketch dimensions in the world (as the sketch lies) and the moves mates made. */
export interface DimensionContext {
  sketchAnchors: SketchAnchors
  poses: Record<string, Pose>
}

/** What to ask the kernel for these bodies' dimensions: the sketches in their histories and the mated features. */
export function dimensionInputs(doc: Doc, bodies: string[]): { sketches: string[]; mated: string[] } {
  const feats = [...new Set(bodies.flatMap((b) => historyOf(doc, b)))]
  return { sketches: [...new Set(feats.flatMap(sketchesOf))], mated: feats.filter((f) => 'mate' in f && !!f.mate).map((f) => f.name) }
}

/** The dimensions of one body: overall size and every dimension in its history. */
export function bodyDimensions(doc: Doc, build: BuildResult, body: string, ctx: Partial<DimensionContext> = {}): BodyDimensions {
  const params = new Map(Object.entries(build.parameters ?? {}))
  const status = new Map(build.features.map((f) => [f.name, f]))
  const box = status.get(body)?.bbox
  const dims: Dimension[] = []
  const main = mainLine(doc, body)
  const sketchAnchors = ctx.sketchAnchors ?? {}
  const poses = posesToBody(doc, build, body, ctx.poses)

  for (const f of historyOf(doc, body)) {
    const fb = status.get(f.name)?.ok ? status.get(f.name)?.bbox : undefined
    const P = poses.get(f.name)
    // From the feature as made to the body: its own translate / rotate, then the moves on the way to the body.
    const own = P ? ownPlacement(f, params) : undefined
    const OP = P && own ? compose(P, own) : undefined
    const lbox = OP ? localBox(f, params, fb) : undefined
    for (const [field, label, u] of specsOf(f)) {
      const e = get(f, field)
      if (!isExpr(e)) continue
      const value = resolve(e, params)
      const p = parameterOf(e, doc)
      const local = OP ? anchorOf(f, field, value, lbox) : undefined
      let anchor = local && OP ? moveAnchor(local, OP) : undefined
      // Tools (pockets, clips joined on) keep their radius on the model; their lengths would bury the body in lines.
      if (anchor?.kind === 'linear' && !main.has(f.name)) anchor = undefined
      dims.push({ id: `${f.name}.${field}`, feature: f.name, field, label, expr: e, ...(value !== undefined ? { value: round(value) } : {}), unit: u, ...(p ? { parameter: p } : {}), ...(anchor ? { anchor } : {}) })
    }
    // A sketch lies where it says; the feature made from it moves the same way.
    const SP = OP
    for (const sn of sketchesOf(f)) {
      const s = doc.sketches.find((x) => x.name === sn)
      if (!s) continue
      s.constraints.forEach((c, i) => {
        const u = SKETCH_KINDS[c.kind]
        if (u === undefined || !('value' in c) || !isExpr(c.value)) return
        const value = resolve(c.value, params)
        const p = parameterOf(c.value, doc)
        const raw = SP ? sketchAnchors[sn]?.[`constraints.${i}.value`] : undefined
        const at = raw && SP ? moveAnchor(raw, SP) : undefined
        // As for features: a tool's sketch keeps its radii on the model, not its lengths.
        const anchor = at?.kind === 'linear' && !main.has(f.name) ? undefined : at
        dims.push({ id: `sketch:${sn}.constraints.${i}.value`, sketch: sn, field: `constraints.${i}.value`, label: summarizeConstraint(c).replace(/ = .*$/, ''), expr: c.value, ...(value !== undefined ? { value: round(value) } : {}), unit: u, ...(p ? { parameter: p } : {}), ...(anchor ? { anchor } : {}) })
      })
      s.entities.forEach((e, i) => {
        // A radius constraint sets this circle: its own r is only the solver's first guess.
        if (e.kind !== 'circle' || !isExpr(e.r) || radiusConstrained(s, e.id)) return
        const value = resolve(e.r, params)
        const p = parameterOf(e.r, doc)
        const raw = SP ? sketchAnchors[sn]?.[`entities.${i}.r`] : undefined
        const anchor = raw && SP ? moveAnchor(raw, SP) : undefined
        dims.push({ id: `sketch:${sn}.entities.${i}.r`, sketch: sn, field: `entities.${i}.r`, label: `radius ${e.id}`, expr: e.r, ...(value !== undefined ? { value: round(value) } : {}), unit: 'mm', ...(p ? { parameter: p } : {}), ...(anchor ? { anchor } : {}) })
      })
    }
  }

  const overall: OverallDimension[] = []
  if (box) {
    const [lo, hi] = box
    for (const [axis, i] of Object.entries(AX) as [Axis, number][]) {
      const length = round(hi[i] - lo[i])
      if (length <= 0) continue
      const edge = boxEdge(lo, hi, i)
      // A feature size that spans the same stretch of this axis is the body's size: show it as one editable line.
      // Either way round (a mirror swaps the ends).
      const spans = (x: NonNullable<Dimension['anchor']>) => {
        const [p, q] = x.a[i] <= x.b[i] ? [x.a[i], x.b[i]] : [x.b[i], x.a[i]]
        return close(p, lo[i], 1e-6) && close(q, hi[i], 1e-6) && [0, 1, 2].every((j) => j === i || close(x.a[j], x.b[j], 1e-6))
      }
      const same = dims.find((d) => d.anchor?.kind === 'linear' && spans(d.anchor))
      overall.push({ axis, length, ...edge, ...(same ? { dimension: same.id } : {}) })
    }
  }
  return { name: body, ...(box ? { bbox: box } : {}), overall, dimensions: dims }
}

/** A dimension line to draw (viewport overlay, render): world mm, as built. */
export interface DimLine {
  /** Unique on screen. */
  key: string
  body: string
  kind: 'linear' | 'radius'
  a: V3
  b: V3
  /** Which way the line sits off the body (linear). */
  dir: V3
  text: string
  /** The dimension set_dimension changes (absent: only measured). */
  id?: string
  /** The expression behind it, for the editor, and its value now. */
  expr?: string | number
  value?: number
  parameter?: string
  /** How far off the body, in steps of the gap (overall sizes 1, feature sizes 2). */
  level: number
  /** Failing checks it is about: drawn in the warning color. */
  failing?: string[]
  /** Linear sizes: the box and axis they measure, so a viewer can move the line to the edges facing the camera. */
  box?: [V3, V3]
  axis?: Axis
}

/**
 * A value as shown: lengths (unit mm, the default) in the display unit with
 * its decimals (trailing zeros dropped; one decimal fewer from 100 up);
 * angles with °; counts as they are. Inch values get ".
 */
export function fmtValue(v: number | undefined, unit = 'mm', display?: DisplayUnits): string {
  if (v === undefined) return '?'
  if (unit === '°') return `${trim(v.toFixed(2))}°`
  if (unit !== 'mm') return trim(v.toFixed(2))
  const inch = display?.unit === 'in'
  const x = inch ? v / MM_PER_IN : v
  const dec = Math.max(0, Math.min(6, display?.decimals ?? (inch ? 3 : 2)))
  const t = trim(x.toFixed(Math.abs(x) >= 100 ? Math.max(0, dec - 1) : dec))
  return inch ? `${t}"` : t
}

const trim = (s: string) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s)
export const MM_PER_IN = 25.4

/**
 * A typed value as the document takes it (mm): a plain number is in the
 * display unit and converted ("1.5" in inch → 38.1); an expression is kept
 * as written, since the parameters it names are in mm.
 */
export function toDocValue(text: string, display?: DisplayUnits): Expr {
  const t = text.trim().replace(/"$/, '')
  if (!/^-?\d+(\.\d+)?$/.test(t)) return t
  const n = Number(t)
  return display?.unit === 'in' ? Math.round(n * MM_PER_IN * 1e6) / 1e6 : n
}

/** A document value (mm) as the editor shows it: numbers in the display unit, expressions as they are. */
export function fromDocValue(e: Expr, display?: DisplayUnits): string {
  if (typeof e !== 'number' || display?.unit !== 'in') return String(e)
  return trim((e / MM_PER_IN).toFixed(6))
}

/** Lines for a body: its overall size (merged with the feature size that sets it) and every placed feature dimension. */
export function dimLines(d: BodyDimensions, display?: DisplayUnits): DimLine[] {
  const byId = new Map(d.dimensions.map((x) => [x.id, x]))
  const out: DimLine[] = []
  const used = new Set<string>()
  for (const o of d.overall) {
    const dim = o.dimension ? byId.get(o.dimension) : undefined
    if (dim) used.add(dim.id)
    const failing = [...new Set([...(o.failing ?? []), ...(dim?.failing ?? [])])]
    out.push({ key: `${d.name}#${o.axis}`, body: d.name, kind: 'linear', a: o.a, b: o.b, dir: o.dir, text: fmtValue(o.length, 'mm', display), level: 1, ...(d.bbox ? { box: d.bbox, axis: o.axis } : {}), ...(failing.length ? { failing } : {}), ...editable(dim) })
  }
  for (const x of d.dimensions) {
    if (!x.anchor || used.has(x.id)) continue
    const text = x.anchor.kind === 'radius' ? `R${fmtValue(x.value, 'mm', display)}` : fmtValue(x.value, x.unit, display)
    const { kind, a, b, dir, box, axis } = x.anchor
    out.push({ key: `${d.name}#${x.id}`, body: d.name, kind, a, b, dir, text, level: 2, ...(box && axis ? { box, axis } : {}), ...(x.failing ? { failing: x.failing } : {}), ...editable(x) })
  }
  return out
}

function editable(d: Dimension | undefined): Partial<DimLine> {
  return d ? { id: d.id, expr: d.expr, ...(d.value !== undefined ? { value: d.value } : {}), ...(d.parameter ? { parameter: d.parameter } : {}) } : {}
}

/** A radius constraint on this circle or arc: its r field does not set its size. */
function radiusConstrained(s: Doc['sketches'][number], id: string): boolean {
  return s.constraints.some((c) => c.kind === 'radius' && c.of === id)
}

/** The fields set_dimension may change on this feature or sketch (checked before writing). */
export function dimensionFields(owner: Feature | Doc['sketches'][number], isSketch: boolean): string[] {
  if (isSketch) {
    const s = owner as Doc['sketches'][number]
    return [
      ...s.constraints.flatMap((c, i) => (SKETCH_KINDS[c.kind] !== undefined ? [`constraints.${i}.value`] : [])),
      ...s.entities.flatMap((e, i) => (e.kind === 'circle' && !radiusConstrained(s, e.id) ? [`entities.${i}.r`] : [])),
    ]
  }
  return specsOf(owner as Feature).map(([f]) => f)
}

/** Writes value at path (the parent object must exist; a missing optional leaf is added). */
export function setAt(o: Record<string, unknown>, path: string, value: Expr) {
  const keys = path.split('.')
  let cur: unknown = o
  for (const k of keys.slice(0, -1)) {
    const next = (cur as Record<string, unknown>)[k]
    if (next === null || typeof next !== 'object') throw new Error(`"${path}" is not set on this feature (it has no ${k}); set the whole ${k} with update_feature first`)
    cur = next
  }
  const leaf = keys[keys.length - 1]
  const old = (cur as Record<string, unknown>)[leaf]
  if (old !== undefined && !isExpr(old)) throw new Error(`"${path}" is not a single number (it is ${JSON.stringify(old)}); give one of its elements, e.g. "${path}.0"`)
  ;(cur as Record<string, unknown>)[leaf] = value
}

/** Names in an expression that are not parameters (so a typo is refused instead of breaking the build). */
export function unknownNames(e: Expr, doc: Doc): string[] {
  if (typeof e !== 'string') return []
  const known = new Set(doc.parameters.map((p) => p.name))
  let names: string[]
  try {
    names = namesIn(e)
  } catch (err) {
    throw new Error(`"${e}" is not a valid expression: ${(err as Error).message}`)
  }
  return [...new Set(names.filter((n) => !known.has(n)))]
}

/**
 * Where a parameter is used, directly or through other parameters: the
 * parameters that derive from it, and the features, sketches and checks
 * that name any of those.
 */
export function parameterUsers(doc: Doc, name: string): { parameters: string[]; features: string[]; sketches: string[]; checks: string[] } {
  const names = (v: unknown, out: Set<string>) => {
    if (typeof v === 'string') {
      try {
        for (const n of namesIn(v)) out.add(n)
      } catch {
        // not an expression
      }
    } else if (Array.isArray(v)) v.forEach((x) => names(x, out))
    else if (v && typeof v === 'object') for (const x of Object.values(v)) names(x, out)
  }
  const uses = (v: unknown, set: Set<string>) => {
    const found = new Set<string>()
    names(v, found)
    return [...found].some((n) => set.has(n))
  }
  // Parameters that derive from it, to any depth.
  const reach = new Set([name])
  for (let grew = true; grew; ) {
    grew = false
    for (const p of effectiveParameters(doc)) if (!reach.has(p.name) && uses(p.expr, reach)) reach.add(p.name), (grew = true)
  }
  // Names, targets and tools are feature names, not expressions.
  const strip = (f: Record<string, unknown>) => ({ ...f, name: undefined, target: undefined, tools: undefined, of: undefined, sketch: undefined, source: undefined, holes: undefined, from: undefined, url: undefined, text: undefined, note: undefined, color: undefined, material: undefined })
  return {
    parameters: [...reach].filter((n) => n !== name),
    features: doc.features.filter((f) => uses(strip(f as unknown as Record<string, unknown>), reach)).map((f) => f.name),
    sketches: doc.sketches.filter((s) => uses({ points: s.points, entities: s.entities, constraints: s.constraints, offset: s.offset }, reach)).map((s) => s.name),
    checks: doc.checks.filter((c) => uses({ ...c, name: undefined, note: undefined }, reach)).map((c) => c.name),
  }
}

/** Marks each dimension and overall size with the failing checks it is about (in place). */
export function markFailing(doc: Doc, dims: BodyDimensions[], failing: { name: string }[]) {
  if (!failing.length) return
  const m = failingDimensions(doc, dims, failing)
  for (const b of dims) {
    for (const d of b.dimensions) {
      const f = m.get(d.id)
      if (f) d.failing = f
    }
    for (const o of b.overall) {
      const f = m.get(`${b.name}#${o.axis}`)
      if (f) o.failing = f
    }
  }
}

/**
 * Failing checks by the dimensions they are about: a check that names a
 * parameter (expr, min, margin) flags every dimension that is that parameter
 * or one derived from it; a check on bodies (min_wall, inside, no_overlap,
 * min_distance, volume, mass) flags those bodies' overall sizes. Keys are
 * dimension ids and "<body>#X|Y|Z"; values the failing checks' names.
 */
export function failingDimensions(doc: Doc, dims: BodyDimensions[], failing: { name: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const add = (k: string, check: string) => {
    const l = out.get(k) ?? []
    if (!l.includes(check)) l.push(check)
    out.set(k, l)
  }
  const exprNames = (v: unknown, acc: Set<string>) => {
    if (typeof v === 'string') {
      try {
        for (const n of namesIn(v)) acc.add(n)
      } catch {
        // a body name, not an expression
      }
    } else if (Array.isArray(v)) v.forEach((x) => exprNames(x, acc))
    else if (v && typeof v === 'object') for (const x of Object.values(v)) exprNames(x, acc)
  }
  const params = new Set(doc.parameters.map((p) => p.name))
  for (const f of failing) {
    const c = doc.checks.find((x) => x.name === f.name)
    if (!c) continue
    const bodiesIn = new Set<string>()
    for (const k of ['a', 'b', 'inner', 'outer', 'target', 'hole', 'shaft'] as const) {
      const v = (c as Record<string, unknown>)[k]
      if (typeof v === 'string') bodiesIn.add(v)
    }
    const names = new Set<string>()
    exprNames({ ...c, name: undefined, note: undefined, kind: undefined, a: undefined, b: undefined, inner: undefined, outer: undefined, target: undefined, hole: undefined, shaft: undefined, fit: undefined }, names)
    // The parameters it reads and those they come from: the sizes that can fix it.
    const reach = new Set([...names].filter((n) => params.has(n)))
    for (let grew = true; grew; ) {
      grew = false
      for (const p of effectiveParameters(doc)) {
        if (!reach.has(p.name)) continue
        const inner = new Set<string>()
        exprNames(p.expr, inner)
        for (const n of inner) if (params.has(n) && !reach.has(n)) reach.add(n), (grew = true)
      }
    }
    for (const body of dims) {
      for (const d of body.dimensions) if (d.parameter && reach.has(d.parameter)) add(d.id, c.name)
      if (bodiesIn.has(body.name)) for (const o of body.overall) add(`${body.name}#${o.axis}`, c.name)
    }
  }
  return out
}

function round(v: number) {
  return Math.round(v * 1e4) / 1e4 + 0
}
