// Beam strength by Euler–Bernoulli beam theory: bending stress, deflection,
// safety factor against yield, Euler buckling for an axial load, and the
// section properties (area, second moment of area) of standard shapes or of
// a cut through a modelled body. Pure math: no kernel, no I/O. Not FEA:
// stress concentrations, local buckling, joints and print anisotropy beyond
// a flat factor are not captured.

import type { Expr } from './doc'
import { num } from './expr'

export type Support = 'cantilever' | 'simply_supported' | 'fixed_fixed'

export interface BeamMaterial {
  /** Young's modulus, GPa. */
  E: number
  /** Yield (or, for wood and plastics, tensile/flexural) strength, MPa. */
  yield: number
  /** g/cm³ */
  density?: number
  /** Poisson's ratio (FEA; default 0.3). */
  nu?: number
  /** A 3D-printed plastic: weaker across the layers. */
  printed?: boolean
  note?: string
}

export const BEAM_MATERIALS: Record<string, BeamMaterial> = {
  pla: { E: 3.5, yield: 50, density: 1.24, nu: 0.36, printed: true },
  petg: { E: 2.1, yield: 50, density: 1.27, nu: 0.38, printed: true },
  abs: { E: 2.2, yield: 40, density: 1.04, nu: 0.35, printed: true },
  nylon_pa12: { E: 1.7, yield: 48, density: 1.01, nu: 0.4, printed: true },
  aluminium_6061: { E: 69, yield: 276, density: 2.7, nu: 0.33, note: '6061-T6' },
  steel_s235: { E: 210, yield: 235, density: 7.85, nu: 0.3 },
  stainless_304: { E: 193, yield: 215, density: 8.0, nu: 0.29 },
  // Roll-wrapped carbon tube (0/90 + UD plies): E along the tube ≈ 60-100 GPa, flexural strength ≈ 400-600 MPa; brittle, no yield.
  carbon_tube: { E: 70, yield: 400, density: 1.55, nu: 0.3, note: 'roll-wrapped CF tube, ≈; brittle: use min_safety ≥ 3' },
  pine: { E: 10, yield: 40, density: 0.5, nu: 0.35, note: 'along the grain, clear wood; knots and moisture lower it' },
}

/** Across the layers a printed part holds about half its in-layer strength. */
export const ACROSS_LAYERS = 0.5

/**
 * T-slot extrusion catalogue values (slot 6 / series 5 for 20 mm, light
 * series 8 for 40 mm). A maker's datasheet wins: pass custom I and A.
 */
export const EXTRUSIONS: Record<string, { A: number; Ix: number; Iy: number; w: number; h: number; source: string }> = {
  '2020': { A: 183, Ix: 7420, Iy: 7420, w: 20, h: 20, source: 'Misumi HFS5-2020' },
  '2040': { A: 324, Ix: 51300, Iy: 13580, w: 20, h: 40, source: 'Misumi HFS5-2040 (Ix: load along the 40 side)' },
  '4040': { A: 575, Ix: 87059, Iy: 87059, w: 40, h: 40, source: '80/20 40-4040-UL' },
}

export type BeamSectionSpec =
  | { shape: 'rect'; w: Expr; h: Expr }
  | { shape: 'round'; d: Expr }
  | { shape: 'tube'; d: Expr; t: Expr }
  | { shape: 'rect_tube'; w: Expr; h: Expr; t: Expr }
  | { shape: 'extrusion'; size: '2020' | '2040' | '4040'; orientation?: 'strong' | 'weak' }
  | { shape: 'custom'; I: Expr; c: Expr; A?: Expr; I_min?: Expr }

/** A beam as a check or the beam_check query states it (expressions over parameters). */
export interface BeamSpec {
  support: Support
  /** Span, mm; with target it defaults to the body's length along axis. */
  length?: Expr
  /** N: at the tip (cantilever) or mid-span, or the total spread evenly (distributed). */
  load: Expr
  load_type?: 'point' | 'distributed'
  /** Compressive axial force, N: adds P/A and an Euler buckling check. */
  axial?: Expr
  section?: BeamSectionSpec
  /** A body to read the cross-section from (cut across axis at mid-length). */
  target?: string
  axis?: 'X' | 'Y' | 'Z'
  load_dir?: 'X' | 'Y' | 'Z'
  /** Where along axis to cut the body (default the middle of its box). */
  at?: Expr
  material: string | { E: Expr; yield: Expr; density?: Expr }
  /** Printed parts: is the bending stress along the layers or across them (default across: half strength). */
  layers?: 'along' | 'across'
  min_safety?: Expr
  max_deflection?: Expr
  self_weight?: boolean
}

export interface SectionProps {
  /** mm² */
  A: number
  /** Second moment of area about the bending axis (⟂ load), mm⁴. */
  I: number
  /** Farthest fibre from the neutral axis along the load, mm. */
  c: number
  /** Smallest second moment (buckling), mm⁴. */
  I_min: number
  what: string
}

type Ring = [number, number][]

function signedArea(r: Ring): number {
  let a = 0
  for (let i = 0; i < r.length; i++) {
    const [x0, y0] = r[i]
    const [x1, y1] = r[(i + 1) % r.length]
    a += x0 * y1 - x1 * y0
  }
  return a / 2
}

function pointIn(p: [number, number], r: Ring): boolean {
  let inside = false
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i]
    const [xj, yj] = r[j]
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/**
 * Area properties of a cross-section given as closed rings (holes and
 * islands nested to any depth; winding does not matter: a ring inside an odd
 * number of others is a hole). bend: which coordinate the load acts along
 * (0: u, 1: v); I is about the centroidal axis perpendicular to it.
 */
export function polygonSection(rings: Ring[], bend: 0 | 1 = 1): SectionProps & { centroid: [number, number]; Iu: number; Iv: number; Iuv: number } {
  const clean = rings.map((r) => (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r)).filter((r) => r.length >= 3)
  if (!clean.length) throw new Error('the cross-section is empty: the cut misses the body (check axis and at)')
  // Orient by nesting depth: material counter-clockwise, holes clockwise.
  const oriented = clean.map((r, i) => {
    const depth = clean.filter((o, j) => j !== i && Math.abs(signedArea(o)) > Math.abs(signedArea(r)) && pointIn(r[0], o)).length
    const a = signedArea(r)
    return depth % 2 === 0 === a > 0 ? r : [...r].reverse()
  })
  let A = 0
  let Su = 0
  let Sv = 0
  let Iuu = 0
  let Ivv = 0
  let Iuv = 0
  for (const r of oriented) {
    for (let i = 0; i < r.length; i++) {
      const [x0, y0] = r[i]
      const [x1, y1] = r[(i + 1) % r.length]
      const k = x0 * y1 - x1 * y0
      A += k / 2
      Su += ((x0 + x1) * k) / 6
      Sv += ((y0 + y1) * k) / 6
      // ∫ v² dA (about the u axis) and ∫ u² dA, about the origin.
      Iuu += ((y0 * y0 + y0 * y1 + y1 * y1) * k) / 12
      Ivv += ((x0 * x0 + x0 * x1 + x1 * x1) * k) / 12
      Iuv += ((x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * k) / 24
    }
  }
  if (!(A > 1e-9)) throw new Error('the cross-section has no area')
  const cu = Su / A
  const cv = Sv / A
  // Centroidal: Iu = ∫(v - cv)² dA bends under a load along v; Iv = ∫(u - cu)² dA under a load along u.
  const Iu = Iuu - A * cv * cv
  const Iv = Ivv - A * cu * cu
  const Ic = Iuv - A * cu * cv
  const mid = (Iu + Iv) / 2
  const I_min = mid - Math.hypot((Iu - Iv) / 2, Ic)
  let c = 0
  for (const r of oriented) for (const p of r) c = Math.max(c, Math.abs(bend === 1 ? p[1] - cv : p[0] - cu))
  return { A, I: bend === 1 ? Iu : Iv, c, I_min, centroid: [cu, cv], Iu, Iv, Iuv: Ic, what: 'cut of the body' }
}

/** Section properties of a standard shape (h and the rect tube's h run along the load). */
export function standardSection(s: BeamSectionSpec, params: Map<string, number>, what = 'section'): SectionProps {
  const n = (e: Expr | undefined, f: string) => {
    const v = num(e, params, `${what}.${f}`)
    if (!(v > 0)) throw new Error(`${what}.${f} must be > 0 (got ${v})`)
    return v
  }
  switch (s.shape) {
    case 'rect': {
      const w = n(s.w, 'w')
      const h = n(s.h, 'h')
      return { A: w * h, I: (w * h ** 3) / 12, c: h / 2, I_min: Math.min(w * h ** 3, h * w ** 3) / 12, what: `rect ${w} × ${h} (h along the load)` }
    }
    case 'round': {
      const d = n(s.d, 'd')
      const I = (Math.PI * d ** 4) / 64
      return { A: (Math.PI * d * d) / 4, I, c: d / 2, I_min: I, what: `round Ø${d}` }
    }
    case 'tube': {
      const d = n(s.d, 'd')
      const t = n(s.t, 't')
      if (2 * t >= d) throw new Error(`${what}: wall t ${t} must be under half of d ${d}; use shape "round" for a solid bar`)
      const di = d - 2 * t
      const I = (Math.PI * (d ** 4 - di ** 4)) / 64
      return { A: (Math.PI * (d * d - di * di)) / 4, I, c: d / 2, I_min: I, what: `tube Ø${d} × ${t}` }
    }
    case 'rect_tube': {
      const w = n(s.w, 'w')
      const h = n(s.h, 'h')
      const t = n(s.t, 't')
      if (2 * t >= Math.min(w, h)) throw new Error(`${what}: wall t ${t} must be under half of the smaller side; use shape "rect" for a solid bar`)
      const wi = w - 2 * t
      const hi = h - 2 * t
      const Ih = (w * h ** 3 - wi * hi ** 3) / 12
      const Iw = (h * w ** 3 - hi * wi ** 3) / 12
      return { A: w * h - wi * hi, I: Ih, c: h / 2, I_min: Math.min(Ih, Iw), what: `rect tube ${w} × ${h} × ${t} (h along the load)` }
    }
    case 'extrusion': {
      const e = EXTRUSIONS[s.size]
      if (!e) throw new Error(`${what}: unknown extrusion "${s.size}"; use ${Object.keys(EXTRUSIONS).join(', ')} or shape "custom" with I and c from the datasheet`)
      const weak = s.orientation === 'weak'
      const I = weak ? Math.min(e.Ix, e.Iy) : Math.max(e.Ix, e.Iy)
      return { A: e.A, I, c: (weak ? Math.min(e.w, e.h) : Math.max(e.w, e.h)) / 2, I_min: Math.min(e.Ix, e.Iy), what: `${s.size} extrusion, ${weak ? 'weak' : 'strong'} way (${e.source})` }
    }
    case 'custom': {
      const I = n(s.I, 'I')
      const c = n(s.c, 'c')
      const A = s.A !== undefined ? n(s.A, 'A') : NaN
      return { A, I, c, I_min: s.I_min !== undefined ? n(s.I_min, 'I_min') : I, what: 'custom section' }
    }
  }
}

export interface BeamInput {
  support: Support
  length: number
  load: number
  load_type: 'point' | 'distributed'
  axial?: number
  section: SectionProps
  material: BeamMaterial & { name: string }
  layers?: 'along' | 'across'
  min_safety: number
  max_deflection?: number
  self_weight?: boolean
}

const G = 9.81

/** Max moment (N·mm) and max deflection (mm) for one load on a span (E in N/mm²). */
export function beamCase(support: Support, type: 'point' | 'distributed', W: number, L: number, E: number, I: number): { M: number; d: number } {
  const EI = E * I
  if (support === 'cantilever') return type === 'point' ? { M: W * L, d: (W * L ** 3) / (3 * EI) } : { M: (W * L) / 2, d: (W * L ** 3) / (8 * EI) }
  if (support === 'simply_supported') return type === 'point' ? { M: (W * L) / 4, d: (W * L ** 3) / (48 * EI) } : { M: (W * L) / 8, d: (5 * W * L ** 3) / (384 * EI) }
  return type === 'point' ? { M: (W * L) / 8, d: (W * L ** 3) / (192 * EI) } : { M: (W * L) / 12, d: (W * L ** 3) / (384 * EI) }
}

const r3 = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(4)) : v)

export interface BeamResult {
  ok: boolean
  support: Support
  length_mm: number
  load_N: number
  load_type: 'point' | 'distributed'
  self_weight_N?: number
  axial_N?: number
  section: { what: string; A_mm2: number; I_mm4: number; c_mm: number; I_min_mm4: number }
  material: { name: string; E_GPa: number; yield_MPa: number; yield_used_MPa: number; density?: number }
  max_moment_Nmm: number
  max_stress_MPa: number
  max_deflection_mm: number
  safety_factor: number
  buckling?: { critical_N: number; safety_factor: number; effective_length_mm: number }
  failures: string[]
  notes: string[]
}

/** Bending (and optional axial) check of a straight prismatic beam. */
export function analyzeBeam(b: BeamInput): BeamResult {
  const { section: s, material: m, length: L } = b
  if (!(L > 0)) throw new Error(`length must be > 0 (got ${L})`)
  if (!(b.load >= 0)) throw new Error('load must be ≥ 0 N (the direction does not matter for a symmetric check)')
  const E = m.E * 1000
  const fy = m.printed && b.layers !== 'along' ? m.yield * ACROSS_LAYERS : m.yield
  const main = beamCase(b.support, b.load_type, b.load, L, E, s.I)
  let M = main.M
  let d = main.d
  const notes: string[] = []
  let sw: number | undefined
  if (b.self_weight) {
    if (m.density === undefined) throw new Error('self_weight needs a density: give material.density (g/cm³)')
    if (!Number.isFinite(s.A)) throw new Error('self_weight needs the section area: give A for a custom section')
    // g/cm³ → kg/mm³ is × 1e-6.
    sw = m.density * 1e-6 * s.A * L * G
    const w = beamCase(b.support, 'distributed', sw, L, E, s.I)
    M += w.M
    d += w.d
  }
  const axial = b.axial ?? 0
  if (axial < 0) throw new Error('axial is the compressive force in N (≥ 0); tension does not buckle: leave it out')
  let stress = (M * s.c) / s.I
  if (axial > 0) {
    if (!Number.isFinite(s.A)) throw new Error('axial needs the section area: give A for a custom section')
    stress += axial / s.A
  }
  const safety = stress > 0 ? fy / stress : Infinity
  const failures: string[] = []
  if (safety < b.min_safety) failures.push(`safety factor ${r3(safety)} is under ${b.min_safety}: make the section deeper (I grows with h³), shorten the span, or use a stronger material`)
  if (b.max_deflection !== undefined && d > b.max_deflection) failures.push(`deflection ${r3(d)} mm is over ${b.max_deflection} mm: stiffness needs a larger I (deeper section) or E`)
  let buckling: BeamResult['buckling']
  if (axial > 0) {
    // Effective length factor: cantilever 2, pinned-pinned 1, fixed-fixed 0.5.
    const K = b.support === 'cantilever' ? 2 : b.support === 'simply_supported' ? 1 : 0.5
    const Le = K * L
    const Pcr = (Math.PI ** 2 * E * s.I_min) / (Le * Le)
    buckling = { critical_N: r3(Pcr), safety_factor: r3(Pcr / axial), effective_length_mm: r3(Le) }
    if (Pcr / axial < b.min_safety) failures.push(`Euler buckling at ${r3(Pcr)} N: safety ${r3(Pcr / axial)} under ${b.min_safety}; brace it, shorten it or raise its smallest I`)
    notes.push('Buckling is Euler (slender, perfectly straight, centred load); short stocky members fail by yield first and real columns with imperfections buckle earlier.')
  }
  if (m.printed) notes.push(b.layers === 'along' ? 'Printed part: full strength assumed along the layers; across them it is about half.' : `Printed part: yield taken as ${ACROSS_LAYERS * 100}% (load across the layers); print so the bending stress runs along the layers to use full strength (layers: "along").`)
  notes.push('Euler–Bernoulli beam theory, not FEA: holes, notches and sharp corners concentrate stress (×2–3), joints and supports are idealised, and fatigue and creep (plastics under constant load) are not covered. Have a person check parts that carry people or fail dangerously.')
  return {
    ok: failures.length === 0,
    support: b.support,
    length_mm: r3(L),
    load_N: r3(b.load),
    load_type: b.load_type,
    ...(sw !== undefined ? { self_weight_N: r3(sw) } : {}),
    ...(axial ? { axial_N: r3(axial) } : {}),
    section: { what: s.what, A_mm2: r3(s.A), I_mm4: r3(s.I), c_mm: r3(s.c), I_min_mm4: r3(s.I_min) },
    material: { name: m.name, E_GPa: m.E, yield_MPa: m.yield, yield_used_MPa: r3(fy), ...(m.density !== undefined ? { density: m.density } : {}) },
    max_moment_Nmm: r3(M),
    max_stress_MPa: r3(stress),
    max_deflection_mm: r3(d),
    safety_factor: r3(safety),
    ...(buckling ? { buckling } : {}),
    failures,
    notes,
  }
}

/** The material of a beam spec: a catalogue name or explicit values. */
export function beamMaterial(m: BeamSpec['material'], params: Map<string, number>): BeamMaterial & { name: string } {
  if (typeof m === 'string') {
    const k = m.toLowerCase()
    const known = BEAM_MATERIALS[k]
    if (!known) throw new Error(`unknown material "${m}"; use one of ${Object.keys(BEAM_MATERIALS).join(', ')}, or { E (GPa), yield (MPa), density (g/cm³) }`)
    return { name: k, ...known }
  }
  const E = num(m.E, params, 'material.E')
  const y = num(m.yield, params, 'material.yield')
  if (!(E > 0 && y > 0)) throw new Error('material E (GPa) and yield (MPa) must be > 0')
  return { name: 'custom', E, yield: y, ...(m.density !== undefined ? { density: num(m.density, params, 'material.density') } : {}) }
}

/** Resolves a spec with a section (from section or from a body's cut) and analyses it. */
export function checkBeam(spec: BeamSpec, params: Map<string, number>, cut?: { section: SectionProps; length: number }): BeamResult {
  let section: SectionProps
  if (spec.section && spec.target) throw new Error('give either section (a standard shape) or target (a body to cut), not both')
  if (spec.section) section = standardSection(spec.section, params)
  else if (cut) section = cut.section
  else throw new Error('give section (rect, round, tube, rect_tube, extrusion, custom) or target with axis and load_dir to cut a body')
  const length = spec.length !== undefined ? num(spec.length, params, 'length') : cut?.length
  if (length === undefined) throw new Error('length is required (the span in mm)')
  return analyzeBeam({
    support: spec.support,
    length,
    load: num(spec.load, params, 'load'),
    load_type: spec.load_type ?? 'point',
    axial: spec.axial !== undefined ? num(spec.axial, params, 'axial') : undefined,
    section,
    material: beamMaterial(spec.material, params),
    layers: spec.layers,
    min_safety: num(spec.min_safety, params, 'min_safety', 2),
    max_deflection: spec.max_deflection !== undefined ? num(spec.max_deflection, params, 'max_deflection') : undefined,
    self_weight: spec.self_weight,
  })
}
