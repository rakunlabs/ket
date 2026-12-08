// Dimensions of a body as a person edits them: its overall size, and every
// number in its history (feature fields and sketch constraints) with the
// expression behind it, so the viewport can show them on the model and an
// edit goes back to the field (set_dimension) or the parameter it names.

import { type Doc, type Expr, type Feature, inputsOf, sketchesOf } from './doc'
import { namesIn, num } from './expr'
import type { BuildResult } from './kernel/types'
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

/** Features that keep their input where it was built: an anchor drawn at the input's box still sits on the body. */
const IN_PLACE = new Set<Feature['type']>(['boolean', 'fillet', 'chamfer', 'shell', 'hole', 'insert_boss', 'shaft_feature', 'draft', 'brick_interface'])

/** True when the feature's geometry reaches the body without being moved, copied or mirrored on the way. */
function inPlace(doc: Doc, from: string, body: string): boolean {
  let cur = from
  for (let guard = 0; guard < 1000 && cur !== body; guard++) {
    const i = doc.features.findIndex((f) => f.name === cur)
    const next = doc.features.slice(i + 1).find((f) => inputsOf(f).includes(cur))
    if (!next || !IN_PLACE.has(next.type)) return false
    cur = next.name
  }
  return cur === body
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

/** Where a feature dimension sits on the model, when the feature's own box tells it plainly. */
function anchorOf(f: Feature, field: string, value: number | undefined, bbox: [V3, V3] | undefined): Dimension['anchor'] {
  if (!bbox || value === undefined) return undefined
  const rotated = 'rotate' in f && Array.isArray(f.rotate) && f.rotate.some((v) => v !== 0 && v !== '0')
  if (rotated || ('mate' in f && f.mate)) return undefined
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

/** The dimensions of one body: overall size and every dimension in its history. */
export function bodyDimensions(doc: Doc, build: BuildResult, body: string, bbox?: [V3, V3]): BodyDimensions {
  const params = new Map(Object.entries(build.parameters ?? {}))
  const status = new Map(build.features.map((f) => [f.name, f]))
  const box = bbox ?? status.get(body)?.bbox
  const dims: Dimension[] = []
  const main = mainLine(doc, body)

  for (const f of historyOf(doc, body)) {
    const fb = status.get(f.name)?.ok ? status.get(f.name)?.bbox : undefined
    const placed = fb && inPlace(doc, f.name, body)
    for (const [field, label, u] of specsOf(f)) {
      const e = get(f, field)
      if (!isExpr(e)) continue
      const value = resolve(e, params)
      const p = parameterOf(e, doc)
      let anchor = placed ? anchorOf(f, field, value, fb) : undefined
      // Tools (pockets, clips joined on) keep their radius on the model; their lengths would bury the body in lines.
      if (anchor?.kind === 'linear' && !main.has(f.name)) anchor = undefined
      dims.push({ id: `${f.name}.${field}`, feature: f.name, field, label, expr: e, ...(value !== undefined ? { value: round(value) } : {}), unit: u, ...(p ? { parameter: p } : {}), ...(anchor ? { anchor } : {}) })
    }
    for (const sn of sketchesOf(f)) {
      const s = doc.sketches.find((x) => x.name === sn)
      if (!s) continue
      s.constraints.forEach((c, i) => {
        const u = SKETCH_KINDS[c.kind]
        if (u === undefined || !('value' in c) || !isExpr(c.value)) return
        const value = resolve(c.value, params)
        const p = parameterOf(c.value, doc)
        dims.push({ id: `sketch:${sn}.constraints.${i}.value`, sketch: sn, field: `constraints.${i}.value`, label: summarizeConstraint(c).replace(/ = .*$/, ''), expr: c.value, ...(value !== undefined ? { value: round(value) } : {}), unit: u, ...(p ? { parameter: p } : {}) })
      })
      s.entities.forEach((e, i) => {
        if (e.kind !== 'circle' || !isExpr(e.r)) return
        const value = resolve(e.r, params)
        const p = parameterOf(e.r, doc)
        dims.push({ id: `sketch:${sn}.entities.${i}.r`, sketch: sn, field: `entities.${i}.r`, label: `radius ${e.id}`, expr: e.r, ...(value !== undefined ? { value: round(value) } : {}), unit: 'mm', ...(p ? { parameter: p } : {}) })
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
      const same = dims.find((d) => d.anchor?.kind === 'linear' && close(d.anchor.a[i], edge.a[i], 1e-6) && close(d.anchor.b[i], edge.b[i], 1e-6) && [0, 1, 2].every((j) => j === i || close(d.anchor!.a[j], d.anchor!.b[j], 1e-6)))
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
  /** The expression behind it, for the editor. */
  expr?: string | number
  parameter?: string
  /** How far off the body, in steps of the gap (overall sizes 1, feature sizes 2). */
  level: number
  /** Linear sizes: the box and axis they measure, so a viewer can move the line to the edges facing the camera. */
  box?: [V3, V3]
  axis?: Axis
}

export function fmtValue(v: number | undefined, unit = 'mm'): string {
  if (v === undefined) return '?'
  const s = Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2)
  const t = s.replace(/\.?0+$/, '')
  return unit === '°' ? `${t}°` : t
}

/** Lines for a body: its overall size (merged with the feature size that sets it) and every placed feature dimension. */
export function dimLines(d: BodyDimensions): DimLine[] {
  const byId = new Map(d.dimensions.map((x) => [x.id, x]))
  const out: DimLine[] = []
  const used = new Set<string>()
  for (const o of d.overall) {
    const dim = o.dimension ? byId.get(o.dimension) : undefined
    if (dim) used.add(dim.id)
    out.push({ key: `${d.name}#${o.axis}`, body: d.name, kind: 'linear', a: o.a, b: o.b, dir: o.dir, text: fmtValue(o.length), level: 1, ...(d.bbox ? { box: d.bbox, axis: o.axis } : {}), ...editable(dim) })
  }
  for (const x of d.dimensions) {
    if (!x.anchor || used.has(x.id)) continue
    const text = x.anchor.kind === 'radius' ? `R${fmtValue(x.value)}` : fmtValue(x.value)
    const { kind, a, b, dir, box, axis } = x.anchor
    out.push({ key: `${d.name}#${x.id}`, body: d.name, kind, a, b, dir, text, level: 2, ...(box && axis ? { box, axis } : {}), ...editable(x) })
  }
  return out
}

function editable(d: Dimension | undefined): Partial<DimLine> {
  return d ? { id: d.id, expr: d.expr, ...(d.parameter ? { parameter: d.parameter } : {}) } : {}
}

/** The fields set_dimension may change on this feature or sketch (checked before writing). */
export function dimensionFields(owner: Feature | Doc['sketches'][number], isSketch: boolean): string[] {
  if (isSketch) {
    const s = owner as Doc['sketches'][number]
    return [
      ...s.constraints.flatMap((c, i) => (SKETCH_KINDS[c.kind] !== undefined ? [`constraints.${i}.value`] : [])),
      ...s.entities.flatMap((e, i) => (e.kind === 'circle' ? [`entities.${i}.r`] : [])),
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

function round(v: number) {
  return Math.round(v * 1e4) / 1e4 + 0
}
