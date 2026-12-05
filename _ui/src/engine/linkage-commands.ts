// solve_linkage: samples a closed-loop linkage (mates with solve / close)
// over its driven parameter and reports the solved joints, the path of a
// point (a foot, a coupler point), transmission angles, dead points and
// where the loop cannot close.

import { z } from 'zod'

import { applyPose } from './mates'
import { type LinkSweep, round, sweepLinkage, transmission } from './linkage'
import { define } from './registry'
import { vec3 } from './schema'
import { type V3, len3, sub3 } from './vec3'

define({
  name: 'solve_linkage',
  group: 'query',
  kind: 'query',
  description:
    'Solve a closed-loop linkage (four-bar, slider-crank, scissor lift, Jansen / Klann leg) built from mates with solve: true (the dependent joints) and close (the joint that closes each loop), over its driven parameter. Per sample: the driven value, every solved joint value (degrees / mm), the gap where the loop does not close, and the path of each point in track (a foot, a coupler point; given in a body\'s own coordinates before its mate move, like a mate connector). Summary: where the loop closes (closes = [from, to] around the current value; can_not_close lists ranges where a link is too short), min/max of each solved value (stroke of a slider = max − min), transmission angle min/max at each pin closure (keep it within 40..140°), dead points (toggle: the solve is near-singular, a small driver move swings the links), path extents. Use it before Play / sweep_motion to see the loop works, and to tune link lengths.',
  args: z.object({
    from: z.number().optional().describe('First value of the driven parameter (default: current − 180, or the drive range)'),
    to: z.number().optional().describe('Last value (default: current + 180, or the drive range)'),
    steps: z.number().int().min(4).max(1440).optional().describe('Intervals between samples (default 72)'),
    track: z.array(z.object({ body: z.string(), point: vec3.describe('In the body\'s coordinates before its mate move (its source, as built)') })).optional().describe('Points whose path to report, e.g. the foot of a leg'),
    samples: z.boolean().optional().describe('List every sample (default true; false = summary only)'),
  }),
  async run(ctx, a) {
    const plan = await ctx.kernel.motion()
    const m = plan.links
    if (!m) return { error: 'no closed loop: mark the dependent joints of the loop with mate solve: true and close it with mate close on the link that meets the other side (see the mate schema)' }
    if (!plan.param) return { error: 'nothing drives the loop: make the driving joint\'s angle (or offset) a parameter, e.g. the crank\'s mate angle: "crank"' }
    const from = a.from ?? (plan.range && plan.mode !== 'bounce' ? plan.range[0] : plan.base - 180)
    const to = a.to ?? (plan.range && plan.mode !== 'bounce' ? plan.range[1] : plan.base + 180)
    if (!(to > from)) return { error: `to (${to}) must be above from (${from})` }
    const steps = a.steps ?? 72
    let sw: LinkSweep
    try {
      sw = sweepLinkage(m, plan.param, plan.base, from, to, steps)
    } catch (e) {
      return { error: (e as Error).message }
    }
    if (!sw.unknowns.length) return { error: 'the loop has close joints but no mate with solve: true, so nothing can move to close it; mark the dependent joints (rocker, coupler) solve: true' }
    const recs = new Map(m.recs.map((r) => [r.body, r]))
    for (const t of a.track ?? []) if (!recs.has(t.body)) return { error: `track: "${t.body}" is not a mated body of the linkage; mated bodies are ${[...recs.keys()].join(', ')}` }
    const point = (t: { body: string; point: (string | number)[] }): V3 => t.point.map((v) => (typeof v === 'number' ? v : Number(v))) as V3
    for (const t of a.track ?? []) if (point(t).some((v) => !Number.isFinite(v))) return { error: 'track points are numbers in mm' }

    const rows = sw.samples.map((s) => {
      const tr = s.ok && s.poses ? transmission(m, s.poses) : []
      const paths = (a.track ?? []).map((t) => {
        const p = s.poses?.get(t.body)
        return p ? (applyPose(p, point(t)).map((v) => round(v, 3)) as V3) : undefined
      })
      return { s, tr, paths }
    })

    // Summary.
    const stats: Record<string, { min: number; max: number; range: number }> = {}
    for (const u of sw.unknowns) {
      const vs = rows.filter((r) => r.s.ok).map((r) => r.s.values[u.body])
      if (!vs.length) continue
      const lo = Math.min(...vs)
      const hi = Math.max(...vs)
      stats[u.body] = { min: round(lo), max: round(hi), range: round(hi - lo) }
    }
    const trans: Record<string, { min: number; max: number }> = {}
    for (const r of rows)
      for (const t of r.tr) {
        const k = `${t.body}→${t.to}`
        const x = trans[k] ?? { min: Infinity, max: -Infinity }
        trans[k] = { min: Math.min(x.min, t.angle), max: Math.max(x.max, t.angle) }
      }
    for (const k of Object.keys(trans)) trans[k] = { min: round(trans[k].min, 2), max: round(trans[k].max, 2) }
    // Dead points: local minima of the solve's conditioning that are small.
    const dead: { at: number; cond: number }[] = []
    for (let i = 0; i < rows.length; i++) {
      const c = rows[i].s.cond
      if (!rows[i].s.ok || c > 0.05) continue
      const prev = rows[i - 1]?.s.cond ?? Infinity
      const next = rows[i + 1]?.s.cond ?? Infinity
      if (c <= prev && c <= next) dead.push({ at: round(rows[i].s.x), cond: round(c, 5) })
    }
    // Ranges where it does not close.
    const fail: [number, number][] = []
    for (const r of rows) {
      if (r.s.ok) continue
      const last = fail[fail.length - 1]
      const step = (to - from) / steps
      if (last && Math.abs(r.s.x - last[1] - step) < 1e-9 * Math.max(1, Math.abs(step))) last[1] = r.s.x
      else fail.push([r.s.x, r.s.x])
    }
    const paths = (a.track ?? []).map((t, i) => {
      const ps = rows.map((r) => r.paths[i]).filter((p, j): p is V3 => !!p && rows[j].s.ok)
      if (!ps.length) return { body: t.body, point: t.point }
      const lo = [0, 1, 2].map((k) => round(Math.min(...ps.map((p) => p[k])), 3))
      const hi = [0, 1, 2].map((k) => round(Math.max(...ps.map((p) => p[k])), 3))
      let length = 0
      for (let j = 1; j < ps.length; j++) length += len3(sub3(ps[j], ps[j - 1]))
      return { body: t.body, point: t.point, min: lo, max: hi, size: hi.map((v, k) => round(v - lo[k], 3)), length: round(length, 3) }
    })
    const problems: string[] = []
    for (const [k, v] of Object.entries(trans)) if (v.min < 40 || v.max > 140) problems.push(`transmission angle at ${k} runs ${v.min}..${v.max}°: below 40° (above 140°) the link pushes mostly along the pin and the loop binds; change the link lengths`)
    if (fail.length) problems.push(`the loop cannot close for ${plan.param} in ${fail.map(([x, y]) => (x === y ? `${round(x)}` : `${round(x)}..${round(y)}`)).join(', ')}: a link is too short (or long) to reach there; limit the drive (set_motion drive range) or change the lengths`)
    if (dead.length) problems.push(`dead (toggle) points at ${plan.param} = ${dead.map((d) => d.at).join(', ')}: the driver cannot push the loop through them reliably`)
    return {
      param: plan.param,
      value: plan.base,
      from,
      to,
      steps,
      solved: sw.unknowns.map((u) => ({ body: u.body, kind: u.kind, guess: round(u.guess) })),
      closes: sw.closes.map((v) => round(v)),
      ok: sw.ok,
      ...(fail.length ? { can_not_close: fail.map(([x, y]) => [round(x), round(y)]) } : {}),
      values: stats,
      ...(Object.keys(trans).length ? { transmission: trans } : {}),
      ...(dead.length ? { dead_points: dead } : {}),
      ...(paths.length ? { paths } : {}),
      ...(a.samples === false
        ? {}
        : {
            samples: rows.map((r) => ({
              [plan.param!]: round(r.s.x),
              ok: r.s.ok,
              ...Object.fromEntries(sw.unknowns.map((u) => [u.body, round(r.s.values[u.body])])),
              ...(r.s.ok ? {} : { gap: round(r.s.gap, 3) }),
              ...(r.tr.length ? { transmission: r.tr.map((t) => round(t.angle, 2)) } : {}),
              ...(r.paths.length ? { paths: r.paths } : {}),
            })),
          }),
      ...(problems.length ? { problems } : {}),
    }
  },
})
