// Standard parts with catalogue dimensions: deep-groove ball bearings
// (ISO 15), linear ball bearings (LMxUU), aluminium T-slot extrusion,
// smooth rods, hex nuts (ISO 4032), plain washers (ISO 7089), socket head
// cap screws (ISO 4762) and hex bolts (ISO 4014). Values are nominal;
// threads are not modelled (a plain shank at the nominal diameter).
//
// Natural frames (before axis / placement), all on the Z axis:
// bearings, nuts, washers, rods and extrusion stand on z = 0 and reach up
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

export const STD_KINDS: StdPartKind[] = ['bearing', 'linear_bearing', 'extrusion', 'rod', 'nut', 'washer', 'screw', 'bolt', 'standoff', 'servo', 'servo_horn', 'servo_bracket', 'battery', 'battery_holder', 'sbc', 'camera_module', 'imu', 'actuator']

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
    case 'bearing': {
      const b = BEARINGS[size.toUpperCase()] ?? BEARINGS[size]
      if (!b) throw new Error(`unknown bearing "${size}"; sizes: ${sizeList(BEARINGS)} (find_std_parts kind "bearing" with shaft: <d> lists them by bore)`)
      return {
        kind,
        size,
        designation: `Deep groove ball bearing ${size} (${b.d}×${b.D}×${b.B})`,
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

/** Every catalogue entry of a kind (rods, extrusions, screws, bolts with a sample length of the caller's choice). */
export function stdCatalog(kind?: StdPartKind, length = 20): StdSpec[] {
  const kinds = kind ? [kind] : STD_KINDS
  const out: StdSpec[] = []
  for (const k of kinds) {
    const sizes = k === 'actuator' ? ACTUATOR_SIZES : k === 'servo' || k === 'servo_bracket' ? Object.keys(SERVOS) : k === 'servo_horn' ? Object.keys(HORNS) : k === 'battery' ? BATTERY_SIZES : k === 'battery_holder' ? HOLDER_SIZES : k === 'sbc' || k === 'camera_module' || k === 'imu' ? moduleSizes(k) : k === 'bearing' ? Object.keys(BEARINGS) : k === 'linear_bearing' ? Object.keys(LINEAR_BEARINGS) : k === 'extrusion' ? Object.keys(EXTRUSIONS) : k === 'standoff' ? STANDOFF_SIZES : k === 'rod' ? ['3', '4', '5', '6', '8', '10', '12', '15', '16', '20'] : Object.keys(METRIC)
    for (const s of sizes) out.push(stdSpec(k, s, k === 'servo_bracket' ? undefined : length))
  }
  return out
}
