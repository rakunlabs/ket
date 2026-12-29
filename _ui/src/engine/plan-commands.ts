// Planning and building a design with several agents: the plan (modules and
// interfaces), a builder's brief, checking built modules against it, and
// taking and merging a module. The server adds the branch and the claim to
// start_module, and the branch's changes to finish_module.

import { z } from 'zod'

import { type Doc, type Plan, cloneDoc, effectiveParameters } from './doc'
import { num, resolveParameters } from './expr'
import { checkPlan, envelopeOf, foreignChanges, interfaceDuty, moduleOf, validatePlan } from './plan'
import { type Op, applyOp, configKernel, define } from './registry'
import { expr, ident, vec2, vec3 } from './schema'
import { round } from './vec3'

const shape = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('box'), center: vec3, size: vec3, rotate: vec3.optional().describe('Degrees about its center, X then Y then Z') }),
  z.object({ kind: z.literal('cylinder'), from: vec3, to: vec3, r: expr, r2: expr.optional().describe('Radius at to, for a cone') }),
  z.object({ kind: z.literal('sphere'), center: vec3, r: expr }),
  z.object({ kind: z.literal('outline'), plane: z.enum(['XY', 'XZ', 'YZ']), points: z.array(vec2).min(3).max(64), from: expr, to: expr }).describe('A closed outline on a plane, drawn from one height to another along the plane\'s third axis'),
])

const fields = {
  title: z.string().max(60).optional().describe('Shown on the drawing, e.g. "Belt drive"'),
  brief: z.string().max(4000).optional().describe('What its builder must know: purpose, parts, materials, how it is made'),
  envelope: z.tuple([vec3, vec3]).describe('The space it may use: [min corner, max corner], world mm; expressions allowed'),
  sketch: z.array(shape).max(40).optional().describe('Rough shapes that show how it will look (5-15 are enough), world mm. Without them the envelope box is drawn'),
  bodies: z.array(z.string()).max(100).optional().describe('Bodies that belong to it but are not named <module>_...; "board" for the module that has the PCB'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'color must be #rrggbb').optional(),
}

const iface = z.object({
  name: ident,
  kind: z.enum(['shaft', 'bolt', 'face']).describe('shaft: a has the shaft, b the bore; bolt: a screw hole in both; face: flat faces that touch'),
  a: ident.describe('Module; the shaft side, or for face the one the axis points out of'),
  b: ident.describe('The other module'),
  at: vec3.describe('Point on the axis or in the touching plane, world mm'),
  axis: vec3.describe('Direction of the axis, or from a to b for a face'),
  d: expr.optional().describe('Nominal diameter: the shaft, or the screw (3 for M3)'),
  gap: expr.optional().describe('shaft: how much larger the bore may be (default 0.5)'),
  tol: expr.optional().describe('Allowed position error, mm (default 0.05)'),
  overlap: z.number().min(0).optional().describe('Intended overlap of the two modules, mm³ (meshed gears, press fits)'),
  note: z.string().max(400).optional(),
})

function need(doc: Doc): Plan {
  if (!doc.plan) throw new Error('the design has no plan; make one with set_plan')
  return doc.plan
}

function moduleIn(doc: Doc, name: string) {
  const plan = need(doc)
  const m = plan.modules.find((x) => x.name === name)
  if (!m) throw new Error(`no module "${name}"; modules are ${plan.modules.map((x) => x.name).join(', ')}`)
  return m
}

const compact = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

define({
  name: 'set_plan',
  group: 'plan',
  kind: 'mutate',
  description:
    'Plan a machine before building it, so the user sees how it will look and several agents can build it at once. modules: the parts of the machine that one agent can build alone, each with the space it may use (envelope), a brief and a rough sketch; interfaces: where two modules meet (a shaft in a bore, a screw through both, two faces), with exact world coordinates. The sketch is drawn in the viewport and in render until the module is built. A module owns every feature, sketch and parameter named <module> or <module>_.... Put shared sizes in parameters first and use them here. Replaces the plan (owner and status of modules that stay are kept); modules: [] removes it. Show the user render before building. Then agents take modules with start_module.',
  args: z.object({ modules: z.array(z.object({ name: ident, ...fields })).max(40), interfaces: z.array(iface).max(200).optional() }),
  examples: [
    {
      modules: [
        { name: 'base', title: 'Base', brief: 'Printed base, PETG, 3 mm walls', envelope: [[-40, -30, 0], [40, 30, 20]] },
        { name: 'motor', title: 'Motor and shaft', envelope: [[-20, -20, 20], [20, 20, 70]], sketch: [{ kind: 'box', center: [0, 0, 40], size: [40, 40, 40] }, { kind: 'cylinder', from: [0, 0, 60], to: [0, 0, 70], r: 2.5 }] },
      ],
      interfaces: [{ name: 'motor_seat', kind: 'face', a: 'base', b: 'motor', at: [0, 0, 20], axis: [0, 0, 1] }],
    },
  ],
  apply(doc, a) {
    const next = cloneDoc(doc)
    if (!a.modules.length) {
      if (a.interfaces?.length) throw new Error('interfaces need modules; give the modules they join')
      delete next.plan
      return { doc: next, summary: 'removed the plan' }
    }
    const old = new Map((doc.plan?.modules ?? []).map((m) => [m.name, m]))
    next.plan = {
      modules: a.modules.map((m) => compact({ ...m, owner: old.get(m.name)?.owner, status: old.get(m.name)?.status })),
      ...(a.interfaces?.length ? { interfaces: a.interfaces.map(compact) } : {}),
    }
    validatePlan(next, next.plan)
    return { doc: next, summary: `plan: ${a.modules.map((m) => m.name).join(', ')}${a.interfaces?.length ? `; ${a.interfaces.length} interfaces` : ''}` }
  },
})

define({
  name: 'update_module',
  group: 'plan',
  kind: 'mutate',
  description: 'Change fields of one module of the plan (envelope, brief, sketch, bodies, owner, status). For the agent that keeps the plan: when a builder needs more space or an interface has to move, change it here (interfaces with set_plan) and tell the builders of the modules it touches with add_note. status planned opens a finished module for rework.',
  args: z.object({ name: ident, ...fields, envelope: fields.envelope.optional(), owner: z.string().max(80).nullable().optional(), status: z.enum(['planned', 'building', 'done']).optional() }),
  apply(doc, a) {
    moduleIn(doc, a.name)
    const next = cloneDoc(doc)
    const m = moduleIn(next, a.name)
    const { name: _name, owner, ...rest } = a
    Object.assign(m, compact(rest))
    if (owner === null) delete m.owner
    else if (owner !== undefined) m.owner = owner
    validatePlan(next, next.plan!)
    return { doc: next, summary: `module ${a.name}: ${Object.keys(compact({ ...rest, owner })).join(', ') || 'unchanged'}` }
  },
})

define({
  name: 'start_module',
  group: 'plan',
  kind: 'mutate',
  description:
    'Take a module of the plan and build it. Over MCP this opens a branch of its own in its own tab, where your later changes go, claims the module\'s names so no other agent changes them, and answers with its brief: the space, the interfaces with coordinates, the neighbours. Subagents that share one MCP connection must each pass their own agent name, here and on every later call. Model in world coordinates where the plan puts the module and name every feature, sketch and parameter <module>_.... Check with check_plan, then finish_module.',
  args: z.object({ module: ident, owner: z.string().max(80).optional().describe('Who builds it (filled in over MCP)') }),
  apply(doc, a) {
    const old = moduleIn(doc, a.module)
    const next = cloneDoc(doc)
    const m = moduleIn(next, a.module)
    m.status = 'building'
    if (a.owner) m.owner = a.owner
    return { doc: next, summary: `${m.owner ?? 'someone'} ${old.status === 'done' ? 'reworks' : 'builds'} module ${a.module}` }
  },
})

/** The design with a module's changes on it and the module marked done. */
function merged(doc: Doc, module: string, steps: Op[]): Doc {
  moduleIn(doc, module)
  let next = doc
  for (const [i, s] of steps.entries()) {
    try {
      next = applyOp(next, s).doc
    } catch (e) {
      throw new Error(`the module's change ${i + 1} (${s.cmd}) does not apply to the current design: ${(e as Error).message}. Nothing was merged`)
    }
  }
  return next
}

define({
  name: 'finish_module',
  group: 'plan',
  kind: 'mutate',
  description:
    'Put your finished module into the design. It is checked on the current design first: it builds, stays in its space, its side of every interface fits, it overlaps no other module, and it changes nothing that belongs to others. When a check fails nothing is merged and the answer says what to fix; you stay on your branch. Afterwards your branch is closed, your claim released, and later calls work on the design again. force merges in spite of the checks: only when the agent that keeps the plan or the user agreed.',
  args: z.object({
    module: ident,
    force: z.boolean().optional(),
    steps: z.array(z.object({ cmd: z.string(), args: z.unknown() })).optional().describe('(filled in automatically)'),
  }),
  internal: ['steps'],
  async prepare(ctx, a) {
    if (a.force) return a
    const next = merged(ctx.doc, a.module, (a.steps ?? []) as Op[])
    const foreign = foreignChanges(ctx.doc, next, a.module)
    if (foreign.length) throw new Error(`${a.module} is not merged, it ${foreign.slice(0, 12).join('; ')}. Take those changes back on your branch, or ask the agent that keeps the plan to make them on the design (add_note)`)
    const report = await checkPlan(configKernel(ctx, next), next, [a.module])
    const bad = report.problems.filter((p) => p.severity === 'error')
    if (!report.modules[0]?.bodies.length) throw new Error(`${a.module} is not merged: it has no bodies; name them ${a.module}_...`)
    if (bad.length) throw new Error(`${a.module} is not merged, it does not fit the plan yet:\n- ${bad.map((p) => p.message).join('\n- ')}\nFix it on your branch and call finish_module again`)
    return a
  },
  apply(doc, a) {
    const next = cloneDoc(merged(doc, a.module, (a.steps ?? []) as Op[]))
    const m = moduleIn(next, a.module)
    m.status = 'done'
    return { doc: next, summary: `module ${a.module} finished${m.owner ? ` by ${m.owner}` : ''}${a.force ? ' (forced)' : ''}` }
  },
})

define({
  name: 'get_plan',
  group: 'plan',
  kind: 'query',
  description: 'Read the plan: modules with their space, owner, status and bodies, and the interfaces. module: the full brief of one module for its builder, with what it has to provide at each interface.',
  args: z.object({ module: ident.optional() }),
  run(ctx, a) {
    const plan = need(ctx.doc)
    const params = resolveParameters(effectiveParameters(ctx.doc))
    const box = (name: string) => envelopeOf(moduleIn(ctx.doc, name), params).map((p) => p.map((v) => round(v)))
    if (a.module) {
      const m = moduleIn(ctx.doc, a.module)
      const mine = (plan.interfaces ?? []).filter((i) => i.a === m.name || i.b === m.name)
      return {
        module: m.name,
        title: m.title,
        brief: m.brief,
        status: m.status ?? 'planned',
        owner: m.owner,
        space: box(m.name),
        you_provide: mine.map((i) => ({ interface: i.name, with: i.a === m.name ? i.b : i.a, what: interfaceDuty(i, m.name, params), ...(i.note ? { note: i.note } : {}) })),
        neighbours: [...new Set(mine.map((i) => (i.a === m.name ? i.b : i.a)))].map((n) => ({ module: n, space: box(n) })),
        sketch: m.sketch,
        shared_parameters: ctx.doc.parameters.filter((p) => !moduleOf(plan, p.name)).map((p) => ({ name: p.name, value: round(num(p.name, params, p.name)) })),
        rules: `World coordinates, mm. Name every feature, sketch and parameter ${m.name}_.... Stay inside the space. Do not change other modules, shared parameters, motion, explode or callouts: those are set on the whole design after the modules are merged.`,
      }
    }
    return {
      modules: plan.modules.map((m) => ({
        name: m.name,
        title: m.title,
        status: m.status ?? 'planned',
        owner: m.owner,
        space: box(m.name),
        features: ctx.doc.features.filter((f) => moduleOf(plan, f.name) === m.name).length,
      })),
      interfaces: (plan.interfaces ?? []).map((i) => ({ name: i.name, kind: i.kind, a: i.a, b: i.b, at: i.at, axis: i.axis, d: i.d, note: i.note })),
    }
  },
})

define({
  name: 'check_plan',
  group: 'plan',
  kind: 'query',
  description:
    'Check the built modules against the plan: each stays inside its space, both sides of every interface are where the plan puts them with fitting diameters, and parts of different modules do not overlap. modules: only these and what they touch (a builder checks its own; sides that are not built yet are pending). Run it on the whole design after merging. It checks positions and diameters, not strength or motion: then run check_assembly, sweep_motion and simulate.',
  args: z.object({ modules: z.array(ident).min(1).optional() }),
  run: (ctx, a) => checkPlan(ctx.kernel, ctx.doc, a.modules),
})
