// Charts (display only): quantities sampled over the driven parameter, so a
// mechanism's behaviour can be read as numbers and a picture: a piston's
// stroke, a cam's lift, a geneva wheel's dwell, a foot's height over a gait
// cycle. Each series is a joint value of a moving body, a coordinate of a
// traced point, or an expression of the parameters.

import type { Chart, ChartSeries, Parameter, Presentation } from './doc'
import { evaluate, num, resolveParameters } from './expr'
import { amountOf, type MotionPlan } from './motion'
import { traceRange, tracePath } from './traces'

export const CHART_SAMPLES = 121
const COLORS = ['#e8590c', '#1971c2', '#2f9e44', '#9c36b5', '#f08c00', '#0c8599']

export interface ChartData {
  name: string
  title: string
  param: string
  /** Driven parameter values (x). */
  x: number[]
  series: { label: string; unit: string; color: string; y: number[]; min: number; max: number; span: number }[]
  /** Where the current value of the parameter sits. */
  now: number
}

/** A series' label when none is given. */
function labelOf(s: ChartSeries): string {
  if (s.label) return s.label
  if ('body' in s) return `${s.body} ${s.of}`
  if ('trace' in s) return `${s.trace} ${s.axis}`
  return s.expr
}

/**
 * Samples a chart. Joint values are the body's own motion (not what it rides
 * on) added to where it was built; trace coordinates follow the whole chain.
 * Expressions see every parameter, with the driven one running and derived
 * parameters recomputed from it.
 */
export function sampleChart(c: Chart, p: Presentation | undefined, plan: MotionPlan, params: Map<string, number>, defs: Parameter[], builtValue: (body: string, of: 'angle' | 'offset') => number | undefined): ChartData {
  if (!plan.param) throw new Error('nothing drives the motion; charts need a driven parameter (set_motion drive, a gear train, or a mate angle that is a parameter)')
  const param = plan.param
  const [a, b] = c.range ? [num(c.range[0], params, `chart ${c.name}.range[0]`), num(c.range[1], params, `chart ${c.name}.range[1]`)] : traceRange({}, plan, params)
  const x = Array.from({ length: CHART_SAMPLES }, (_, i) => a + ((b - a) * i) / (CHART_SAMPLES - 1))
  const series = c.series.map((s, i) => {
    let y: number[]
    let unit = ''
    if ('body' in s) {
      const mv = plan.moves.find((m) => m.body === s.body)
      if (!mv) throw new Error(`chart ${c.name}: ${s.body} does not move in Play; chart a body the driven parameter moves (get_motion lists them)`)
      const want = s.of === 'angle' ? 'rotate' : 'slide'
      if (mv.kind !== want) throw new Error(`chart ${c.name}: ${s.body} ${mv.kind === 'rotate' ? 'turns' : 'slides'}, so chart its ${mv.kind === 'rotate' ? 'angle' : 'offset'}`)
      const base = builtValue(s.body, s.of) ?? 0
      y = x.map((v) => base + amountOf(mv, v - plan.base))
      unit = s.of === 'angle' ? '°' : 'mm'
    } else if ('trace' in s) {
      const t = p?.traces?.find((q) => q.name === s.trace)
      if (!t) throw new Error(`chart ${c.name}: no trace "${s.trace}"; traces are ${(p?.traces ?? []).map((q) => q.name).join(', ') || '(none; add them with set_traces)'}`)
      const at = [0, 1, 2].map((k) => num(t.at[k], params, `trace ${t.name}.at[${k}]`)) as [number, number, number]
      const { points, moving } = tracePath(plan, t.body, at, [a, b], CHART_SAMPLES)
      if (!moving) throw new Error(`chart ${c.name}: the trace ${t.name} is on ${t.body}, which does not move in Play`)
      const k = { x: 0, y: 1, z: 2 }[s.axis]
      y = points.map((q) => q[k])
      unit = 'mm'
    } else {
      // Derived parameters follow the driven one, like Play.
      y = x.map((v) => {
        const outer = (n: string) => (n === param ? v : params.get(n))
        const others = defs.filter((d) => d.name !== param)
        const derived = resolveParameters(others, outer)
        return evaluate(s.expr, (n) => (n === param ? v : derived.get(n) ?? params.get(n)))
      })
      unit = s.unit ?? ''
    }
    const finite = y.filter(Number.isFinite)
    const min = finite.length ? Math.min(...finite) : 0
    const max = finite.length ? Math.max(...finite) : 0
    const r = (v: number) => Math.round(v * 1000) / 1000
    return { label: labelOf(s), unit, color: s.color ?? COLORS[i % COLORS.length], y: y.map(r), min: r(min), max: r(max), span: r(max - min) }
  })
  return { name: c.name, title: c.title ?? c.name, param, x: x.map((v) => Math.round(v * 1e4) / 1e4), series, now: params.get(param) ?? plan.base }
}

/** Every chart of the presentation; a chart that cannot be sampled carries its error instead. */
export function sampleCharts(p: Presentation | undefined, plan: MotionPlan | undefined, params: Map<string, number>, defs: Parameter[], builtValue: (body: string, of: 'angle' | 'offset') => number | undefined = (b, of) => plan?.mates.find((m) => m.body === b)?.[of]): (ChartData | { name: string; error: string })[] {
  if (!p?.charts?.length) return []
  return p.charts.map((c) => {
    if (!plan) return { name: c.name, error: 'the motion does not plan; get_motion says why' }
    try {
      return sampleChart(c, p, plan, params, defs, builtValue)
    } catch (e) {
      return { name: c.name, error: (e as Error).message }
    }
  })
}

/** The series value at parameter value v (linear between samples). */
export function chartValueAt(d: ChartData, series: number, v: number): number {
  const x = d.x
  const y = d.series[series].y
  if (v <= x[0]) return y[0]
  if (v >= x[x.length - 1]) return y[y.length - 1]
  const t = ((v - x[0]) / (x[x.length - 1] - x[0])) * (x.length - 1)
  const i = Math.floor(t)
  return y[i] + (y[i + 1] - y[i]) * (t - i)
}
