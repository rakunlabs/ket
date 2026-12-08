// Dimensions on the model: read every size of a body with the expression
// behind it, measure one face or edge, and change a dimension where it is
// defined (the feature field, the sketch constraint, or the parameter it
// names). The viewport's dimension view and click-to-edit run on these.

import { z } from 'zod'

import { type Doc, type Expr, cloneDoc } from './doc'
import { namesIn } from './expr'
import { bodyDimensions, dimensionBodies, dimensionFields, dimensionInputs, markFailing, parameterUsers, setAt, unknownNames } from './dimensions'
import { applyOp, define } from './registry'
import { expr, featureRef } from './schema'

define({
  name: 'get_dimensions',
  group: 'query',
  kind: 'query',
  description:
    'The dimensions of a body as a person edits them: its overall size along X, Y and Z, and every number in the features and sketches it is made from (box size, radius, fillet, shell thickness, hole diameter, extrude distance, sketch lengths, positions), each with its id, label, expression, value and the parameter it names. anchor says where a dimension sits on the model (as built, through moves, mates and mirrors; sketch lengths and radii too). failing names the failing checks a dimension can fix (it is, or feeds, a parameter the check reads; or the check is on this body). Preview a change with preview_dimension, make it with set_dimension by its id. Without name: every visible body.',
  args: z.object({ name: featureRef.optional().describe('A body (default: every visible body)') }),
  examples: [{ name: 'case' }],
  async run(ctx, a) {
    const build = await ctx.kernel.build()
    if (a.name && !ctx.doc.features.some((f) => f.name === a.name)) throw new Error(`no feature "${a.name}"; bodies are: ${build.bodies.join(', ') || '(none)'}`)
    const names = a.name ? [a.name] : dimensionBodies(ctx.doc, build)
    const need = dimensionInputs(ctx.doc, names)
    const dc = await ctx.kernel.dimensionContext(need.sketches, need.mated)
    const bodies = names.map((n) => bodyDimensions(ctx.doc, build, n, dc))
    if (ctx.doc.checks.length) markFailing(ctx.doc, bodies, (await ctx.kernel.checks()).filter((c) => !c.ok))
    return { bodies }
  },
})

define({
  name: 'measure_element',
  group: 'query',
  kind: 'query',
  description:
    'Measure one face or edge of a body by its index (as list_faces / list_edges number them, and as the viewport picks them). Plane face: size, area, normal and opposite (the nearest parallel face facing back: across material = wall thickness, across a gap = slot width). Cylinder: diameter, axis, length, hole or shaft. Faces also say made_by: the feature in the body\'s history that made that face (the hole\'s cutting tool, the fillet, the box), so you know which feature to change. Edge: length; circle or arc: radius, diameter, center, arc angle. Use it to read the size of a hole, a wall or an edge before changing it.',
  args: z.object({
    name: featureRef,
    face: z.number().int().min(0).optional(),
    edge: z.number().int().min(0).optional(),
    point: z.tuple([z.number(), z.number(), z.number()]).optional().describe('Triangle-mesh bodies (STL / 3MF) have no face indices: give a point on the surface instead; the answer is the flat patch there (size, area, normal) and wall, the material thickness behind it'),
    other: z
      .object({ name: featureRef, face: z.number().int().min(0).optional(), edge: z.number().int().min(0).optional() })
      .optional()
      .describe('A second face or edge (of this body or another): then the answer is between the two: distance (and its end points from, to), angle between their directions, plane_gap for two parallel planes, axis_distance for two parallel axes (hole to hole), axis_to_plane (a hole to a face)'),
  }),
  examples: [{ name: 'case', face: 4 }, { name: 'case', edge: 12 }, { name: 'plate', face: 7, other: { name: 'plate', face: 9 } }],
  async run(ctx, a) {
    if (a.point) {
      if (a.face !== undefined || a.edge !== undefined || a.other) throw new Error('point is for triangle-mesh bodies alone; do not combine it with face, edge or other')
      return { name: a.name, ...(await ctx.kernel.meshFacet(a.name, a.point)) }
    }
    if ((a.face === undefined) === (a.edge === undefined)) throw new Error('give exactly one of face or edge (an index from list_faces / list_edges), or point on a triangle-mesh body')
    if (a.other) return { a: { name: a.name, face: a.face, edge: a.edge }, b: a.other, ...(await ctx.kernel.elementsBetween({ name: a.name, face: a.face, edge: a.edge }, a.other)) }
    return { name: a.name, ...(await ctx.kernel.element(a.name, a.face !== undefined ? 'face' : 'edge', (a.face ?? a.edge)!)) }
  },
})

/**
 * What a dimension id points at: the feature or sketch, the field, what is
 * there now, and the parameter the change goes to (when it is one and to is
 * not "field"). Errors say what ids look like and what exists.
 */
export function dimensionTarget(doc: Doc, id: string, to: 'auto' | 'field' | 'parameter' = 'auto'): { feature?: string; sketch?: string; field: string; current: unknown; parameter?: string } {
  const isSketch = id.startsWith('sketch:')
  const rest = isSketch ? id.slice(7) : id
  const dot = rest.indexOf('.')
  if (dot <= 0) throw new Error(`"${id}" is not a dimension id; ids look like "case_body.size.0" or "sketch:plate.constraints.2.value" (get_dimensions lists them)`)
  const owner = rest.slice(0, dot)
  const field = rest.slice(dot + 1)
  const target = isSketch ? doc.sketches.find((s) => s.name === owner) : doc.features.find((f) => f.name === owner)
  if (!target) throw new Error(isSketch ? `no sketch "${owner}"; sketches are: ${doc.sketches.map((s) => s.name).join(', ') || '(none)'}` : `no feature "${owner}"; features are: ${doc.features.map((f) => f.name).join(', ') || '(none)'}`)
  const allowed = dimensionFields(target as never, isSketch)
  if (!allowed.includes(field)) throw new Error(`"${field}" is not a dimension of ${isSketch ? 'sketch' : 'feature'} "${owner}"; it has: ${allowed.join(', ') || '(none)'}`)
  // The expression there now (a missing optional field has none).
  let current: unknown = target
  for (const k of field.split('.')) current = current && typeof current === 'object' ? (current as Record<string, unknown>)[k] : undefined
  const param = typeof current === 'string' && /^[A-Za-z_]\w*$/.test(current.trim()) && doc.parameters.some((p) => p.name === current.trim()) ? current.trim() : undefined
  if (to === 'parameter' && !param) throw new Error(`${id} is ${JSON.stringify(current ?? null)}, not a single parameter; use to: "field" (or auto) to write the value there`)
  return { ...(isSketch ? { sketch: owner } : { feature: owner }), field, current, ...(param && to !== 'field' ? { parameter: param } : {}) }
}

define({
  name: 'preview_dimension',
  group: 'query',
  kind: 'query',
  description:
    'What a set_dimension would do, without saving: where the value goes (the parameter or the field), what else uses that parameter (derived parameters, features, sketches, checks), and, built on its own, which features would fail and which checks would start or stop failing. Use it before changing a size that many things depend on.',
  args: z.object({ id: z.string(), value: expr, to: z.enum(['auto', 'field', 'parameter']).optional() }),
  examples: [{ id: 'case_body.size.0', value: 60 }],
  async run(ctx, a) {
    // The same checks and change as set_dimension, on a copy.
    const out = applyOp(ctx.doc, { cmd: 'set_dimension', args: { id: a.id, value: a.value, ...(a.to ? { to: a.to } : {}) } })
    const next = out.doc
    const { parameter, current, ...where } = dimensionTarget(ctx.doc, a.id, a.to)
    const users = parameter ? parameterUsers(ctx.doc, parameter) : undefined
    const result: Record<string, unknown> = { change: out.summary, ...where, now: current ?? null, ...(parameter ? { parameter, used_by: users } : {}) }
    if (!ctx.kernelFor) return { ...result, built: false, note: 'open the project in a browser to build the preview' }
    try {
      const before = await ctx.kernel.checks()
      const k = ctx.kernelFor(next)
      const build = await k.build()
      const after = build.parameterError ? [] : await k.checks()
      const was = new Map(before.map((c) => [c.name, c.ok]))
      result.built = true
      if (build.parameterError) result.parameter_error = build.parameterError
      result.failed_features = build.features.filter((f) => !f.ok).map((f) => ({ name: f.name, error: f.error }))
      result.checks_failing = after.filter((c) => !c.ok && was.get(c.name) !== false).map((c) => ({ name: c.name, detail: c.detail }))
      result.checks_fixed = after.filter((c) => c.ok && was.get(c.name) === false).map((c) => c.name)
      result.ok = !build.parameterError && !(result.failed_features as unknown[]).length && !(result.checks_failing as unknown[]).length
    } finally {
      // Leave the kernel on the current design.
      await ctx.kernel.build()
    }
    return result
  },
})

define({
  name: 'set_dimension',
  group: 'cad',
  kind: 'mutate',
  description:
    'Change one dimension by the id get_dimensions gives ("case_body.size.0", "lid.r", "sketch:plate.constraints.3.value"). When the dimension is a single parameter (size.0 = "case_w"), the parameter changes (in the active configuration when one is used), so everything else that uses it follows; pass to: "field" to write the feature field instead and leave the parameter alone. The value is a number or an expression over parameters.',
  args: z.object({
    id: z.string().describe('Dimension id from get_dimensions'),
    value: expr,
    to: z.enum(['auto', 'field', 'parameter']).optional().describe('auto (default): the parameter when the dimension is one parameter, else the field'),
  }),
  examples: [{ id: 'case_body.size.2', value: 30 }, { id: 'standoff.r', value: 'screw_d/2 + 1' }],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const value: Expr = a.value
    const unknown = unknownNames(value, next)
    if (unknown.length) throw new Error(`${unknown.join(', ')} ${unknown.length > 1 ? 'are not parameters' : 'is not a parameter'}; parameters are: ${next.parameters.map((p) => p.name).join(', ') || '(none; add them with set_parameters)'}`)

    const t = dimensionTarget(next, a.id, a.to)
    const param = t.parameter ? next.parameters.find((p) => p.name === t.parameter) : undefined
    const target = t.sketch ? next.sketches.find((s) => s.name === t.sketch)! : next.features.find((f) => f.name === t.feature)!

    if (param) {
      if (typeof value === 'string' && namesIn(value).includes(param.name)) throw new Error(`${param.name} cannot be set from itself ("${value}"); give its new value, or pass to: "field" to write "${value}" into ${a.id} only`)
      const conf = next.configuration ? next.configurations?.find((c) => c.name === next.configuration) : undefined
      if (conf) conf.values[param.name] = value
      else param.expr = value
      return { doc: next, summary: `${a.id} → parameter ${param.name} = ${value}${conf ? ` (configuration ${conf.name})` : ''}` }
    }
    setAt(target as unknown as Record<string, unknown>, t.field, value)
    return { doc: next, summary: `${a.id} = ${value}` }
  },
})
