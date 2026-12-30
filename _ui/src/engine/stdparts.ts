// Standard parts with catalogue dimensions: deep-groove ball bearings
// (ISO 15, thin 68xx / 69xx = 618xx / 619xx), crossed roller bearings
// (CRBH), linear ball bearings (LMxUU), aluminium T-slot extrusion, round
// and square tube (aluminium, carbon fibre), gas springs, smooth rods, hex
// nuts (ISO 4032), plain washers (ISO 7089), socket head
// cap screws (ISO 4762) and hex bolts (ISO 4014). Values are nominal;
// threads are not modelled (a plain shank at the nominal diameter).
//
// Natural frames (before axis / placement), all on the Z axis:
// bearings, nuts, washers, rods, tubes, gas springs (tube end down) and
// extrusion stand on z = 0 and reach up
// to their width / length; screws and bolts have the head on z = 0..k and
// the shank going down to z = -length.

import type { StdPartKind } from './doc'
import { BATTERY_SIZES, HOLDER_SIZES, batterySpec, holderSpec } from './batteries'
import { HORNS, SERVOS, bracketSpec, hornSpec, servoSpec } from './servos'
import { moduleSizes, moduleSpec } from './modules'
import { ACTUATOR_SIZES, actuatorSpec } from './actuators'

export interface BearingSize {
  d: number
  D: number
  B: number
}

/** Deep-groove ball bearings, ISO 15: bore d, outside D, width B. */
export const BEARINGS: Record<string, BearingSize> = {
  MR85: { d: 5, D: 8, B: 2.5 },
  MR105: { d: 5, D: 10, B: 4 },
  '623': { d: 3, D: 10, B: 4 },
  '624': { d: 4, D: 13, B: 5 },
  '625': { d: 5, D: 16, B: 5 },
  '626': { d: 6, D: 19, B: 6 },
  '608': { d: 8, D: 22, B: 7 },
  '6000': { d: 10, D: 26, B: 8 },
  '6001': { d: 12, D: 28, B: 8 },
  '6002': { d: 15, D: 32, B: 9 },
  '6003': { d: 17, D: 35, B: 10 },
  '6004': { d: 20, D: 42, B: 12 },
  '6200': { d: 10, D: 30, B: 9 },
  '6201': { d: 12, D: 32, B: 10 },
  '6202': { d: 15, D: 35, B: 11 },
  '6203': { d: 17, D: 40, B: 12 },
  '6204': { d: 20, D: 47, B: 14 },
  '6800': { d: 10, D: 19, B: 5 },
  '6801': { d: 12, D: 21, B: 5 },
  '6802': { d: 15, D: 24, B: 5 },
  '6900': { d: 10, D: 22, B: 6 },
  '6901': { d: 12, D: 24, B: 6 },
  // Larger bores for arm joints (SKF / NSK catalogue, ISO 15). The thin
  // 68xx and 69xx series are ISO 18 and 19: SKF calls them 618xx and 619xx
  // (61805 = 6805, same dimensions), see BEARING_ALIASES.
  '6005': { d: 25, D: 47, B: 12 },
  '6006': { d: 30, D: 55, B: 13 },
  '6805': { d: 25, D: 37, B: 7 },
  '6806': { d: 30, D: 42, B: 7 },
  '6807': { d: 35, D: 47, B: 7 },
  '6808': { d: 40, D: 52, B: 7 },
  '6810': { d: 50, D: 65, B: 7 },
  '6812': { d: 60, D: 78, B: 10 },
  '6905': { d: 25, D: 42, B: 9 },
  '6906': { d: 30, D: 47, B: 9 },
}

/** SKF-style names of the thin series: 618xx = 68xx, 619xx = 69xx (same ISO dimensions). */
export const BEARING_ALIASES: Record<string, string> = Object.fromEntries(
  Object.keys(BEARINGS)
    .filter((k) => /^6[89]\d\d$/.test(k))
    .map((k) => [`61${k.slice(1)}`, k]),
)

/**
 * Crossed roller bearings, CRBH (one-piece inner and outer ring, THK / IKO
 * interchangeable dimensions): bore d, outside D, width B, basic load
 * ratings C / C0 (kN), mass (kg). Source: QCB CRBH table
 * (qcbslewingrings.com, precision bearings / CRBH), matching THK CRBH.
 * They take radial, axial and tilting moment loads in one row: one per
 * arm joint instead of a pair of ball bearings.
 */
export const CROSSED_ROLLER: Record<string, BearingSize & { C: number; C0: number; mass: number }> = {
  CRBH208: { d: 20, D: 36, B: 8, C: 2.9, C0: 2.4, mass: 0.04 },
  CRBH258: { d: 25, D: 41, B: 8, C: 3.13, C0: 2.8, mass: 0.05 },
  CRBH3010: { d: 30, D: 55, B: 10, C: 7.6, C0: 8.4, mass: 0.12 },
  CRBH4010: { d: 40, D: 65, B: 10, C: 8.6, C0: 10.6, mass: 0.15 },
  CRBH5013: { d: 50, D: 80, B: 13, C: 17.3, C0: 20.9, mass: 0.29 },
  CRBH6013: { d: 60, D: 90, B: 13, C: 18.8, C0: 24.3, mass: 0.33 },
  CRBH7013: { d: 70, D: 100, B: 13, C: 20.1, C0: 27.7, mass: 0.38 },
  CRBH8016: { d: 80, D: 120, B: 16, C: 32.1, C0: 43.4, mass: 0.74 },
  CRBH9016: { d: 90, D: 130, B: 16, C: 33.1, C0: 46.8, mass: 0.81 },
}

/** Every bearing designation std_part takes (deep groove, the 618/619 aliases and CRBH). */
export const BEARING_SIZES = [...Object.keys(BEARINGS), ...Object.keys(BEARING_ALIASES), ...Object.keys(CROSSED_ROLLER)]

/**
 * Round and square tube for arm links. Aluminium: 6061-T6 drawn tube
 * (E 69 GPa, yield 276 MPa, 2.70 g/cm³; ASM / MatWeb). Carbon fibre:
 * roll-wrapped (0/90 + UD) tube as sold for drones and robots, "CF-OxI" =
 * outside × inside diameter; ≈ 1.55 g/cm³, E ≈ 70 GPa along the tube
 * (roll-wrapped 60-100 GPa, pultruded UD up to 120), no yield: brittle, so
 * the beam strength used is ≈ 400 MPa flexural with a safety factor of 3+.
 */
export interface TubeSize {
  shape: 'round' | 'square'
  /** Outside diameter or side, mm. */
  D: number
  /** Wall, mm. */
  t: number
  material: 'aluminium_6061' | 'carbon_tube'
}

export const TUBES: Record<string, TubeSize> = {
  'AL-20x2': { shape: 'round', D: 20, t: 2, material: 'aluminium_6061' },
  'AL-25x2': { shape: 'round', D: 25, t: 2, material: 'aluminium_6061' },
  'AL-30x2': { shape: 'round', D: 30, t: 2, material: 'aluminium_6061' },
  'AL-40x2': { shape: 'round', D: 40, t: 2, material: 'aluminium_6061' },
  'AL-SQ20x2': { shape: 'square', D: 20, t: 2, material: 'aluminium_6061' },
  'AL-SQ25x2': { shape: 'square', D: 25, t: 2, material: 'aluminium_6061' },
  'AL-SQ30x2': { shape: 'square', D: 30, t: 2, material: 'aluminium_6061' },
  'CF-16x14': { shape: 'round', D: 16, t: 1, material: 'carbon_tube' },
  'CF-20x18': { shape: 'round', D: 20, t: 1, material: 'carbon_tube' },
  'CF-25x23': { shape: 'round', D: 25, t: 1, material: 'carbon_tube' },
  'CF-30x28': { shape: 'round', D: 30, t: 1, material: 'carbon_tube' },
}

/** g/cm³ of the tube materials. */
export const TUBE_DENSITY: Record<TubeSize['material'], number> = { aluminium_6061: 2.7, carbon_tube: 1.55 }

/** Cross-section area of a tube, mm². */
export function tubeArea(t: TubeSize): number {
  const di = t.D - 2 * t.t
  return t.shape === 'round' ? (Math.PI * (t.D * t.D - di * di)) / 4 : t.D * t.D - di * di
}

/**
 * Gas springs (compression gas struts), threaded both ends, by rod / tube
 * diameter. Build length L_ext = 2 × stroke + c (steel body end to end,
 * without the thread studs); compressed = L_ext - stroke. F1 is the force at
 * full extension (what makers order by), it rises to F1 × progression when
 * compressed. Source: Gas Spring World standard gas springs table
 * (gasspringworld.com, "thread both sides": 6/15 2S+33 M6 20-400 N 27 %;
 * 8/18 2S+41 30-750 N 33 %; 10/21 2S+45 M8 50-1200 N; 14/27 2S+51 M8-M10
 * 150-2500 N 52 %), Bansbach 10/22 and 14/28 series (F1 min 150 / 200 N).
 * The 10/22 and 14/28 lengths and progressions are ≈ from the nearest GSW
 * series; a maker's drawing wins. Stock 8/18 springs ship with M6 or M8
 * studs depending on the maker.
 */
export interface GasSpringSeries {
  rod: number
  tube: number
  /** L_ext = 2 S + c, mm. */
  c: number
  thread: number
  /** Thread stud length, mm. */
  stud: number
  stroke: [number, number]
  force: [number, number]
  progression: number
  /** Tube wall, mm (≈, for the mass). */
  wall: number
}

export const GAS_SPRINGS: Record<string, GasSpringSeries> = {
  '6-15': { rod: 6, tube: 15, c: 33, thread: 6, stud: 9, stroke: [10, 150], force: [20, 400], progression: 1.27, wall: 1 },
  '8-18': { rod: 8, tube: 18, c: 41, thread: 8, stud: 12, stroke: [10, 300], force: [30, 750], progression: 1.33, wall: 1 },
  '10-22': { rod: 10, tube: 22, c: 45, thread: 8, stud: 12, stroke: [10, 500], force: [150, 1200], progression: 1.35, wall: 1.2 },
  '14-28': { rod: 14, tube: 28, c: 51, thread: 10, stud: 15, stroke: [10, 500], force: [200, 2500], progression: 1.5, wall: 1.5 },
}

/** Strokes most makers stock, mm. */
export const GAS_SPRING_STROKES = [20, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250, 300, 350, 400, 500]

/** Sample gas spring designations for find_std_parts: any stroke / force in a series' range works. */
export const GAS_SPRING_SIZES = ['GS-6-15-50-100N', 'GS-6-15-80-150N', 'GS-8-18-60-200N', 'GS-8-18-100-300N', 'GS-8-18-150-400N', 'GS-10-22-100-500N', 'GS-10-22-150-800N', 'GS-10-22-200-1000N', 'GS-14-28-150-1200N', 'GS-14-28-250-2000N']

/** Parses "GS-8-18-100-300N" (series rod-tube, stroke mm, F1 N). */
export function gasSpring(size: string): { key: string; series: GasSpringSeries; stroke: number; F1: number; ext: number } {
  const m = /^GS-(\d+)-(\d+)-(\d+)-(\d+)\s*N?$/i.exec(size.trim())
  const series = m ? GAS_SPRINGS[`${m[1]}-${m[2]}`] : undefined
  if (!m || !series) throw new Error(`unknown gas spring "${size}": write GS-<rod>-<tube>-<stroke mm>-<F1 N>N with a series ${Object.keys(GAS_SPRINGS).join(', ')}, e.g. "GS-8-18-100-300N" (counterbalance_plan picks one)`)
  const stroke = Number(m[3])
  const F1 = Number(m[4])
  if (stroke < series.stroke[0] || stroke > series.stroke[1]) throw new Error(`a ${m[1]}/${m[2]} gas spring has a stroke of ${series.stroke[0]}..${series.stroke[1]} mm (got ${stroke}); pick a larger series for a longer stroke`)
  if (F1 < series.force[0] || F1 > series.force[1]) throw new Error(`a ${m[1]}/${m[2]} gas spring comes with F1 ${series.force[0]}..${series.force[1]} N (got ${F1}); use ${F1 > series.force[1] ? 'a larger series or two springs side by side' : 'a smaller series'}`)
  return { key: `${m[1]}-${m[2]}`, series, stroke, F1, ext: 2 * stroke + series.c }
}

/** Linear ball bearings (LMxUU): shaft d, outside D, length L; retaining ring grooves B apart (outer edges), W wide, D1 groove diameter. */
export const LINEAR_BEARINGS: Record<string, { d: number; D: number; L: number; B: number; W: number; D1: number }> = {
  LM6UU: { d: 6, D: 12, L: 19, B: 13.5, W: 1.1, D1: 11.5 },
  LM8UU: { d: 8, D: 15, L: 24, B: 17.5, W: 1.1, D1: 14.3 },
  LM10UU: { d: 10, D: 19, L: 29, B: 22, W: 1.3, D1: 18 },
  LM12UU: { d: 12, D: 21, L: 30, B: 23, W: 1.3, D1: 20 },
}

/**
 * Aluminium T-slot extrusion, simplified: outside w × h (h along Y), slot
 * opening, the lip (wall) in front of the slot, the slot's widest inner
 * width and its depth, the center bore(s), and slots per side.
 */
export interface ExtrusionSize {
  w: number
  h: number
  slot: number
  wall: number
  inner: number
  depth: number
  bore: number
}

export const EXTRUSIONS: Record<string, ExtrusionSize> = {
  '2020': { w: 20, h: 20, slot: 6.2, wall: 1.8, inner: 11, depth: 6.1, bore: 4.2 },
  '2040': { w: 20, h: 40, slot: 6.2, wall: 1.8, inner: 11, depth: 6.1, bore: 4.2 },
  '3030': { w: 30, h: 30, slot: 8.2, wall: 2.2, inner: 16.5, depth: 9, bore: 6.8 },
  '4040': { w: 40, h: 40, slot: 8.2, wall: 4.3, inner: 20, depth: 12.2, bore: 8.4 },
}

/** Metric fasteners by size: thread pitch; nut (ISO 4032) across flats s and height m; washer (ISO 7089) d1, d2, h; socket head (ISO 4762) dk, k, socket s, socket depth t; hex bolt head (ISO 4014) s, k. */
export interface MetricSize {
  d: number
  pitch: number
  nut: { s: number; m: number }
  washer: { d1: number; d2: number; h: number }
  shcs: { dk: number; k: number; s: number; t: number }
  hex: { s: number; k: number }
}

export const METRIC: Record<string, MetricSize> = {
  M2: { d: 2, pitch: 0.4, nut: { s: 4, m: 1.6 }, washer: { d1: 2.2, d2: 5, h: 0.3 }, shcs: { dk: 3.8, k: 2, s: 1.5, t: 1 }, hex: { s: 4, k: 1.4 } },
  'M2.5': { d: 2.5, pitch: 0.45, nut: { s: 5, m: 2 }, washer: { d1: 2.7, d2: 6, h: 0.5 }, shcs: { dk: 4.5, k: 2.5, s: 2, t: 1.1 }, hex: { s: 5, k: 1.7 } },
  M3: { d: 3, pitch: 0.5, nut: { s: 5.5, m: 2.4 }, washer: { d1: 3.2, d2: 7, h: 0.5 }, shcs: { dk: 5.5, k: 3, s: 2.5, t: 1.3 }, hex: { s: 5.5, k: 2 } },
  M4: { d: 4, pitch: 0.7, nut: { s: 7, m: 3.2 }, washer: { d1: 4.3, d2: 9, h: 0.8 }, shcs: { dk: 7, k: 4, s: 3, t: 2 }, hex: { s: 7, k: 2.8 } },
  M5: { d: 5, pitch: 0.8, nut: { s: 8, m: 4.7 }, washer: { d1: 5.3, d2: 10, h: 1 }, shcs: { dk: 8.5, k: 5, s: 4, t: 2.5 }, hex: { s: 8, k: 3.5 } },
  M6: { d: 6, pitch: 1, nut: { s: 10, m: 5.2 }, washer: { d1: 6.4, d2: 12, h: 1.6 }, shcs: { dk: 10, k: 6, s: 5, t: 3 }, hex: { s: 10, k: 4 } },
  M8: { d: 8, pitch: 1.25, nut: { s: 13, m: 6.8 }, washer: { d1: 8.4, d2: 16, h: 1.6 }, shcs: { dk: 13, k: 8, s: 6, t: 4 }, hex: { s: 13, k: 5.3 } },
  M10: { d: 10, pitch: 1.5, nut: { s: 16, m: 8.4 }, washer: { d1: 10.5, d2: 20, h: 2 }, shcs: { dk: 16, k: 10, s: 8, t: 5 }, hex: { s: 16, k: 6.4 } },
  M12: { d: 12, pitch: 1.75, nut: { s: 18, m: 10.8 }, washer: { d1: 13, d2: 24, h: 2.5 }, shcs: { dk: 18, k: 12, s: 10, t: 6 }, hex: { s: 18, k: 7.5 } },
}

export const STD_KINDS: StdPartKind[] = ['bearing', 'linear_bearing', 'extrusion', 'rod', 'nut', 'washer', 'screw', 'bolt', 'standoff', 'servo', 'servo_horn', 'servo_bracket', 'battery', 'battery_holder', 'sbc', 'camera_module', 'imu', 'actuator', 'tube', 'gas_spring']

/** Hex standoffs (brass/aluminium spacers for boards and plates): thread, across flats s, male stud length. */
export const STANDOFFS: Record<string, { d: number; s: number; stud: number }> = {
  M2: { d: 2, s: 4, stud: 3 },
  'M2.5': { d: 2.5, s: 5, stud: 5 },
  M3: { d: 3, s: 5.5, stud: 6 },
}

/** Standoff sizes: "M3" female-female, "M3-MF" male-female. */
export const STANDOFF_SIZES = Object.keys(STANDOFFS).flatMap((s) => [s, `${s}-MF`])

/** A named connector of a standard part, in its natural frame: origin and z (out of the face, or along the axis). */
export interface StdConnector {
  name: string
  origin: [number, number, number]
  z: [number, number, number]
  /** Cylindrical connectors: their radius. */
  radius?: number
  note: string
}

/** A resolved standard part: sizes, what it is called in a BOM, and its connectors. */
export interface StdSpec {
  kind: StdPartKind
  size: string
  designation: string
  dims: Record<string, number>
  connectors: StdConnector[]
  /** Recommended ISO 286 fits (bearings). */
  fit?: { housing: string; shaft: string; note: string }
  /** Servos: datasheet specs (servos.ts). */
  servo?: Record<string, unknown>
  /** Batteries and holders: electrical data (batteries.ts). */
  battery?: Record<string, unknown>
  /** QDD actuators: datasheet torque, current, speed, flange (actuators.ts). */
  actuator?: Record<string, unknown>
  /** Electronics modules (sbc, camera_module, imu): maker data, power, interfaces, holes (modules.ts). */
  module?: Record<string, unknown>
  /** Catalogue mass, g: mass_properties and robot mass use it instead of the solid × density. */
  mass_g?: number
  /** Tubes: the beam_check section and material that match. */
  beam?: { section: Record<string, unknown>; material: string; note: string }
  /** Gas springs: forces and lengths. */
  gas_spring?: Record<string, unknown>
}

const UP: [number, number, number] = [0, 0, 1]
const DOWN: [number, number, number] = [0, 0, -1]

function axial(len: number, r: number, name: string, what: string): StdConnector[] {
  return [
    { name, origin: [0, 0, len / 2], z: UP, radius: r, note: `${what}, at its middle, z along +axis` },
    { name: 'top', origin: [0, 0, len], z: UP, note: 'top face center, z out of it' },
    { name: 'bottom', origin: [0, 0, 0], z: DOWN, note: 'bottom face center, z out of it' },
  ]
}

function sizeList(t: Record<string, unknown>): string {
  return Object.keys(t).join(', ')
}

/** The spec of a standard part; length is needed for extrusion, rod, screw and bolt. Errors list the sizes there are. */
export function stdSpec(kind: StdPartKind, size: string, length?: number): StdSpec {
  const needLength = () => {
    if (length === undefined) throw new Error(`a ${kind} needs length (mm)`)
    if (!(length > 0)) throw new Error(`length must be > 0 (got ${length})`)
    return length
  }
  switch (kind) {
    case 'actuator':
      return actuatorSpec(size)
    case 'servo':
      return servoSpec(size)
    case 'servo_horn':
      return hornSpec(size)
    case 'servo_bracket':
      return bracketSpec(size, length)
    case 'battery':
      return batterySpec(size)
    case 'battery_holder':
      return holderSpec(size)
    case 'sbc':
    case 'camera_module':
    case 'imu':
      return moduleSpec(kind, size)
    case 'tube': {
      const s = Object.keys(TUBES).find((k) => k.toLowerCase() === size.trim().toLowerCase())
      const t = s ? TUBES[s] : undefined
      if (!s || !t) throw new Error(`unknown tube "${size}"; sizes: ${sizeList(TUBES)} (AL = aluminium 6061-T6 outside × wall, AL-SQ square, CF = carbon fibre outside × inside diameter); give length`)
      const L = needLength()
      const mat = t.material === 'aluminium_6061' ? 'aluminium 6061-T6' : 'carbon fibre roll-wrapped'
      const shape = t.shape === 'round' ? `Ø${t.D} × ${t.t}` : `□${t.D} × ${t.t}`
      const A = tubeArea(t)
      return {
        kind,
        size: s,
        designation: `${t.shape === 'round' ? 'Round' : 'Square'} tube ${mat} ${shape} × ${L} mm`,
        dims: { D: t.D, t: t.t, d: t.D - 2 * t.t, length: L, area: Math.round(A * 10) / 10, density: TUBE_DENSITY[t.material] },
        connectors: [
          { name: 'axis', origin: [0, 0, L / 2], z: UP, ...(t.shape === 'round' ? { radius: t.D / 2 } : {}), note: 'tube axis, at the middle of the length, z along +Z (round: the outside cylinder; clamps and bores mate concentric here)' },
          { name: 'end_a', origin: [0, 0, 0], z: DOWN, ...(t.shape === 'round' ? { radius: t.D / 2 } : {}), note: 'end at z = 0, z out of it' },
          { name: 'end_b', origin: [0, 0, L], z: UP, ...(t.shape === 'round' ? { radius: t.D / 2 } : {}), note: 'end at z = length, z out of it' },
          ...(t.shape === 'round' ? [{ name: 'bore', origin: [0, 0, L / 2] as [number, number, number], z: UP, radius: (t.D - 2 * t.t) / 2, note: 'inside diameter axis: an insert or end plug mates concentric here' }] : []),
        ],
        mass_g: Math.round(A * L * TUBE_DENSITY[t.material] * 1e-3 * 10) / 10,
        beam: { section: t.shape === 'round' ? { shape: 'tube', d: t.D, t: t.t } : { shape: 'rect_tube', w: t.D, h: t.D, t: t.t }, material: t.material, note: t.material === 'carbon_tube' ? 'brittle: keep min_safety ≥ 3; clamps and bonded inserts, never drilled cross holes near the ends' : '6061-T6; clamped joints and drilled holes lower it: check them with fea' },
      }
    }
    case 'gas_spring': {
      const g = gasSpring(size)
      const s = g.series
      const comp = g.ext - g.stroke
      const L = length ?? g.ext
      if (!(L >= comp - 1e-6 && L <= g.ext + 1e-6)) throw new Error(`length ${L} is the installed length between the steel ends and must be ${comp}..${g.ext} mm (compressed..extended) for ${size}`)
      const body = comp - 5
      const steel = 7.85e-3
      const mass = 1.15 * steel * ((Math.PI * (s.tube ** 2 - (s.tube - 2 * s.wall) ** 2)) / 4 * body + (Math.PI * s.rod ** 2) / 4 * (g.stroke + 10) + 2 * (Math.PI * s.thread ** 2) / 4 * s.stud)
      const key = `GS-${g.key}-${g.stroke}-${g.F1}N`
      return {
        kind,
        size: key,
        designation: `Gas spring ${s.rod}/${s.tube}, stroke ${g.stroke}, ${g.ext} mm extended, F1 ${g.F1} N, M${s.thread} both ends`,
        dims: { rod: s.rod, tube: s.tube, stroke: g.stroke, extended: g.ext, compressed: comp, length: L, body, F1: g.F1, F2: Math.round(g.F1 * s.progression), progression: s.progression, thread: s.thread, stud: s.stud },
        connectors: [
          { name: 'end_a', origin: [0, 0, 0], z: DOWN, radius: s.thread / 2, note: 'tube end (thread stud goes on down), z out of it: a ball socket or eye on the fixed part' },
          { name: 'end_b', origin: [0, 0, L], z: UP, radius: s.thread / 2, note: 'rod end at the installed length, z out of it' },
          { name: 'axis', origin: [0, 0, L / 2], z: UP, radius: s.tube / 2, note: 'spring axis, end_a toward end_b' },
        ],
        mass_g: Math.round(mass),
        gas_spring: { F1_N: g.F1, F2_N: Math.round(g.F1 * s.progression), stroke_mm: g.stroke, extended_mm: g.ext, compressed_mm: comp, note: 'F1 at full extension, F2 compressed; force drops ≈ 0.3 %/°C colder; mount rod down so the seal stays wet' },
      }
    }
    case 'bearing': {
      const key = size.toUpperCase().replace(/[\s-]/g, '')
      const cr = CROSSED_ROLLER[key]
      if (cr) {
        return {
          kind,
          size: key,
          designation: `Crossed roller bearing ${key.replace(/^CRBH/, 'CRBH ')} (${cr.d}×${cr.D}×${cr.B})`,
          dims: { d: cr.d, D: cr.D, B: cr.B, C_kN: cr.C, C0_kN: cr.C0 },
          connectors: [...axial(cr.B, cr.d / 2, 'bore', 'bore axis'), { name: 'outer', origin: [0, 0, cr.B / 2], z: UP, radius: cr.D / 2, note: 'outside diameter axis, at its middle' }],
          fit: { housing: 'H7', shaft: 'h5 / g5 (rotating outer ring: housing G7)', note: 'THK CRBH: inner ring rotating, shaft h5 and housing H7; clamp both rings axially (a flange or retainer plate on each ring); printed housings: bore +0.1..0.2 mm and a metal clamp ring' },
          mass_g: cr.mass * 1000,
        }
      }
      const alias = BEARING_ALIASES[key]
      const b = BEARINGS[alias ?? key] ?? BEARINGS[size]
      if (!b) throw new Error(`unknown bearing "${size}"; sizes: ${BEARING_SIZES.join(', ')} (find_std_parts kind "bearing" with shaft: <d> lists them by bore)`)
      return {
        kind,
        size,
        designation: `Deep groove ball bearing ${size}${alias ? ` (= ${alias})` : ''} (${b.d}×${b.D}×${b.B})`,
        dims: { d: b.d, D: b.D, B: b.B },
        connectors: [...axial(b.B, b.d / 2, 'bore', 'bore axis'), { name: 'outer', origin: [0, 0, b.B / 2], z: UP, radius: b.D / 2, note: 'outside diameter axis, at its middle' }],
        fit: { housing: 'H7', shaft: 'k6', note: 'rotating inner ring, normal load: shaft k6 (j6 light load), housing H7 (J7 to locate axially); printed housings: bore +0.1..0.2 mm' },
      }
    }
    case 'linear_bearing': {
      const b = LINEAR_BEARINGS[size.toUpperCase()]
      if (!b) throw new Error(`unknown linear bearing "${size}"; sizes: ${sizeList(LINEAR_BEARINGS)}`)
      return {
        kind,
        size,
        designation: `Linear ball bearing ${size.toUpperCase()} (${b.d}×${b.D}×${b.L})`,
        dims: { d: b.d, D: b.D, L: b.L },
        connectors: [...axial(b.L, b.d / 2, 'bore', 'bore axis'), { name: 'outer', origin: [0, 0, b.L / 2], z: UP, radius: b.D / 2, note: 'outside diameter axis, at its middle' }],
        fit: { housing: 'H7', shaft: 'g6 / h6 (hardened rod)', note: 'housing H7 (J7 for no play); printed: bore +0.1..0.2 mm' },
      }
    }
    case 'extrusion': {
      const e = EXTRUSIONS[size]
      if (!e) throw new Error(`unknown extrusion "${size}"; sizes: ${sizeList(EXTRUSIONS)}`)
      const L = needLength()
      return {
        kind,
        size,
        designation: `Aluminium T-slot extrusion ${size} × ${L} mm`,
        dims: { w: e.w, h: e.h, length: L, slot: e.slot, bore: e.bore },
        connectors: [
          { name: 'axis', origin: [0, 0, L / 2], z: UP, note: 'profile center, at the middle of the length, z along +Z' },
          { name: 'start', origin: [0, 0, 0], z: DOWN, note: 'end face at z = 0, z out of it' },
          { name: 'end', origin: [0, 0, L], z: UP, note: 'end face at z = length, z out of it' },
          { name: 'side_x', origin: [e.w / 2, 0, L / 2], z: [1, 0, 0], note: '+X side face (a slot side), middle of the length' },
          { name: 'side_y', origin: [0, e.h / 2, L / 2], z: [0, 1, 0], note: '+Y side face, middle of the length' },
        ],
      }
    }
    case 'rod': {
      const d = Number(size)
      if (!(d > 0)) throw new Error(`a rod's size is its diameter in mm, e.g. "8" (got "${size}")`)
      const L = needLength()
      return {
        kind,
        size,
        designation: `Smooth rod Ø${d} × ${L} mm`,
        dims: { d, length: L },
        connectors: [
          { name: 'axis', origin: [0, 0, L / 2], z: UP, radius: d / 2, note: 'axis, at the middle, z along +Z' },
          { name: 'start', origin: [0, 0, 0], z: DOWN, radius: d / 2, note: 'end at z = 0, z out of it' },
          { name: 'end', origin: [0, 0, L], z: UP, radius: d / 2, note: 'end at z = length, z out of it' },
        ],
      }
    }
    case 'standoff': {
      const m = /^(M[0-9.]+)(-MF|-FF)?$/i.exec(size.trim())
      const st = m ? STANDOFFS[m[1].toUpperCase()] : undefined
      if (!m || !st) throw new Error(`unknown standoff "${size}"; sizes: ${STANDOFF_SIZES.join(', ')} ("M3" female-female, "M3-MF" male-female with the male stud down); give length (the hex body)`)
      const L = needLength()
      const t = m[1].toUpperCase()
      const male = (m[2] ?? '').toUpperCase() === '-MF'
      const s = male ? `${t}-MF` : t
      return {
        kind,
        size: s,
        designation: male ? `Hex standoff ${t}×${L}+${st.stud} male-female` : `Hex standoff ${t}×${L} female-female`,
        dims: { d: st.d, s: st.s, length: L, ...(male ? { stud: st.stud } : {}) },
        connectors: [
          { name: 'axis', origin: [0, 0, L / 2], z: UP, radius: st.d / 2, note: 'thread axis, at the middle of the hex body, z along +Z' },
          { name: 'bottom', origin: [0, 0, 0], z: DOWN, note: male ? 'bottom of the hex body (the male stud goes on down from here), z out of it: fasten it on the plate face over the hole' : 'bottom face center (female thread), z out of it: fasten it on a face over a hole' },
          { name: 'top', origin: [0, 0, L], z: UP, note: 'top face center (female thread), z out of it: the board or plate sits here' },
          ...(male ? [{ name: 'stud_tip', origin: [0, 0, -st.stud] as [number, number, number], z: DOWN, radius: st.d / 2, note: 'end of the male stud, z out of it' }] : []),
        ],
      }
    }
    case 'nut':
    case 'washer':
    case 'screw':
    case 'bolt': {
      const m = METRIC[size.toUpperCase()]
      if (!m) throw new Error(`unknown size "${size}" for a ${kind}; sizes: ${sizeList(METRIC)}`)
      const s = size.toUpperCase()
      if (kind === 'nut') return { kind, size: s, designation: `Hex nut ISO 4032 ${s}`, dims: { d: m.d, s: m.nut.s, m: m.nut.m, pitch: m.pitch }, connectors: axial(m.nut.m, m.d / 2, 'bore', 'thread axis') }
      if (kind === 'washer') return { kind, size: s, designation: `Plain washer ISO 7089 ${s}`, dims: { d1: m.washer.d1, d2: m.washer.d2, h: m.washer.h }, connectors: axial(m.washer.h, m.washer.d1 / 2, 'bore', 'hole axis') }
      const L = needLength()
      const k = kind === 'screw' ? m.shcs.k : m.hex.k
      return {
        kind,
        size: s,
        designation: kind === 'screw' ? `Socket head cap screw ISO 4762 ${s}×${L}` : `Hex bolt ISO 4014 ${s}×${L}`,
        dims: kind === 'screw' ? { d: m.d, length: L, dk: m.shcs.dk, k, socket: m.shcs.s, pitch: m.pitch } : { d: m.d, length: L, s: m.hex.s, k, pitch: m.pitch },
        connectors: [
          { name: 'head_seat', origin: [0, 0, 0], z: DOWN, radius: m.d / 2, note: 'under the head on the axis, z along the shank: fasten it to a face (or a hole end) the screw goes into' },
          { name: 'head_top', origin: [0, 0, k], z: UP, note: 'top of the head, z out of it' },
          { name: 'shank', origin: [0, 0, -L / 2], z: UP, radius: m.d / 2, note: 'shank axis, at its middle, z toward the head' },
          { name: 'tip', origin: [0, 0, -L], z: DOWN, radius: m.d / 2, note: 'end of the shank, z out of it' },
        ],
      }
    }
  }
}

/** Thread diameter and coarse pitch by metric size. */
export const METRIC_SIZES: Record<string, { d: number; pitch: number }> = METRIC

/** Every catalogue entry of a kind (rods, extrusions, screws, bolts with a sample length of the caller's choice). */
export function stdCatalog(kind?: StdPartKind, length = 20): StdSpec[] {
  const kinds = kind ? [kind] : STD_KINDS
  const out: StdSpec[] = []
  for (const k of kinds) {
    const sizes = k === 'tube' ? Object.keys(TUBES) : k === 'gas_spring' ? GAS_SPRING_SIZES : k === 'actuator' ? ACTUATOR_SIZES : k === 'servo' || k === 'servo_bracket' ? Object.keys(SERVOS) : k === 'servo_horn' ? Object.keys(HORNS) : k === 'battery' ? BATTERY_SIZES : k === 'battery_holder' ? HOLDER_SIZES : k === 'sbc' || k === 'camera_module' || k === 'imu' ? moduleSizes(k) : k === 'bearing' ? [...Object.keys(BEARINGS), ...Object.keys(CROSSED_ROLLER)] : k === 'linear_bearing' ? Object.keys(LINEAR_BEARINGS) : k === 'extrusion' ? Object.keys(EXTRUSIONS) : k === 'standoff' ? STANDOFF_SIZES : k === 'rod' ? ['3', '4', '5', '6', '8', '10', '12', '15', '16', '20'] : Object.keys(METRIC)
    for (const s of sizes) out.push(stdSpec(k, s, k === 'servo_bracket' || k === 'gas_spring' ? undefined : length))
  }
  return out
}
