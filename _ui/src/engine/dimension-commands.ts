// Dimensions on the model: read every size of a body with the expression
// behind it, measure one face or edge, and change a dimension where it is
// defined (the feature field, the sketch constraint, or the parameter it
// names). The viewport's dimension view and click-to-edit run on these.

import { z } from 'zod'

import { type Expr, cloneDoc } from './doc'
import { namesIn } from './expr'
import { bodyDimensions, dimensionBodies, dimensionFields, setAt, unknownNames } from './dimensions'
import { define } from './registry'
import { expr, featureRef } from './schema'

define({
  name: 'get_dimensions',
  group: 'query',
  kind: 'query',
  description:
    'The dimensions of a body as a person edits them: its overall size along X, Y and Z, and every number in the features and sketches it is made from (box size, radius, fillet, shell thickness, hole diameter, extrude distance, sketch lengths, positions), each with its id, label, expression, value and the parameter it names. anchor says where a dimension sits on the model when it is plain (a box width along its edge). Change one with set_dimension by its id. Without name: every visible body.',
  args: z.object({ name: featureRef.optional().describe('A body (default: every visible body)') }),
  examples: [{ name: 'case' }],
  async run(ctx, a) {
    const build = await ctx.kernel.build()
    if (a.name && !ctx.doc.features.some((f) => f.name === a.name)) throw new Error(`no feature "${a.name}"; bodies are: ${build.bodies.join(', ') || '(none)'}`)
    const names = a.name ? [a.name] : dimensionBodies(ctx.doc, build)
    return { bodies: names.map((n) => bodyDimensions(ctx.doc, build, n)) }
  },
})

define({
  name: 'measure_element',
  group: 'query',
  kind: 'query',
  description:
    'Measure one face or edge of a body by its index (as list_faces / list_edges number them, and as the viewport picks them). Plane face: size, area, normal and opposite (the nearest parallel face facing back: across material = wall thickness, across a gap = slot width). Cylinder: diameter, axis, length, hole or shaft. Edge: length; circle or arc: radius, diameter, center, arc angle. Use it to read the size of a hole, a wall or an edge before changing it.',
  args: z.object({ name: featureRef, face: z.number().int().min(0).optional(), edge: z.number().int().min(0).optional() }),
  examples: [{ name: 'case', face: 4 }, { name: 'case', edge: 12 }],
  async run(ctx, a) {
    if ((a.face === undefined) === (a.edge === undefined)) throw new Error('give exactly one of face or edge (an index from list_faces / list_edges)')
    return { name: a.name, ...(await ctx.kernel.element(a.name, a.face !== undefined ? 'face' : 'edge', (a.face ?? a.edge)!)) }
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

    const sketch = a.id.startsWith('sketch:')
    const rest = sketch ? a.id.slice(7) : a.id
    const dot = rest.indexOf('.')
    if (dot <= 0) throw new Error(`"${a.id}" is not a dimension id; ids look like "case_body.size.0" or "sketch:plate.constraints.2.value" (get_dimensions lists them)`)
    const owner = rest.slice(0, dot)
    const field = rest.slice(dot + 1)
    const target = sketch ? next.sketches.find((s) => s.name === owner) : next.features.find((f) => f.name === owner)
    if (!target) throw new Error(sketch ? `no sketch "${owner}"; sketches are: ${next.sketches.map((s) => s.name).join(', ') || '(none)'}` : `no feature "${owner}"; features are: ${next.features.map((f) => f.name).join(', ') || '(none)'}`)
    const allowed = dimensionFields(target as never, sketch)
    if (!allowed.includes(field)) throw new Error(`"${field}" is not a dimension of ${sketch ? 'sketch' : 'feature'} "${owner}"; it has: ${allowed.join(', ') || '(none)'}`)

    // The expression there now (a missing optional field has none).
    let current: unknown = target
    for (const k of field.split('.')) current = current && typeof current === 'object' ? (current as Record<string, unknown>)[k] : undefined
    const param = typeof current === 'string' && /^[A-Za-z_]\w*$/.test(current.trim()) ? next.parameters.find((p) => p.name === current.trim()) : undefined
    const to = a.to ?? 'auto'
    if (to === 'parameter' && !param) throw new Error(`${a.id} is ${JSON.stringify(current ?? null)}, not a single parameter; use to: "field" (or auto) to write the value there`)

    if (param && to !== 'field') {
      if (typeof value === 'string' && namesIn(value).includes(param.name)) throw new Error(`${param.name} cannot be set from itself ("${value}"); give its new value, or pass to: "field" to write "${value}" into ${a.id} only`)
      const conf = next.configuration ? next.configurations?.find((c) => c.name === next.configuration) : undefined
      if (conf) conf.values[param.name] = value
      else param.expr = value
      return { doc: next, summary: `${a.id} → parameter ${param.name} = ${value}${conf ? ` (configuration ${conf.name})` : ''}` }
    }
    setAt(target as unknown as Record<string, unknown>, field, value)
    return { doc: next, summary: `${a.id} = ${value}` }
  },
})
