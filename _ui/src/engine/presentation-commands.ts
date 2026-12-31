// Presentation commands (display only): callouts with leader lines and live
// numbers, a guided tour the viewport plays by itself, and a review sheet
// that renders the tour's steps (or the motion) as one image to check.

import { z } from 'zod'

import { type Callout, type Chart, type TourStep, type Trace, cloneDoc, effectiveParameters } from './doc'
import { explodeOffset } from './explode'
import { namesIn, num } from './expr'
import { chartImage } from './chart-draw'
import { type ChartData, sampleCharts } from './charts'
import type { MotionPlan } from './motion'
import { drivenPose, rotate } from './physics'
import { playValue, presentationProblems, readTime, resolveCallouts, sectionFlipFor, TOUR_HOLD, TOUR_VIEWS, tourDrive, tourFrame, tourSlots } from './presentation'
import { pathExtent, resolveTraces } from './traces'
import { type Ctx, type RenderOptions, define } from './registry'
import { expr, featureRef, ident, vec3 } from './schema'
import { gzipBase64, packMeshes } from './mesh-pack'
import { type ViewerRig, viewerHtml } from './viewer-html'
import { tryWeights } from './try-world'

function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
}

/** Keeps the presentation only while it has something in it. */
function store(doc: import('./doc').Doc, p: import('./doc').Presentation) {
  if (p.callouts?.length || p.tour?.length || p.traces?.length || p.charts?.length) doc.presentation = p
  else delete doc.presentation
}

const callout = z.object({
  name: ident,
  body: featureRef.describe('The body the leader points at'),
  at: vec3.optional().describe('Leader start, world mm (expressions allowed); default the top centre of the body. It moves with the body (explode, Play)'),
  text: z
    .string()
    .min(1)
    .max(80)
    .describe('Label; {expr} shows a live value, e.g. "stroke {stroke} mm" or "{crank_angle % 360}°". While playing, the driven parameter updates'),
  decimals: z.number().int().min(0).max(4).optional().describe('Decimals for {expr} values (default 1)'),
})

define({
  name: 'set_callouts',
  group: 'cad',
  kind: 'mutate',
  description:
    'Label bodies in the viewport with leader lines (display only, like set_explode): a short name or a live number ({expr} over parameters; the driven one updates while playing). Use them to explain a mechanism: "crank", "stroke {stroke} mm", "ratio {t2/t1}:1". Keep labels short (1-4 words). Replaces all callouts; callouts: [] removes them. They show in the viewport (callouts toggle), in render with callouts: true, and in tour steps. Check with get_presentation.',
  args: z.object({ callouts: z.array(callout).max(32) }),
  examples: [{ callouts: [{ name: 'crank', body: 'crank', text: 'crank {crank_angle}°' }, { name: 'piston', body: 'piston', text: 'piston' }] }],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const known = new Set([...next.features.map((f) => f.name), 'board', ...(next.pcb?.components ?? []).map((c) => `part_${c.ref}`)])
    const seen = new Set<string>()
    for (const c of a.callouts) {
      if (seen.has(c.name)) throw new Error(`two callouts are named "${c.name}"; give each a unique name`)
      seen.add(c.name)
      if (!known.has(c.body)) throw new Error(`callout ${c.name}: no body "${c.body}"; bodies are ${[...known].slice(0, 40).join(', ')}`)
    }
    const p = { ...(next.presentation ?? {}) }
    if (a.callouts.length) p.callouts = a.callouts.map((c) => compact({ ...c }) as Callout)
    else delete p.callouts
    // Tour steps that named a callout that is gone no longer show it.
    if (p.tour) p.tour = p.tour.map((s) => (s.callouts ? { ...s, callouts: s.callouts.filter((n) => seen.has(n)) } : s))
    store(next, p)
    return { doc: next, summary: a.callouts.length ? `callouts: ${a.callouts.map((c) => `${c.name} → ${c.body} "${c.text}"`).join('; ')}` : 'removed the callouts' }
  },
})

const trace = z.object({
  name: ident,
  body: featureRef.describe('The moving body the point is fixed on (a foot, a coupler link, a pen holder)'),
  at: vec3.describe('The point, world mm where the body is now (as built at the current parameter values); expressions allowed'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'color must be #rrggbb').optional().describe('Default the accent orange'),
  range: z.tuple([expr, expr]).optional().describe('Driven parameter range to sample (default the motion range, else one turn of 360)'),
})

define({
  name: 'set_traces',
  group: 'cad',
  kind: 'mutate',
  description:
    'Draw the path a point on a moving body follows over the motion (display only): the foot of a walking linkage, a coupler point, a cam follower tip, a gripper finger. The path is sampled from the motion plan over the driven parameter, drawn as a line in the viewport (traces toggle), in render with traces: true, in review_sheet and tour steps, and get_presentation reports each path\'s extent (stride and lift of a foot). Replaces all traces; traces: [] removes them. The body must move in Play (get_motion).',
  args: z.object({ traces: z.array(trace).max(16) }),
  examples: [{ traces: [{ name: 'foot', body: 'leg', at: [120, 0, -80] }] }],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const known = new Set([...next.features.map((f) => f.name), 'board', ...(next.pcb?.components ?? []).map((c) => `part_${c.ref}`)])
    const seen = new Set<string>()
    for (const t of a.traces) {
      if (seen.has(t.name)) throw new Error(`two traces are named "${t.name}"; give each a unique name`)
      seen.add(t.name)
      if (!known.has(t.body)) throw new Error(`trace ${t.name}: no body "${t.body}"; bodies are ${[...known].slice(0, 40).join(', ')}`)
    }
    const p = { ...(next.presentation ?? {}) }
    if (a.traces.length) p.traces = a.traces.map((t) => compact({ ...t }) as Trace)
    else delete p.traces
    if (p.tour) p.tour = p.tour.map((s) => (s.traces ? { ...s, traces: s.traces.filter((n) => seen.has(n)) } : s))
    store(next, p)
    return { doc: next, summary: a.traces.length ? `traces: ${a.traces.map((t) => `${t.name} on ${t.body}`).join('; ')}` : 'removed the traces' }
  },
})

const chartSeries = z.union([
  z.object({ body: featureRef.describe('A moving body'), of: z.enum(['angle', 'offset']).describe('Its own joint value: angle (degrees) for a turning body, offset (mm) for a sliding one'), label: z.string().max(30).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }),
  z.object({ trace: z.string().describe('A trace (set_traces)'), axis: z.enum(['x', 'y', 'z']).describe('Coordinate of the traced point, world mm'), label: z.string().max(30).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }),
  z.object({ expr: z.string().describe('An expression of the parameters; the driven one runs over the range and parameters derived from it follow'), unit: z.string().max(8).optional(), label: z.string().max(30).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }),
])

define({
  name: 'set_charts',
  group: 'cad',
  kind: 'mutate',
  description:
    'Plots of quantities over the driven parameter (display only), to read a mechanism as numbers: a piston\'s offset over the crank angle (stroke), a cam follower\'s lift, a geneva wheel\'s angle (dwell), a foot\'s height over a gait cycle (trace z), a ratio or a force as an expression. Each series is { body, of: angle|offset }, { trace, axis } or { expr }. The chart query returns the picture and min/max/span per series; the viewport shows them in a panel (charts toggle) with a cursor that follows Play, render charts: true and tour steps (charts: [...]) draw them too. Replaces all charts; charts: [] removes them.',
  args: z.object({
    charts: z
      .array(z.object({ name: ident, title: z.string().max(60).optional(), series: z.array(chartSeries).min(1).max(6), range: z.tuple([expr, expr]).optional().describe('Driven parameter range (default the motion range, else one turn)') }))
      .max(8),
  }),
  examples: [{ charts: [{ name: 'stroke', title: 'Piston stroke', series: [{ body: 'piston', of: 'offset' }] }, { name: 'foot', series: [{ trace: 'foot', axis: 'z', label: 'foot height' }] }] }],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const known = new Set(next.features.map((f) => f.name))
    const traces = new Set((next.presentation?.traces ?? []).map((t) => t.name))
    const seen = new Set<string>()
    for (const c of a.charts) {
      if (seen.has(c.name)) throw new Error(`two charts are named "${c.name}"; give each a unique name`)
      seen.add(c.name)
      for (const s of c.series) {
        if ('body' in s && !known.has(s.body)) throw new Error(`chart ${c.name}: no body "${s.body}"`)
        if ('trace' in s && !traces.has(s.trace)) throw new Error(`chart ${c.name}: no trace "${s.trace}"; traces are ${[...traces].join(', ') || '(none; add them with set_traces first)'}`)
        if ('expr' in s) {
          try {
            namesIn(s.expr)
          } catch (e) {
            throw new Error(`chart ${c.name}: ${s.expr}: ${(e as Error).message}`)
          }
        }
      }
    }
    const p = { ...(next.presentation ?? {}) }
    if (a.charts.length) p.charts = a.charts.map((c) => compact({ ...c }) as Chart)
    else delete p.charts
    if (p.tour) p.tour = p.tour.map((s) => (s.charts ? { ...s, charts: s.charts.filter((n) => seen.has(n)) } : s))
    store(next, p)
    return { doc: next, summary: a.charts.length ? `charts: ${a.charts.map((c) => `${c.name} (${c.series.length} series)`).join('; ')}` : 'removed the charts' }
  },
})

define({
  name: 'chart',
  group: 'query',
  kind: 'query',
  description:
    'Sample charts (set_charts) over the driven parameter and return the picture and the numbers: per series min, max and span (the stroke of a slider, the lift of a cam, a foot\'s step height), and where the parameter is now. Use it to check a mechanism does what it should, before a tour or a video. names picks charts (default all).',
  args: z.object({ names: z.array(z.string()).optional(), samples: z.boolean().optional().describe('Also return every sample (x and y arrays)') }),
  async run(ctx, a) {
    const build = await ctx.kernel.build()
    const params = new Map(Object.entries(build.parameters))
    const p = ctx.doc.presentation
    if (!p?.charts?.length) throw new Error('no charts yet; add them with set_charts')
    const unknown = (a.names ?? []).filter((n) => !p.charts!.some((c) => c.name === n))
    if (unknown.length) throw new Error(`no chart ${unknown.join(', ')}; charts are ${p.charts.map((c) => c.name).join(', ')}`)
    const plan = await ctx.kernel.motion()
    const all = sampleCharts({ ...p, charts: p.charts.filter((c) => !a.names || a.names.includes(c.name)) }, plan, params, effectiveParameters(ctx.doc))
    const images: { mime: string; data: string }[] = []
    const out = []
    for (const d of all) {
      if ('error' in d) {
        out.push(d)
        continue
      }
      const img = await chartImage(d, 720, 300, d.now)
      if (img) images.push({ mime: 'image/png', data: img })
      out.push({
        name: d.name,
        param: d.param,
        range: [d.x[0], d.x[d.x.length - 1]],
        now: d.now,
        series: d.series.map((s) => ({ label: s.label, unit: s.unit, min: s.min, max: s.max, span: s.span, ...(a.samples ? { y: s.y } : {}) })),
        ...(a.samples ? { x: d.x } : {}),
      })
    }
    return { charts: out, images }
  },
})

const tourStep = z.object({
  caption: z.string().max(120).optional().describe('What this shot explains, shown at the bottom; one short sentence. It holds at least 1 s + 0.25 s per word beyond three'),
  view: z.enum(TOUR_VIEWS as [string, ...string[]]).optional().describe('Camera direction (default iso)'),
  focus: z.array(featureRef).optional().describe('Frame the camera on these bodies (default the whole model)'),
  isolate: z.array(featureRef).optional().describe('Draw these solid, the rest as ghosts: the part doing the work'),
  section: z.object({ axis: z.enum(['X', 'Y', 'Z']), at: expr, flip: z.boolean().optional() }).optional().describe('Cut the view at a plane to look inside; cut faces are filled'),
  explode: z.number().min(0).max(1).optional().describe('Exploded view fraction (needs set_explode)'),
  shading: z.enum(['normal', 'realistic', 'xray']).optional().describe('Default realistic'),
  callouts: z.array(z.string()).optional().describe('Callouts shown in this step (default all; [] none)'),
  traces: z.array(z.string()).optional().describe('Traces shown in this step (default all; [] none)'),
  charts: z.array(z.string()).optional().describe('Charts shown in this step, bottom right, with a cursor at the current value (default none)'),
  play: z.boolean().optional().describe('Run the motion during the step (the driven parameter advances)'),
  drive: z.tuple([expr, expr]).optional().describe('Instead of play: run the driven parameter from..to while the step holds, e.g. [2, 3] for the third fold of an origami, [0, 90] for a door opening. Give each step the end of the one before as its start, so the motion goes on from step to step'),
  hold: z.number().min(0.5).max(30).optional().describe(`Seconds after the camera arrives (default ${TOUR_HOLD})`),
  orbit: z.number().min(-360).max(360).optional().describe('Turn the camera this many degrees about the vertical while the step holds'),
})

define({
  name: 'set_tour',
  group: 'cad',
  kind: 'mutate',
  description:
    'A guided tour of the design (display only): steps of camera view, focus, isolate, section, explode, shading, callouts and motion, each with a short caption. The user starts it with the Tour button or T and takes control on any click, drag or key. Build it like a teardown: start wide on the whole machine, then open the part doing the work (isolate or section it, play the motion), one idea per step. Check it with review_sheet (one tile per step) before calling it done. Replaces the tour; steps: [] removes it.',
  args: z.object({
    steps: z.array(tourStep).max(24),
  }),
  examples: [
    {
      steps: [
        { caption: 'A two-stage gearbox', view: 'iso', hold: 3, orbit: 30 },
        { caption: 'The motor pinion drives the first stage', isolate: ['pinion', 'gear1'], focus: ['pinion', 'gear1'], play: true, hold: 4 },
        { caption: 'Inside the housing', section: { axis: 'Y', at: 0 }, view: 'front', hold: 3 },
      ],
    },
  ],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const known = new Set([...next.features.map((f) => f.name), 'board', ...(next.pcb?.components ?? []).map((c) => `part_${c.ref}`)])
    const callouts = new Set((next.presentation?.callouts ?? []).map((c) => c.name))
    a.steps.forEach((s, i) => {
      if (s.drive && s.play) throw new Error(`step ${i + 1}: give play (run the motion freely) or drive (run it over a range), not both`)
      for (const n of [...(s.focus ?? []), ...(s.isolate ?? [])]) if (!known.has(n)) throw new Error(`step ${i + 1}: no body "${n}"; bodies are ${[...known].slice(0, 40).join(', ')}`)
      for (const n of s.callouts ?? []) if (!callouts.has(n)) throw new Error(`step ${i + 1}: no callout "${n}"; callouts are ${[...callouts].join(', ') || '(none; add them with set_callouts first)'}`)
      for (const n of s.charts ?? []) if (!(next.presentation?.charts ?? []).some((c) => c.name === n)) throw new Error(`step ${i + 1}: no chart "${n}"; charts are ${(next.presentation?.charts ?? []).map((c) => c.name).join(', ') || '(none; add them with set_charts first)'}`)
      for (const n of s.traces ?? []) if (!(next.presentation?.traces ?? []).some((t) => t.name === n)) throw new Error(`step ${i + 1}: no trace "${n}"; traces are ${(next.presentation?.traces ?? []).map((t) => t.name).join(', ') || '(none; add them with set_traces first)'}`)
      if (s.explode && !next.explode?.steps.length) throw new Error(`step ${i + 1}: explode needs an exploded view; define one with set_explode first`)
    })
    const p = { ...(next.presentation ?? {}) }
    delete p.auto_play
    if (a.steps.length) p.tour = a.steps.map((s) => compact({ ...s }) as TourStep)
    else delete p.tour
    store(next, p)
    const { duration } = tourSlots(a.steps as TourStep[])
    const short = a.steps.flatMap((s, i) => (readTime(s.caption) > (s.hold ?? TOUR_HOLD) ? [i + 1] : []))
    return {
      doc: next,
      summary: a.steps.length
        ? `tour: ${a.steps.length} steps, ${duration.toFixed(1)} s a loop${short.length ? `; step ${short.join(', ')} hold${short.length > 1 ? '' : 's'} too short to read the caption` : ''}`
        : 'removed the tour',
    }
  },
})

define({
  name: 'get_presentation',
  group: 'query',
  kind: 'query',
  description: 'The callouts (with their live text now) and the tour (steps, start time of each, loop length) and what is wrong with them: unknown bodies, expressions that do not evaluate, captions held too short to read.',
  args: z.object({}),
  async run(ctx) {
    const build = await ctx.kernel.build()
    const params = new Map(Object.entries(build.parameters))
    const p = ctx.doc.presentation
    const steps = p?.tour ?? []
    const { slots, duration } = tourSlots(steps)
    const problems = presentationProblems(ctx.doc, build.bodies, params)
    if (steps.some((s) => s.drive) && !(await ctx.kernel.motion()).param) problems.push('a tour step has drive, but nothing is driven: set_motion drive names the parameter')
    let traces: unknown[] | undefined
    if (p?.traces?.length) {
      let plan: MotionPlan | undefined
      try {
        plan = await ctx.kernel.motion()
      } catch (e) {
        problems.push(`traces: the motion does not plan (${(e as Error).message})`)
      }
      const paths = resolveTraces(p, plan, params)
      traces = p.traces.map((t) => {
        const path = paths.find((x) => x.name === t.name)
        if (!path && plan) problems.push(`trace ${t.name}: ${t.body} does not move in Play; trace a body that the driven parameter moves (get_motion lists them)`)
        return { name: t.name, body: t.body, ...(path ? { extent: pathExtent(path.points), samples: path.points.length } : { moving: false }) }
      })
    }
    let charts: unknown[] | undefined
    if (p?.charts?.length) {
      let plan: MotionPlan | undefined
      try {
        plan = await ctx.kernel.motion()
      } catch {
        plan = undefined
      }
      charts = sampleCharts(p, plan, params, effectiveParameters(ctx.doc)).map((d) => {
        if ('error' in d) {
          problems.push(`chart ${d.name}: ${d.error}`)
          return d
        }
        return { name: d.name, series: d.series.map((x) => ({ label: x.label, unit: x.unit, min: x.min, max: x.max, span: x.span })) }
      })
    }
    return {
      callouts: resolveCallouts(p, params).map(({ template: _t, ...c }) => c),
      ...(traces ? { traces } : {}),
      ...(charts ? { charts } : {}),
      tour: steps.map((s, i) => ({ step: i + 1, start: Math.round(slots[i].start * 10) / 10, ...s })),
      loop_seconds: Math.round(duration * 10) / 10,
      auto_play: false,
      problems,
      hint: !p ? 'No presentation yet: set_callouts labels bodies, set_traces draws moving points\' paths, set_tour makes a guided tour, review_sheet renders it to check.' : undefined,
    }
  },
})

/** Exploded offsets of every built body at fraction t (render options). */
export function explodeOffsets(doc: import('./doc').Doc, params: Map<string, number>, bodies: string[], t: number) {
  const out: Record<string, [number, number, number]> = {}
  for (const name of bodies) {
    const e = explodeOffset(doc, params, name)
    if (e) out[name] = [e[0] * t, e[1] * t, e[2] * t]
  }
  return out
}

type Poses = NonNullable<RenderOptions['poses']>

/** Poses of the driven bodies at parameter value v (kinematic motion only; loose physics bodies stay put). */
function posesAt(plan: MotionPlan, v: number): Poses {
  const out: Poses = {}
  for (const m of plan.moves) out[m.body] = drivenPose(m, v - plan.base)
  return out
}

/** Board parts ride with the board when it moves. */
function withParts(poses: Poses, bodies: string[]): Poses {
  const b = poses.board
  if (!b) return poses
  const out = { ...poses }
  for (const n of bodies) if (n.startsWith('part_') && !out[n]) out[n] = b
  return out
}

/** Traces as render options: the paths (moved with their body's explode offset) and the point where its body is posed now. */
function traceOptions(ctx: Ctx, plan: MotionPlan | undefined, params: Map<string, number>, show: string[] | undefined, poses: Poses | undefined, offsets: RenderOptions['offsets']): RenderOptions['traces'] {
  const p = ctx.doc.presentation
  const out = resolveTraces(p, plan, params)
    .filter((t) => !show || show.includes(t.name))
    .map((t) => {
      const src = p!.traces!.find((x) => x.name === t.name)!
      const at0 = [0, 1, 2].map((i) => num(src.at[i], params, 'at')) as [number, number, number]
      const pose = poses?.[t.body]
      let at = at0
      if (pose) {
        const r = rotate(pose.q, at0)
        at = [r[0] + pose.t[0], r[1] + pose.t[1], r[2] + pose.t[2]]
      }
      const off = offsets?.[t.body]
      const move = (q: [number, number, number]): [number, number, number] => (off ? [q[0] + off[0], q[1] + off[1], q[2] + off[2]] : q)
      return { name: t.name, color: t.color, points: t.points.map(move), at: move(at) }
    })
  return out.length ? out : undefined
}

/**
 * What the tour shows at time t, as render options: the step's state, the
 * camera direction, explode and the motion (when the step plays), and the
 * caption. The review sheet and the video use the same frames.
 */
async function tourOptions(ctx: Ctx, t: number, size: [number, number], plan: MotionPlan | undefined, charts: ChartData[] = []): Promise<RenderOptions> {
  const build = await ctx.kernel.build()
  const params = new Map(Object.entries(build.parameters))
  const steps = ctx.doc.presentation?.tour ?? []
  const f = tourFrame(steps, t)
  if (!f) throw new Error('no tour yet; make one with set_tour')
  const s = f.state
  // The motion runs from the moment the playing step's camera arrives.
  const playing = !!s.play && plan?.param && f.since > 0
  const value = playing ? playValue(plan!, f.since) : plan?.param ? tourDrive(steps, t, (e) => num(e, params, 'drive')) : undefined
  const live = value !== undefined ? new Map([...params, [plan!.param!, value]]) : params
  const show = s.callouts
  const callouts = resolveCallouts(ctx.doc.presentation, live).filter((c) => !show || show.includes(c.name))
  const offsets = f.explode > 0 && ctx.doc.explode?.steps.length ? explodeOffsets(ctx.doc, params, build.bodies, f.explode) : undefined
  const poses = value !== undefined ? withParts(posesAt(plan!, value), build.bodies) : undefined
  return {
    views: [s.view ?? 'iso'],
    direction: f.dir,
    size: Math.min(size[0], size[1]),
    edges: true,
    shading: s.shading ?? 'realistic',
    focus: s.focus?.length ? s.focus : undefined,
    isolate: s.isolate?.length ? s.isolate : undefined,
    section: s.section ? { axis: s.section.axis, at: num(s.section.at, params, 'section.at') } : undefined,
    sectionFlip: s.section ? sectionFlipFor(f.dir, s.section.axis, s.section.flip) : undefined,
    offsets,
    poses,
    callouts: callouts.length ? callouts : undefined,
    traces: traceOptions(ctx, plan, params, s.traces, poses, offsets),
    ...(s.charts?.length ? { charts: charts.filter((c) => s.charts!.includes(c.name)), chartCursor: value ?? params.get(plan?.param ?? '') ?? plan?.base } : {}),
    caption: f.caption,
    title: `${t.toFixed(1)} s · step ${f.step + 1}${value !== undefined ? ` · ${plan!.param} = ${value.toFixed(1)}` : ''}`,
  }
}

/** Every chart sampled once (frames reuse them); charts that fail are left out. */
function chartsOf(ctx: Ctx, plan: MotionPlan | undefined, params: Map<string, number>): ChartData[] {
  return sampleCharts(ctx.doc.presentation, plan, params, effectiveParameters(ctx.doc)).filter((d): d is ChartData => !('error' in d))
}

define({
  name: 'review_sheet',
  group: 'query',
  kind: 'query',
  description:
    'One image with a grid of labelled frames, to check a presentation or a mechanism at a glance instead of one render at a time. of: "tour" (default when a tour exists) draws one tile per step, taken after its camera arrives (or at every interval seconds with every); of: "motion" draws the driven parameter at evenly spaced values over its range (or values), with the moving bodies posed, so you can see parts collide, separate or pass through each other. Read every tile: the mechanism (parts touch where they should, nothing passes through), one focal point, captions readable, callouts not covering what they name. Then fix and look again.',
  args: z.object({
    of: z.enum(['tour', 'motion']).optional(),
    every: z.number().min(0.1).optional().describe('tour: a tile every this many seconds instead of one per step'),
    values: z.array(z.number()).min(1).max(24).optional().describe('motion: values of the driven parameter, one tile each'),
    count: z.number().int().min(2).max(24).optional().describe('motion: number of evenly spaced tiles over the range (default 8)'),
    view: z.enum(TOUR_VIEWS as [string, ...string[]]).optional().describe('motion: camera (default iso)'),
    focus: z.array(featureRef).optional().describe('motion: frame on these bodies'),
    isolate: z.array(featureRef).optional().describe('motion: draw these solid, the rest as ghosts'),
    shading: z.enum(['normal', 'realistic', 'xray']).optional().describe('motion: default realistic'),
    charts: z.array(z.string()).optional().describe('motion: charts (set_charts) to draw in each tile, with a cursor at its value'),
    cols: z.number().int().min(1).max(6).optional().describe('Tiles per row (default 4)'),
    tile: z.number().int().min(160).max(512).optional().describe('Pixels per tile (default 320)'),
  }),
  async run(ctx, a) {
    if (!ctx.renderSheet) throw new Error('review_sheet is only available in the browser with the 3D view open')
    const build = await ctx.kernel.build()
    const tile = a.tile ?? 320
    const of = a.of ?? (ctx.doc.presentation?.tour?.length ? 'tour' : 'motion')
    const tiles: RenderOptions[] = []
    const notes: string[] = []
    let plan: MotionPlan | undefined
    try {
      plan = await ctx.kernel.motion()
    } catch {
      plan = undefined
    }
    if (of === 'tour') {
      const steps = ctx.doc.presentation?.tour ?? []
      if (!steps.length) throw new Error('no tour yet; make one with set_tour, or pass of: "motion"')
      const { slots, duration } = tourSlots(steps)
      const times = a.every ? Array.from({ length: Math.min(24, Math.ceil(duration / a.every)) }, (_, i) => i * a.every!) : slots.map((s) => Math.min(s.end - 0.01, s.arrive + Math.min(1.5, (s.end - s.arrive) / 2)))
      if (a.every && duration / a.every > 24) notes.push(`only the first 24 tiles (of ${Math.ceil(duration / a.every)}); raise every to cover the whole tour`)
      const charts = chartsOf(ctx, plan, new Map(Object.entries(build.parameters)))
      for (const t of times) tiles.push({ ...(await tourOptions(ctx, t, [tile, tile], plan, charts)), size: tile })
    } else {
      if (!plan?.param || !plan.moves.length) throw new Error(`nothing moves yet${plan?.problems[0] ? ` (${plan.problems[0]})` : ''}: drive a gear train from a parameter, mate a mechanism with a revolute or slider joint, or add joints with set_motion`)
      const range = plan.range ?? plan.joint_range ?? [plan.base, plan.base + 360]
      const n = a.count ?? 8
      const values = a.values ?? Array.from({ length: n }, (_, i) => range[0] + ((range[1] - range[0]) * i) / (n - 1))
      const params = new Map(Object.entries(build.parameters))
      const charts = a.charts?.length ? chartsOf(ctx, plan, params).filter((c) => a.charts!.includes(c.name)) : []
      for (const v of values) {
        const poses = withParts(posesAt(plan, v), build.bodies)
        tiles.push({
          views: [a.view ?? 'iso'],
          size: tile,
          edges: true,
          shading: a.shading ?? 'realistic',
          focus: a.focus,
          isolate: a.isolate,
          poses,
          callouts: (() => {
            const c = resolveCallouts(ctx.doc.presentation, new Map([...params, [plan.param!, v]]))
            return c.length ? c : undefined
          })(),
          traces: traceOptions(ctx, plan, params, undefined, poses, undefined),
          ...(charts.length ? { charts, chartCursor: v } : {}),
          title: `${plan.param} = ${Math.round(v * 100) / 100}`,
        })
      }
      if (plan.physics.length) notes.push('loose (physics) bodies are drawn where they start; run simulate to see where they go')
    }
    const cols = Math.min(a.cols ?? 4, tiles.length)
    const image = await ctx.renderSheet(tiles, cols)
    return {
      text: `Review sheet of the ${of}: ${tiles.length} tiles (${tiles.map((t) => t.title).join('; ')}).${notes.length ? ` ${notes.join('. ')}.` : ''} Check each tile: parts touch where they should and never pass through each other, one focal point, captions readable, callouts beside (not over) what they name.`,
      images: [image],
    }
  },
})

define({
  name: 'record_video',
  group: 'query',
  kind: 'query',
  description:
    'Record the tour (default when there is one) or the motion as a WebM video (VP9) and download it in the user\'s browser. Each frame is drawn from the tour and the motion at its time and encoded frame by frame, so the video matches review_sheet exactly and does not drop frames. Check the frames with review_sheet first: you cannot watch the video.',
  args: z.object({
    of: z.enum(['tour', 'motion']).optional(),
    duration: z.number().min(1).max(120).optional().describe('Seconds (default one loop of the tour, or 8 s of motion)'),
    fps: z.number().int().min(10).max(60).optional().describe('Frames per second (default 30)'),
    width: z.number().int().min(320).max(1920).optional().describe('Default 1280'),
    height: z.number().int().min(240).max(1080).optional().describe('Default 720'),
    view: z.enum(TOUR_VIEWS as [string, ...string[]]).optional().describe('motion: camera (default iso)'),
    focus: z.array(featureRef).optional().describe('motion: frame on these bodies'),
    charts: z.array(z.string()).optional().describe('motion: charts (set_charts) to draw, with a cursor that follows the motion'),
    filename: z.string().optional(),
  }),
  async run(ctx, a) {
    if (!ctx.recordVideo || !ctx.download) throw new Error('record_video is only available in the browser with the 3D view open')
    const build = await ctx.kernel.build()
    const of = a.of ?? (ctx.doc.presentation?.tour?.length ? 'tour' : 'motion')
    let plan: MotionPlan | undefined
    try {
      plan = await ctx.kernel.motion()
    } catch {
      plan = undefined
    }
    const fps = a.fps ?? 30
    const w = a.width ?? 1280
    const h = a.height ?? 720
    let duration: number
    const frames: RenderOptions[] = []
    if (of === 'tour') {
      const steps = ctx.doc.presentation?.tour ?? []
      if (!steps.length) throw new Error('no tour yet; make one with set_tour, or pass of: "motion"')
      duration = a.duration ?? tourSlots(steps).duration
      // Prepared up front: the build and the motion plan are async, the recorder wants frames at its pace.
      const charts = chartsOf(ctx, plan, new Map(Object.entries(build.parameters)))
      for (let i = 0; i < Math.round(duration * fps); i++) frames.push(await tourOptions(ctx, i / fps, [w, h], plan, charts))
    } else {
      if (!plan?.param || !plan.moves.length) throw new Error('nothing moves yet: drive a gear train from a parameter, or mate a mechanism with a revolute or slider joint')
      duration = a.duration ?? 8
      const params = Object.entries(build.parameters)
      const charts = a.charts?.length ? chartsOf(ctx, plan, new Map(params)).filter((c) => a.charts!.includes(c.name)) : []
      for (let i = 0; i < Math.round(duration * fps); i++) {
        const v = playValue(plan, i / fps)
        const c = resolveCallouts(ctx.doc.presentation, new Map([...params, [plan.param, v]]))
        const poses = withParts(posesAt(plan, v), build.bodies)
        frames.push({ views: [a.view ?? 'iso'], size: Math.min(w, h), edges: true, shading: 'realistic', focus: a.focus, poses, callouts: c.length ? c : undefined, traces: traceOptions(ctx, plan, new Map(params), undefined, poses, undefined), ...(charts.length ? { charts, chartCursor: v } : {}), title: `${plan.param} = ${v.toFixed(1)}` })
      }
    }
    const blob = await ctx.recordVideo({ duration, fps, width: w, height: h, frame: (t) => frames[Math.min(frames.length - 1, Math.round(t * fps))] })
    const ext = 'webm'
    const file = a.filename ?? `${of}.${ext}`
    await ctx.download(file, blob)
    return { ok: true, file, bytes: blob.size, seconds: duration, fps, size: [w, h], frames: frames.length }
  },
})

/** The offline viewer page of the design (export_viewer, share_link). */
async function viewerPage(ctx: Ctx, a: { title?: string; motion_seconds?: number }) {
  if (!ctx.viewerScene) throw new Error('the viewer page is only made in the browser with the 3D view open')
  const build = await ctx.kernel.build()
  const params = new Map(Object.entries(build.parameters))
  const sc = await ctx.viewerScene({ rig: !!ctx.doc.rig })
  const p = ctx.doc.presentation
  const tour = (p?.tour ?? []).map((s) => ({ ...s, ...(s.section ? { section: { ...s.section, at: num(s.section.at, params, 'section.at') } } : {}) }))
  let plan: MotionPlan | undefined
  try {
    plan = await ctx.kernel.motion()
  } catch {
    plan = undefined
  }
  // The motion, sampled: the page plays it without Ket's kinematics.
  const motion = plan?.param && plan.moves.length ? sampleMotion(plan, build.bodies, a.motion_seconds ?? 6) : undefined
  const labelsAt = (v: number) => resolveCallouts(p, new Map([...params, [plan!.param!, v]])).map((c) => c.text)
  // Steps that drive the parameter over a range get frames of their own.
  const clips = motion && tour.map((s) => {
    if (!s.drive) return null
    const [from, to] = s.drive.map((e) => num(e, params, 'drive'))
    const n = Math.max(2, Math.round((s.hold ?? TOUR_HOLD) * 30) + 1)
    const values = Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1))
    return { values, poses: framePoses(plan!, build.bodies, values), labels: values.map(labelsAt) }
  })
  // The rig runs in the page with the same physics as Try it.
  let rig: ViewerRig | undefined
  if (plan?.rig) {
    const { joint_range: jr, links: _links, ...rest } = plan
    rig = {
      // JSON has no Infinity: an open end stays open far away.
      plan: { ...rest, ...(jr ? { joint_range: jr.map((v) => Math.max(-1e9, Math.min(1e9, v))) as [number, number] } : {}) },
      weights: tryWeights(ctx.doc),
      faces: Object.fromEntries(sc.bodies.filter((b) => b.faceGroups).map((b) => [b.name, [...b.faceGroups!]])),
    }
  }
  // Meshes quantized and gzipped: a page a tenth of the size, so it opens fast and can be shared.
  const packed = packMeshes(sc.bodies)
  const html = viewerHtml({
    title: a.title ?? ctx.doc.meta.description?.split(/[.\n]/)[0]?.slice(0, 80) ?? 'Ket design',
    bodies: packed.meta,
    meshes: await gzipBase64(packed.buffer),
    runtime: sc.runtime,
    callouts: resolveCallouts(p, params),
    tour,
    traces: resolveTraces(p, plan, params).map((t) => {
      const src = p!.traces!.find((x) => x.name === t.name)!
      return { ...t, at: [0, 1, 2].map((i) => num(src.at[i], params, 'at')) as [number, number, number] }
    }),
    motion:
      motion &&
      (await gzipBase64(
        new TextEncoder().encode(
          JSON.stringify({
            ...motion,
            // Callout values per frame, so live numbers play too.
            labels: motion.values.map(labelsAt),
            steps: clips,
          }),
        ),
      )),
    rig: rig && (await gzipBase64(new TextEncoder().encode(JSON.stringify(rig)))),
  })
  return { rig: !!rig, blob: new Blob([html], { type: 'text/html' }), sc, p, tour, motion, plan }
}

define({
  name: 'export_viewer',
  group: 'query',
  kind: 'query',
  description:
    'Download the design as one self-contained HTML page anyone can open offline: the bodies in a light studio with a floor shadow, orbit and zoom, the callouts, the motion traces, the exploded view as a slider, the motion (a Play button; tour steps with play run it), the control panel with the real physics when the design has one (set_controls, set_actuators, set_screws: a Try it button; adds about 5 MB), and the tour playing by itself until the viewer takes over. For sharing a design with people who do not have Ket. Display only: no editing, no CAD data (export STEP for that). The motion is sampled (motion_seconds of Play) and loops. Large meshes make large pages; it reports the size.',
  args: z.object({
    title: z.string().max(80).optional().describe('Page title (default the design description or "Ket design")'),
    motion_seconds: z.number().min(1).max(30).optional().describe('Seconds of Play to sample for the page (default 6; one loop of the motion range is best)'),
    filename: z.string().optional(),
  }),
  async run(ctx, a) {
    if (!ctx.download) throw new Error('export_viewer is only available in the browser with the 3D view open')
    const { blob, sc, p, tour, motion, plan, rig } = await viewerPage(ctx, a)
    const file = a.filename ?? 'design.html'
    await ctx.download(file, blob)
    return {
      ok: true,
      file,
      bytes: blob.size,
      bodies: sc.bodies.length,
      callouts: p?.callouts?.length ?? 0,
      traces: p?.traces?.length ?? 0,
      tour_steps: tour.length,
      control_panel: rig,
      motion: motion ? { param: plan!.param, frames: motion.values.length, moving_bodies: Object.keys(motion.poses).length } : 'none (nothing moves in Play)',
      note: blob.size > (rig ? 10e6 : 5e6) ? 'a big page: link previews (chat apps) may give up on pages this big; simplify imported meshes or hide detail bodies' : undefined,
    }
  },
})

/**
 * The motion as frames for the offline page: the driven parameter over
 * seconds of Play at 30 fps (loop, bounce and forever as the player does),
 * and each moving body's pose per frame (translation + quaternion, rounded).
 */
export function sampleMotion(plan: MotionPlan, bodies: string[], seconds: number): { fps: number; values: number[]; poses: Record<string, number[]> } {
  const fps = 30
  const n = Math.max(2, Math.round(seconds * fps))
  const values = Array.from({ length: n }, (_, i) => playValue(plan, i / fps))
  return { fps, values: values.map((v) => Math.round(v * 1000) / 1000), poses: framePoses(plan, bodies, values) }
}

/** Per moving body its pose at each value: translation + quaternion, rounded, flattened. */
function framePoses(plan: MotionPlan, bodies: string[], values: number[]): Record<string, number[]> {
  const poses: Record<string, number[]> = {}
  for (const v of values)
    for (const [body, p] of Object.entries(withParts(posesAt(plan, v), bodies))) (poses[body] ??= []).push(...p.t.map((x) => Math.round(x * 1000) / 1000), ...p.q.map((x) => Math.round(x * 1e6) / 1e6))
  return poses
}

define({
  name: 'share_link',
  group: 'query',
  kind: 'query',
  description:
    'A public link to the design: the same page as export_viewer, on this Ket server, open to anyone who has the link without an account (view, orbit, play the motion; no editing, no CAD files). ar_url shows it at real size in the camera of a phone (Android: Chrome over HTTPS; iPhone: Safari). publish makes the link, or updates the page behind the existing one; it shows the design as it is now and does not follow later changes. get reads it, stop ends it. It makes the design public: publish only when the user asked for a link.',
  args: z.object({ action: z.enum(['publish', 'get', 'stop']), title: z.string().max(80).optional(), motion_seconds: z.number().min(1).max(30).optional().describe('Seconds of Play on the page (default 6)') }),
  async run(ctx, a) {
    const link = ctx.services?.link
    if (!link) throw new Error('share_link needs an open project in Ket')
    if (a.action === 'stop') {
      await link.stop()
      return { ok: true, note: 'The link no longer works.' }
    }
    const l = a.action === 'get' ? await link.get() : await link.publish((await viewerPage(ctx, a)).blob, ctx.revision ?? 0)
    if (!l) return { link: null, note: 'The design has no public link.' }
    const behind = (ctx.revision ?? l.revision) - l.revision
    return { url: l.url, ar_url: `${l.url}/ar`, shows_revision: l.revision, updated_at: l.updated_at, ...(behind ? { note: 'The design changed since; publish again to update the page.' } : {}) }
  },
})
