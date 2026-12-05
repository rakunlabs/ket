// Cross-section properties of a modelled body for beam checks: the body is
// cut across its long axis and the cut polygons (holes included) give the
// area and second moments of area.

import type { Expr } from '../doc'
import { num } from '../expr'
import type { Kernel } from '../kernel'
import { type BeamResult, type BeamSpec, type SectionProps, checkBeam, polygonSection } from '../strength'
import { bodyBox } from './shapes'

const IDX = { X: 0, Y: 1, Z: 2 } as const
/** The section's (u, v) axes for a cut across each axis (as MeshBody.section gives them). */
const UV = { X: ['Y', 'Z'], Y: ['X', 'Z'], Z: ['X', 'Y'] } as const

export function bodySection(
  k: Kernel,
  target: string,
  axis: 'X' | 'Y' | 'Z',
  loadDir: 'X' | 'Y' | 'Z' | undefined,
  at: Expr | undefined,
): { section: SectionProps; length: number; at: number; load_dir: 'X' | 'Y' | 'Z' } {
  const dir = loadDir ?? (axis === 'Z' ? 'Y' : 'Z')
  if (dir === axis) throw new Error(`load_dir ${dir} runs along the beam axis; a bending load acts across it (for a load along the axis use axial)`)
  const b = k.body(target)
  const [lo, hi] = bodyBox(b)
  b.delete()
  const i = IDX[axis]
  const length = hi[i] - lo[i]
  const pos = at !== undefined ? num(at, k.parameters, 'at') : (lo[i] + hi[i]) / 2
  if (pos <= lo[i] || pos >= hi[i]) throw new Error(`at ${pos} is outside "${target}" along ${axis} (it spans ${lo[i]}..${hi[i]})`)
  const m = k.meshOf(target)
  let rings: [number, number][][]
  try {
    rings = m.section(axis, pos).outlines
  } finally {
    m.delete()
  }
  const bend: 0 | 1 = UV[axis][0] === dir ? 0 : 1
  const s = polygonSection(rings, bend)
  return { section: { A: s.A, I: s.I, c: s.c, I_min: s.I_min, what: `cut of ${target} across ${axis} at ${Math.round(pos * 1000) / 1000} (load along ${dir})` }, length, at: pos, load_dir: dir }
}

/** A beam spec resolved against the built model (a target body's cut) and analysed. */
export function beamReport(k: Kernel, spec: BeamSpec): BeamResult & { cut_at?: number } {
  if (spec.target) {
    if (spec.section) throw new Error('give either section (a standard shape) or target (a body to cut), not both')
    if (!spec.axis) throw new Error('with target, give axis: the beam\'s long direction (X, Y or Z)')
    const cut = bodySection(k, spec.target, spec.axis, spec.load_dir, spec.at)
    return { ...checkBeam({ ...spec, target: undefined }, k.parameters, cut), cut_at: cut.at }
  }
  return checkBeam(spec, k.parameters)
}

/** A check of kind beam: ok and one line of detail. */
export function beamCheck(k: Kernel, spec: BeamSpec): { ok: boolean; detail: string } {
  const r = beamReport(k, spec)
  const buck = r.buckling ? `, buckling safety ${r.buckling.safety_factor}` : ''
  const detail = `${r.support} ${r.length_mm} mm, ${r.load_N} N ${r.load_type}: stress ${r.max_stress_MPa} MPa (yield ${r.material.yield_used_MPa}), safety ${r.safety_factor}, deflection ${r.max_deflection_mm} mm${buck}`
  return { ok: r.ok, detail: r.ok ? detail : `${detail}. ${r.failures.join('; ')}` }
}
