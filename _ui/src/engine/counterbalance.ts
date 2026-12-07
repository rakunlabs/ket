// Counterbalance planning (counterbalance_plan): a spring that carries the
// gravity torque of an arm link about its pivot, so the actuator only
// accelerates it. Planar, in the plane of the joint: the pivot at the
// origin, x horizontal along the link at angle 0, y up; the link angle θ is
// measured from horizontal, positive up. Gravity torque τg(θ) = -M cos(θ + δ)
// with M = m·g·r (the torque with the link horizontal).
//
// Two kinds:
// - zero_length: a spring whose force is k × its length (a real spring
//   behind a cable over a pulley, or a spring with an initial tension equal
//   to k × its free length). Anchor straight above the pivot at a, attached
//   at b on the link: τ = k a b cos θ, a perfect balance at every angle with
//   k a b = M (Herder, "Energy-free systems", 2001; Rivin, "Mechanical
//   design of robots", 1988).
// - gas_spring: a compression gas strut between an anchor on the fixed part
//   and a point on the link. Its force is near constant: F1 at full
//   extension rising linearly to F1 × progression fully compressed, so the
//   balance is approximate; F1 is fitted by least squares and the stock
//   spring (stdparts.ts GAS_SPRINGS, strokes GAS_SPRING_STROKES) chosen so
//   the installed lengths stay within its stroke.
// Pure: no kernel, no I/O. Friction (gas springs ≈ 5-15 % of F), cable
// stretch and spring tolerances (± 5-10 %) are not modelled.

import { GAS_SPRINGS, GAS_SPRING_STROKES, type GasSpringSeries } from './stdparts'

const G = 9.81

export interface CounterbalanceInput {
  kind?: 'gas_spring' | 'zero_length' | 'both'
  /** Gravity torque with the link horizontal, N·m (instead of masses). */
  torque_nm?: number
  /** Link (with everything it carries) mass, kg, and its centre of mass from the pivot, mm. */
  mass_kg?: number
  com_mm?: number
  payload_kg?: number
  payload_mm?: number
  /** Angle of the centre of mass above the link line, degrees (δ). */
  com_offset_deg?: number
  /** Joint range, degrees from horizontal (default [-90, 90]). */
  range?: [number, number]
  /** Share of the gravity torque the spring should carry (default 1). */
  share?: number
  /** Fixed spring point, [x, y] mm from the pivot (x along the link at 0°, y up). Omit to search one. */
  anchor?: [number, number]
  /** Spring point on the link: distance from the pivot, mm. */
  attach_mm?: number
  /** Spring point angle off the link line, degrees (default 0). */
  attach_angle?: number
  /** Searching a mount: the largest distance from the pivot an anchor or attach point may be, mm (default 200). */
  max_radius?: number
  /** Number of parallel gas springs (default: as few as carry the force). */
  springs?: number
  steps?: number
}

interface Pt {
  angle: number
  needed_nm: number
  spring_nm: number
  residual_nm: number
  length_mm: number
  force_N?: number
  arm_mm: number
}

const r = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d
const rad = (d: number) => (d * Math.PI) / 180

function samples(range: [number, number], steps: number): number[] {
  return Array.from({ length: steps }, (_, i) => range[0] + ((range[1] - range[0]) * i) / (steps - 1))
}

function attachAt(b: number, phi: number, th: number): [number, number] {
  return [b * Math.cos(rad(th + phi)), b * Math.sin(rad(th + phi))]
}

/** Geometry of the spring at θ: length, unit vector from anchor to the link point, moment arm (mm, + lifts the link when the spring pushes). */
function geom(A: [number, number], b: number, phi: number, th: number) {
  const P = attachAt(b, phi, th)
  const dx = P[0] - A[0]
  const dy = P[1] - A[1]
  const L = Math.hypot(dx, dy)
  // Torque of a unit push along (P - A) applied at P: P × u.
  const arm = L > 1e-9 ? (P[0] * dy - P[1] * dx) / L : 0
  return { L, arm }
}

export interface GasFit {
  series: string
  stroke: number
  F1: number
  n: number
  ext: number
  comp: number
  pts: Pt[]
  maxResidual: number
  rms: number
}

/** Fits a gas spring series/stroke to a geometry: lengths within its stroke, F1 by least squares. */
function fitGas(A: [number, number], b: number, phi: number, angles: number[], target: (th: number) => number, nGiven: number | undefined): GasFit | undefined {
  const gs = angles.map((th) => ({ th, ...geom(A, b, phi, th) }))
  const Lmin = Math.min(...gs.map((g) => g.L))
  const Lmax = Math.max(...gs.map((g) => g.L))
  let best: GasFit | undefined
  for (const [key, s] of Object.entries(GAS_SPRINGS) as [string, GasSpringSeries][]) {
    for (const S of GAS_SPRING_STROKES) {
      if (S < s.stroke[0] || S > s.stroke[1]) continue
      const ext = 2 * S + s.c
      const comp = S + s.c
      // 1 mm left at each end of the stroke.
      if (Lmax > ext - 1 || Lmin < comp + 1) continue
      // Force F = F1 × (1 + (p - 1) x / S), x = compression; torque = n F arm / 1000.
      const shape = gs.map((g) => (1 + ((s.progression - 1) * (ext - g.L)) / S) * g.arm / 1000)
      const tgt = gs.map((g) => target(g.th))
      const num = shape.reduce((acc, v, i) => acc + v * tgt[i], 0)
      const den = shape.reduce((acc, v) => acc + v * v, 0)
      if (!(den > 0)) continue
      const total = num / den
      if (!(total > 0)) continue
      const n = nGiven ?? Math.max(1, Math.ceil(total / s.force[1]))
      const F1 = Math.round(total / n / 10) * 10
      if (F1 < s.force[0] || F1 > s.force[1]) continue
      const pts = gs.map((g, i) => {
        const F = F1 * (1 + ((s.progression - 1) * (ext - g.L)) / S)
        const sp = (n * F * g.arm) / 1000
        return { angle: r(g.th, 1), needed_nm: r(tgt[i]), spring_nm: r(sp), residual_nm: r(sp - tgt[i]), length_mm: r(g.L, 1), force_N: r(n * F, 1), arm_mm: r(g.arm, 1) }
      })
      const res = pts.map((p) => Math.abs(p.residual_nm))
      const fit: GasFit = { series: key, stroke: S, F1, n, ext, comp, pts, maxResidual: Math.max(...res), rms: Math.sqrt(res.reduce((a, v) => a + v * v, 0) / res.length) }
      // Fewer springs first, then the best balance, then the smaller spring.
      const score = (f: GasFit) => f.n * 1e6 + f.maxResidual * 1e3 + f.stroke / 1e3
      if (!best || score(fit) < score(best)) best = fit
    }
  }
  return best
}

export function counterbalancePlan(a: CounterbalanceInput): Record<string, unknown> {
  const range = a.range ?? [-90, 90]
  if (!(range[1] > range[0])) throw new Error(`range must be [min, max] degrees with max > min (got [${range}])`)
  if (range[1] - range[0] > 360) throw new Error('range spans more than a full turn')
  let M: number
  if (a.torque_nm !== undefined) M = a.torque_nm
  else {
    if (a.mass_kg === undefined || a.com_mm === undefined) throw new Error('give torque_nm (gravity torque with the link horizontal) or mass_kg with com_mm (and payload_kg with payload_mm)')
    M = (a.mass_kg * G * a.com_mm + (a.payload_kg ?? 0) * G * (a.payload_mm ?? 0)) / 1000
  }
  if (!(M > 0)) throw new Error(`the gravity torque must be > 0 N·m (got ${M})`)
  const share = a.share ?? 1
  const delta = a.com_offset_deg ?? 0
  const steps = a.steps ?? 37
  const angles = samples(range, steps)
  const gravity = (th: number) => -M * Math.cos(rad(th + delta))
  // What the spring must give: the opposite of the share of gravity.
  const target = (th: number) => -share * gravity(th)
  const kind = a.kind ?? 'both'
  const phi = a.attach_angle ?? 0
  const maxR = a.max_radius ?? 200
  const out: Record<string, unknown> = {
    gravity: { torque_horizontal_nm: r(M), range, share, worst_unbalanced_nm: r(Math.max(...angles.map((t) => Math.abs(gravity(t))))) },
    convention: 'needed_nm = the share of the gravity torque the spring must lift, spring_nm what it gives, residual = spring - needed (what the actuator holds, sign flipped); planar in the joint plane: pivot at the origin, x along the link at 0°, y up; angles from horizontal, + up; anchor on the fixed part, attach point on the link',
  }
  const warnings: string[] = []

  if (kind === 'zero_length' || kind === 'both') {
    // Anchor straight above the pivot (or below, mirrored by δ = 180°): perfect balance with k a b = M.
    const b = a.attach_mm ?? Math.round(maxR * 0.5)
    const aDist = a.anchor ? Math.hypot(a.anchor[0], a.anchor[1]) : Math.round(maxR * 0.5)
    // P × A = a b sin(α - θ - φ) must follow cos(θ + δ): α = 90° - δ + φ.
    const alpha = 90 - delta + phi
    const A: [number, number] = a.anchor ?? [r(aDist * Math.cos(rad(alpha)), 3), r(aDist * Math.sin(rad(alpha)), 3)]
    // Least-squares k for this geometry (exact when A is above the pivot and φ = δ = 0).
    const tz = angles.map((th) => {
      const P = attachAt(b, phi, th)
      return { th, P, unit: (P[0] * A[1] - P[1] * A[0]) / 1000, L: Math.hypot(P[0] - A[0], P[1] - A[1]) }
    })
    const k = tz.reduce((s, x) => s + x.unit * target(x.th), 0) / tz.reduce((s, x) => s + x.unit * x.unit, 0)
    const pts = tz.map((x) => ({ angle: r(x.th, 1), needed_nm: r(target(x.th)), spring_nm: r(k * x.unit), residual_nm: r(k * x.unit - target(x.th)), length_mm: r(x.L, 1), force_N: r(k * x.L, 1) }))
    const res = pts.map((p) => Math.abs(p.residual_nm))
    const Lmax = Math.max(...tz.map((x) => x.L))
    out.zero_length = {
      anchor: A.map((v) => r(v, 1)),
      attach_mm: b,
      k_N_per_mm: r(k, 3),
      rule: 'k · a · b = m · g · r_cm',
      max_force_N: r(k * Lmax, 1),
      length_range_mm: [r(Math.min(...tz.map((x) => x.L)), 1), r(Lmax, 1)],
      max_residual_nm: r(Math.max(...res)),
      residual_pct: r((100 * Math.max(...res)) / M, 2),
      ...(k > 0 ? {} : { problem: 'k comes out negative: the anchor must be on the side the link is lifted toward (above the pivot for a link that hangs down)' }),
      samples: pts.filter((_, i) => i % Math.max(1, Math.floor(steps / 9)) === 0),
      build: 'a real spring is not zero-length: run a cable from the attach point over a pulley at the anchor to an extension spring of rate k fixed elsewhere, pretensioned so its force is k × (attach-to-anchor distance), or use a spring with initial tension = k × free length; a pulley of radius ρ adds a small error (keep it < 5 % of a)',
    }
  }

  if (kind === 'gas_spring' || kind === 'both') {
    let fit: (GasFit & { A: [number, number]; b: number }) | undefined
    if (a.anchor && a.attach_mm) {
      const f = fitGas(a.anchor, a.attach_mm, phi, angles, target, a.springs)
      if (f) fit = { ...f, A: a.anchor, b: a.attach_mm }
      else warnings.push(`no stock gas spring fits this mount: lengths ${r(Math.min(...angles.map((t) => geom(a.anchor!, a.attach_mm!, phi, t).L)), 1)}..${r(Math.max(...angles.map((t) => geom(a.anchor!, a.attach_mm!, phi, t).L)), 1)} mm need extended ≥ max and compressed (extended - stroke) ≤ min, so max/min < 2; move the anchor farther from the pivot, shrink the range, or omit anchor to search a mount`)
    } else {
      // Search a mount: attach points along the link, anchors around the pivot.
      for (let bi = 1; bi <= 6; bi++) {
        const b = a.attach_mm ?? Math.round((maxR * bi) / 6)
        for (let ri = 1; ri <= 8; ri++) {
          for (let ai = 0; ai < 24; ai++) {
            const ra = (maxR * ri) / 8
            // A given anchor stays where it is: only the attach point is searched.
            if (a.anchor && (ri > 1 || ai > 0)) continue
            const A: [number, number] = a.anchor ?? [r(ra * Math.cos(rad(ai * 15)), 1), r(ra * Math.sin(rad(ai * 15)), 1)]
            const f = fitGas(A, b, phi, angles, target, a.springs)
            if (!f) continue
            // Fewest springs, then balance, with 100 mm more spring worth 2 % of the torque.
            const cost = (x: GasFit) => x.n * 1e6 + x.maxResidual / M + 2e-4 * x.ext
            const better = !fit || cost(f) < cost(fit)
            if (better) fit = { ...f, A, b }
          }
        }
        if (a.attach_mm) break
      }
      // With a fixed anchor, try attach points finer than the sixths of max_radius.
      if (a.anchor && !a.attach_mm)
        for (let b = 20; b <= maxR; b += 5) {
          const f = fitGas(a.anchor, b, phi, angles, target, a.springs)
          if (!f) continue
          const cost = (x: GasFit) => x.n * 1e6 + x.maxResidual / M + 2e-4 * x.ext
          if (!fit || cost(f) < cost(fit)) fit = { ...f, A: a.anchor, b }
        }
      if (!fit) warnings.push(`no stock gas spring mount found within ${maxR} mm of the pivot: raise max_radius, narrow the range, or use zero_length`)
    }
    if (fit) {
      // A dead point: the spring line crosses the pivot where the link still needs lifting.
      const dead = fit.pts.some((p, i) => i > 0 && Math.sign(p.arm_mm) !== Math.sign(fit!.pts[i - 1].arm_mm) && Math.abs(p.needed_nm) > 0.1 * M)
      const s = GAS_SPRINGS[fit.series]
      out.gas_spring = {
        size: `GS-${fit.series}-${fit.stroke}-${fit.F1}N`,
        count: fit.n,
        anchor: fit.A,
        attach_mm: fit.b,
        ...(phi ? { attach_angle: phi } : {}),
        F1_N: fit.F1,
        F2_N: Math.round(fit.F1 * s.progression),
        extended_mm: fit.ext,
        compressed_mm: fit.comp,
        installed_mm: [Math.min(...fit.pts.map((p) => p.length_mm)), Math.max(...fit.pts.map((p) => p.length_mm))],
        stroke_used_pct: r((100 * (Math.max(...fit.pts.map((p) => p.length_mm)) - Math.min(...fit.pts.map((p) => p.length_mm)))) / fit.stroke, 1),
        max_residual_nm: r(fit.maxResidual),
        rms_residual_nm: r(fit.rms),
        residual_pct: r((100 * fit.maxResidual) / M, 1),
        actuator_relief_pct: r(100 * (1 - fit.maxResidual / M), 1),
        ...(dead ? { dead_point: 'the spring line passes (nearly) through the pivot inside the range: it stops helping there and can flip the link; move the anchor sideways' } : {}),
        samples: fit.pts.filter((_, i) => i % Math.max(1, Math.floor(steps / 9)) === 0),
        model: `std_part kind "gas_spring" size "GS-${fit.series}-${fit.stroke}-${fit.F1}N", end_a on a ball socket at the anchor, end_b at the attach point on the link; length = the distance between them (an expression of the joint angle)`,
      }
      if ((100 * fit.maxResidual) / M > 25) warnings.push('a gas spring leaves over 25 % of the gravity torque: its force is nearly constant, so it balances a cos θ load only over a limited range; narrow the range, use share < 1, or a zero_length spring for a full balance')
    }
  }
  warnings.push('friction (gas springs ≈ 5-15 % of their force, more when cold), spring tolerance (± 5-10 %) and the link\'s own inertia are not modelled: the actuator still needs margin for them')
  out.warnings = warnings
  return out
}
