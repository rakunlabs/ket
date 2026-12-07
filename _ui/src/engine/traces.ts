// Motion traces (display only): the path a point fixed on a moving body
// follows over the driven parameter, sampled from the motion plan. Kept out
// of presentation.ts so the offline viewer page does not bundle the motion
// planner.

import type { Presentation, Trace } from './doc'
import { num } from './expr'
import type { MotionPlan } from './motion'
import { drivenPose, rotate } from './physics'

/** Samples along a trace's range. */
export const TRACE_SAMPLES = 180

/** The range a trace samples: its own, else the drive's range, the joint range, or one turn. */
export function traceRange(t: Pick<Trace, 'range'>, plan: Pick<MotionPlan, 'base' | 'range' | 'joint_range'>, params: Map<string, number>): [number, number] {
  if (t.range) return [num(t.range[0], params, 'trace range[0]'), num(t.range[1], params, 'trace range[1]')]
  return plan.range ?? plan.joint_range ?? [plan.base, plan.base + 360]
}

/**
 * The path of a point fixed on a moving body over the driven parameter:
 * world positions at evenly spaced values. A body that does not move gives
 * one point (and moving is false).
 */
export function tracePath(plan: MotionPlan, body: string, at: [number, number, number], range: [number, number], samples = TRACE_SAMPLES): { points: [number, number, number][]; moving: boolean } {
  const mv = plan.moves.find((m) => m.body === body)
  if (!mv) return { points: [at], moving: false }
  const out: [number, number, number][] = []
  for (let i = 0; i < samples; i++) {
    const v = range[0] + ((range[1] - range[0]) * i) / (samples - 1)
    const p = drivenPose(mv, v - plan.base)
    const r = rotate(p.q, at)
    out.push([r[0] + p.t[0], r[1] + p.t[1], r[2] + p.t[2]])
  }
  return { points: out, moving: true }
}

/** Extents of a path: the box, and its size (a foot's stride and lift). */
export function pathExtent(points: [number, number, number][]): { min: [number, number, number]; max: [number, number, number]; size: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const p of points) for (let i = 0; i < 3; i++) {
    min[i] = Math.min(min[i], p[i])
    max[i] = Math.max(max[i], p[i])
  }
  const r = (v: number) => Math.round(v * 100) / 100
  return { min: min.map(r) as [number, number, number], max: max.map(r) as [number, number, number], size: [0, 1, 2].map((i) => r(max[i] - min[i])) as [number, number, number] }
}

export interface ResolvedTrace {
  name: string
  body: string
  color: string
  points: [number, number, number][]
}

/** Every trace of the presentation as world paths (bad ones are left out; presentationProblems names them). */
export function resolveTraces(p: Presentation | undefined, plan: MotionPlan | undefined, params: Map<string, number>): ResolvedTrace[] {
  if (!plan || !p?.traces?.length) return []
  const out: ResolvedTrace[] = []
  for (const t of p.traces) {
    try {
      const at = [0, 1, 2].map((i) => num(t.at[i], params, `trace ${t.name}.at[${i}]`)) as [number, number, number]
      const { points, moving } = tracePath(plan, t.body, at, traceRange(t, plan, params))
      if (moving) out.push({ name: t.name, body: t.body, color: t.color ?? TRACE_COLOR, points })
    } catch {
      // reported by presentationProblems
    }
  }
  return out
}

/** The accent: the one colour that marks what is changing. */
export const TRACE_COLOR = '#e8590c'

