// Servos for robots as standard parts: hobby PWM servos (SG90, MG90S,
// MG996R, DS3218, CLS6336HV) and serial bus servos (Feetech STS3215,
// Hiwonder LX-16A, Dynamixel XL430 / XL330), with their datasheet specs
// (handbook robotics §2.2; ≈ marks values that vary by batch or source),
// servo horns and a U-bracket that wraps a servo for the next joint.
//
// Natural frame of a servo: the output axis is the Z axis through the
// origin, the case stands on z = 0 and the output end of the case points
// to +X; the spline (or the bus servo's horn hub) tops out at z = top.
// Horn: hub on z = 0, the disc / arm up to z = t. U-bracket: its hinge
// axis is Z through the origin; the horn-side arm's inner face is at z = 0
// (it sits on the horn), the other arm below at z = -gap, the web joining
// them at x = reach (toward +X) with the next joint mounted on its outside.

import type { StdConnector, StdSpec } from './stdparts'

const UP: [number, number, number] = [0, 0, 1]
const DOWN: [number, number, number] = [0, 0, -1]

/** Stall torque at a supply voltage, kg·cm. */
export interface TorquePoint {
  v: number
  kgcm: number
}

export interface ServoData {
  maker: string
  control: 'pwm' | 'bus_ttl'
  /** Supply range, V. */
  volts: [number, number]
  /** Stall torque by voltage (datasheet), kg·cm. */
  stall: TorquePoint[]
  /** Rated (continuous) torque where the maker gives one, kg·cm, and its voltage. */
  rated?: TorquePoint
  /** No-load speed, s per 60°, by voltage. */
  speed: { v: number; s60: number }[]
  /** Stall current, A, by voltage (≈ where the datasheet gives none). */
  stall_current: { v: number; a: number }[]
  mass: number
  /** Travel, degrees (360 = full turn in position mode). */
  range: number
  spline: string
  /** Which horn family fits (servo_horn sizes). */
  horn: 'micro' | '25T' | 'XL430' | 'XL330'
  /** Case: length along X, width along Y, height of the case (z = 0..H), and where the output tops out. */
  L: number
  W: number
  H: number
  top: number
  /** Output axis from the output end of the case, mm. */
  axis_from_end: number
  /** Mounting tabs (PWM servos): bottom of the tabs above the case bottom, thickness, overall length, hole spacing along X and across Y (0: one hole per tab), hole diameter, screw. */
  tabs?: { z: number; t: number; L: number; hole_x: number; hole_y: number; d: number; screw: string }
  /** Bus servos: threaded holes in the case bottom (centred), spacing along X and Y, screw. */
  bottom_holes?: { x: number; y: number; d: number; screw: string }
  notes: string
}

const KG = 0.0980665 // N·m per kg·cm

/** Servos by designation (handbook robotics §2.2). */
export const SERVOS: Record<string, ServoData> = {
  SG90: {
    maker: 'TowerPro',
    control: 'pwm',
    volts: [4.8, 6],
    stall: [{ v: 4.8, kgcm: 1.8 }, { v: 6, kgcm: 2.2 }],
    speed: [{ v: 4.8, s60: 0.1 }],
    stall_current: [{ v: 4.8, a: 0.8 }],
    mass: 9,
    range: 180,
    spline: '21T on most units, some batches 20T, Ø≈4.8 (measure)',
    horn: 'micro',
    L: 22.2,
    W: 11.8,
    H: 22.7,
    top: 31,
    axis_from_end: 5.9,
    tabs: { z: 15.9, t: 2.5, L: 32.2, hole_x: 27.7, hole_y: 0, d: 2, screw: 'M2' },
    notes: 'Nylon gears, strip under shock; 2.2 kg·cm at 6 V and stall current 0.36-0.8 A are ≈ (units vary). M2 horn screw.',
  },
  MG90S: {
    maker: 'TowerPro',
    control: 'pwm',
    volts: [4.8, 6],
    stall: [{ v: 4.8, kgcm: 1.8 }, { v: 6, kgcm: 2.2 }],
    speed: [{ v: 4.8, s60: 0.1 }, { v: 6, s60: 0.08 }],
    stall_current: [{ v: 4.8, a: 0.75 }, { v: 6, a: 0.86 }],
    mass: 13.4,
    range: 180,
    spline: '20T reported, batches differ (measure)',
    horn: 'micro',
    L: 22.8,
    W: 12.2,
    H: 22.5,
    top: 28.5,
    axis_from_end: 6,
    tabs: { z: 15.9, t: 2.5, L: 32.5, hole_x: 28, hole_y: 0, d: 2, screw: 'M2' },
    notes: 'Metal gears, SG90 footprint. Case height and tab height ≈.',
  },
  MG996R: {
    maker: 'TowerPro',
    control: 'pwm',
    volts: [4.8, 7.2],
    stall: [{ v: 4.8, kgcm: 9.4 }, { v: 6, kgcm: 11 }],
    speed: [{ v: 4.8, s60: 0.17 }, { v: 6, s60: 0.14 }],
    stall_current: [{ v: 6, a: 2.5 }],
    mass: 55,
    range: 180,
    spline: '25T',
    horn: '25T',
    L: 40.7,
    W: 19.7,
    H: 37.2,
    top: 42.9,
    axis_from_end: 10,
    tabs: { z: 26.6, t: 2.5, L: 53.6, hole_x: 49.5, hole_y: 10, d: 4, screw: 'M3' },
    notes: 'Stall current ≈ 1.4-2.5 A by source; many clones are weaker. Tab height ≈.',
  },
  DS3218: {
    maker: 'DSServo / Miuzei',
    control: 'pwm',
    volts: [4.8, 6.8],
    stall: [{ v: 5, kgcm: 18 }, { v: 6.8, kgcm: 21.5 }],
    speed: [{ v: 5, s60: 0.16 }, { v: 6.8, s60: 0.14 }],
    stall_current: [{ v: 5, a: 1.8 }, { v: 6.8, a: 2.2 }],
    mass: 60,
    range: 270,
    spline: '25T',
    horn: '25T',
    L: 40,
    W: 20,
    H: 35,
    top: 40.5,
    axis_from_end: 10,
    tabs: { z: 26, t: 2.5, L: 54.5, hole_x: 49.5, hole_y: 10, d: 4, screw: 'M3' },
    notes: '180° and 270° versions; IP66. Case, tabs and mass ≈.',
  },
  CLS6336HV: {
    maker: 'JX',
    control: 'pwm',
    volts: [6, 8.4],
    stall: [{ v: 6, kgcm: 27.8 }, { v: 7.4, kgcm: 35.6 }],
    speed: [{ v: 6, s60: 0.14 }, { v: 7.4, s60: 0.11 }],
    stall_current: [{ v: 7.4, a: 3.5 }],
    mass: 63,
    range: 180,
    spline: '25T',
    horn: '25T',
    L: 40.5,
    W: 20.2,
    H: 34.5,
    top: 40,
    axis_from_end: 10,
    tabs: { z: 26, t: 2.5, L: 54.5, hole_x: 49.5, hole_y: 10, d: 4, screw: 'M3' },
    notes: 'Stanford Pupper servo; 1520 µs centre, up to 330 Hz. Stall current ≈ 3-4 A (not published); tabs ≈.',
  },
  STS3215: {
    maker: 'Feetech (C001, 7.4 V)',
    control: 'bus_ttl',
    volts: [6, 7.4],
    stall: [{ v: 6, kgcm: 16.5 }, { v: 7.4, kgcm: 19.5 }],
    rated: { v: 6, kgcm: 6.5 },
    speed: [{ v: 7.4, s60: 0.192 }],
    stall_current: [{ v: 6, a: 2 }, { v: 7.4, a: 2.5 }],
    mass: 55,
    range: 360,
    spline: '25T, M3×6 horn screw',
    horn: '25T',
    L: 45.2,
    W: 24.7,
    H: 32,
    top: 35,
    axis_from_end: 12,
    bottom_holes: { x: 20, y: 16, d: 2.5, screw: 'M2' },
    notes: '12-bit magnetic encoder, backlash ≤ 0.5°, TTL bus 1 Mbps default, ID 0-253. Idler horn on the back. Case height under the horn and bottom holes ≈.',
  },
  STS3215_12V: {
    maker: 'Feetech (C018, 12 V)',
    control: 'bus_ttl',
    volts: [12, 12],
    stall: [{ v: 12, kgcm: 30 }],
    rated: { v: 12, kgcm: 10 },
    speed: [{ v: 12, s60: 0.222 }],
    stall_current: [{ v: 12, a: 2.7 }],
    mass: 55,
    range: 360,
    spline: '25T, M3×6 horn screw',
    horn: '25T',
    L: 45.2,
    W: 24.7,
    H: 32,
    top: 35,
    axis_from_end: 12,
    bottom_holes: { x: 20, y: 16, d: 2.5, screw: 'M2' },
    notes: 'Same case as STS3215, 345:1 gearing. Case height under the horn and bottom holes ≈.',
  },
  'LX-16A': {
    maker: 'Hiwonder',
    control: 'bus_ttl',
    volts: [6, 8.4],
    stall: [{ v: 6, kgcm: 17 }, { v: 7.4, kgcm: 19.5 }],
    speed: [{ v: 7.4, s60: 0.19 }],
    stall_current: [{ v: 7.4, a: 1.5 }],
    mass: 54,
    range: 240,
    spline: '25T (≈)',
    horn: '25T',
    L: 45.2,
    W: 24.7,
    H: 33,
    top: 36.3,
    axis_from_end: 12,
    bottom_holes: { x: 20, y: 16, d: 2.5, screw: 'M2' },
    notes: 'Pot feedback, 115200 baud bus, position 0-1000 over 240°. 7.4 V torque ≈19.5-20, stall current ≈1.1-1.9 A.',
  },
  'XL430-W250': {
    maker: 'Robotis Dynamixel',
    control: 'bus_ttl',
    volts: [6.5, 12],
    stall: [{ v: 9, kgcm: 1.0 / KG }, { v: 11.1, kgcm: 1.4 / KG }, { v: 12, kgcm: 1.5 / KG }],
    speed: [{ v: 9, s60: 10 / 47 }, { v: 11.1, s60: 10 / 57 }, { v: 12, s60: 10 / 61 }],
    stall_current: [{ v: 9, a: 1.0 }, { v: 11.1, a: 1.3 }, { v: 12, a: 1.4 }],
    mass: 57.2,
    range: 360,
    spline: 'Robotis horn (screw pattern)',
    horn: 'XL430',
    L: 46.5,
    W: 28.5,
    H: 34,
    top: 34,
    axis_from_end: 11.3,
    bottom_holes: { x: 24, y: 20, d: 2.5, screw: 'M2.5' },
    notes: '258.5:1, 4096 pulse/rev, 9600 bps-4.5 Mbps TTL multidrop, Protocol 2.0, plastic gears; 11.1 V recommended. Axis position and bottom holes ≈.',
  },
  // ROBOTIS e-Manual docs.robotis.com xm430-w350: 28.5 × 46.5 × 34, 82 g,
  // 353.5:1, stall 3.8 / 4.1 / 4.8 N·m at 11.1 / 12 / 14.8 V (2.1 / 2.3 / 2.7 A),
  // no load 43 / 46 rpm at 11.1 / 12 V (≈ 57 at 14.8 V).
  'XM430-W350': {
    maker: 'Robotis Dynamixel',
    control: 'bus_ttl',
    volts: [10, 14.8],
    stall: [{ v: 11.1, kgcm: 3.8 / KG }, { v: 12, kgcm: 4.1 / KG }, { v: 14.8, kgcm: 4.8 / KG }],
    speed: [{ v: 11.1, s60: 10 / 43 }, { v: 12, s60: 10 / 46 }, { v: 14.8, s60: 10 / 57 }],
    stall_current: [{ v: 11.1, a: 2.1 }, { v: 12, a: 2.3 }, { v: 14.8, a: 2.7 }],
    mass: 82,
    range: 360,
    spline: 'Robotis horn (screw pattern)',
    horn: 'XL430',
    L: 46.5,
    W: 28.5,
    H: 34,
    top: 34,
    axis_from_end: 11.3,
    bottom_holes: { x: 24, y: 20, d: 2.5, screw: 'M2.5' },
    notes: 'Metal gears, coreless motor, contactless absolute encoder, current-based torque control (current sensing gives a usable force estimate), Protocol 2.0 TTL (-T) or RS-485 (-R). Same envelope as the XL430 (shares its frames); the standard Koch / ALOHA-class wrist and shoulder servo. Axis position and bottom holes ≈.',
  },
  'XL330-M288': {
    maker: 'Robotis Dynamixel',
    control: 'bus_ttl',
    volts: [3.7, 6],
    stall: [{ v: 3.7, kgcm: 0.42 / KG }, { v: 5, kgcm: 0.52 / KG }, { v: 6, kgcm: 0.6 / KG }],
    speed: [{ v: 5, s60: 10 / 103 }],
    stall_current: [{ v: 5, a: 1.47 }],
    mass: 18,
    range: 360,
    spline: 'Robotis horn',
    horn: 'XL330',
    L: 34,
    W: 20,
    H: 26,
    top: 26,
    axis_from_end: 8.5,
    bottom_holes: { x: 16, y: 12, d: 2, screw: 'M2' },
    notes: 'For grippers, hands, small arms; 5 V recommended. Axis position and bottom holes ≈.',
  },
}

/** Horns: round disc or single arm; D disc diameter or arm length (axis to tip), t thickness, hub diameter, hole circle and screw for bolting a link on. */
export interface HornData {
  shape: 'round' | 'arm'
  family: ServoData['horn']
  D: number
  t: number
  hub: number
  hole_circle: number
  holes: number
  hole_d: number
  /** Arm horns: width at the tip. */
  w?: number
}

export const HORNS: Record<string, HornData> = {
  round_micro: { shape: 'round', family: 'micro', D: 20, t: 1.6, hub: 7, hole_circle: 14, holes: 4, hole_d: 1.2 },
  arm_micro: { shape: 'arm', family: 'micro', D: 16, t: 1.6, hub: 7, hole_circle: 0, holes: 4, hole_d: 1.2, w: 4 },
  round_25T: { shape: 'round', family: '25T', D: 25, t: 3, hub: 10, hole_circle: 18, holes: 4, hole_d: 3.2 },
  arm_25T: { shape: 'arm', family: '25T', D: 35, t: 3, hub: 10, hole_circle: 0, holes: 4, hole_d: 3.2, w: 8 },
  round_XL430: { shape: 'round', family: 'XL430', D: 24, t: 2, hub: 10, hole_circle: 16, holes: 8, hole_d: 2.6 },
  round_XL330: { shape: 'round', family: 'XL330', D: 16, t: 1.5, hub: 6, hole_circle: 12, holes: 4, hole_d: 2.2 },
}

/** The round horn that fits a servo (brackets are sized with it). */
export function hornFor(s: ServoData): string {
  return `round_${s.horn}`
}

/** Linear between datasheet points, flat beyond them. */
function interp<T>(pts: T[], v: number, x: (p: T) => number, y: (p: T) => number): number {
  const ps = [...pts].sort((a, b) => x(a) - x(b))
  if (v <= x(ps[0])) return y(ps[0])
  if (v >= x(ps[ps.length - 1])) return y(ps[ps.length - 1])
  for (let i = 1; i < ps.length; i++) {
    if (v <= x(ps[i])) {
      const f = (v - x(ps[i - 1])) / (x(ps[i]) - x(ps[i - 1]))
      return y(ps[i - 1]) + f * (y(ps[i]) - y(ps[i - 1]))
    }
  }
  return y(ps[ps.length - 1])
}

const r2 = (v: number) => Math.round(v * 100) / 100

/** Stall torque (kg·cm and N·m) at a supply voltage (default: the highest datasheet point); notes when the voltage is outside the datasheet points. */
export function servoTorque(name: string, volts?: number): { volts: number; stall_kgcm: number; stall_nm: number; rated_kgcm?: number; note?: string } {
  const s = servoData(name)
  const pts = s.stall
  const v = volts ?? Math.max(...pts.map((p) => p.v))
  const kgcm = interp(pts, v, (p) => p.v, (p) => p.kgcm)
  const lo = Math.min(...pts.map((p) => p.v))
  const hi = Math.max(...pts.map((p) => p.v))
  const note = v < s.volts[0] || v > s.volts[1] ? `${v} V is outside the ${name}'s supply range ${s.volts[0]}-${s.volts[1]} V` : v < lo || v > hi ? `datasheet torque is given at ${lo}-${hi} V; the nearest point is used` : undefined
  return { volts: v, stall_kgcm: r2(kgcm), stall_nm: Math.round(kgcm * KG * 1000) / 1000, ...(s.rated ? { rated_kgcm: s.rated.kgcm } : {}), ...(note ? { note } : {}) }
}

export function servoData(name: string): ServoData {
  const key = Object.keys(SERVOS).find((k) => k.toLowerCase() === name.toLowerCase())
  if (!key) throw new Error(`unknown servo "${name}"; servos: ${Object.keys(SERVOS).join(', ')} (find_std_parts kind "servo", min_torque: <kg·cm> picks one)`)
  return SERVOS[key]
}

export function servoKey(name: string): string {
  return Object.keys(SERVOS).find((k) => k.toLowerCase() === name.toLowerCase()) ?? name
}

/** Bracket sizes for a servo: inner gap between the arms, arm width, plate thickness, reach (axis to the web's inner face). */
export function bracketDims(s: ServoData, reach?: number) {
  const horn = HORNS[hornFor(s)]
  const t = s.L < 30 ? 2 : 3
  // The horn-side arm sits on the horn; the other arm clears the case bottom by 0.5 mm.
  const gap = s.top + horn.t + 0.5
  // The web clears the short end of the case, and the mounting tabs that stick out past it, when the bracket turns.
  const tabEnd = s.tabs ? s.axis_from_end - s.L / 2 + s.tabs.L / 2 : 0
  const shortEnd = Math.hypot(Math.max(s.axis_from_end, tabEnd), s.W / 2)
  const minReach = shortEnd + 1.5
  const r = reach ?? Math.ceil(minReach * 2) / 2
  return { gap: r2(gap), w: r2(Math.max(s.W, horn.D + 4)), t, reach: r2(r), min_reach: r2(minReach), horn }
}

const servoConnectors = (s: ServoData): StdConnector[] => {
  const cx = s.axis_from_end - s.L / 2
  const out: StdConnector[] = [
    { name: 'output', origin: [0, 0, s.top], z: UP, radius: 2.5, note: 'output axis at the spline (horn hub) top, z out of the servo: a revolute mate of a horn or bracket goes here' },
    { name: 'idler', origin: [0, 0, 0], z: DOWN, note: 'the output axis on the case bottom, z out of it: the idler horn of a bus servo, or where a PWM servo needs a coaxial pivot (bearing in the bracket arm)' },
    { name: 'top', origin: [cx, 0, s.H], z: UP, note: 'case top face center' },
    { name: 'bottom', origin: [cx, 0, 0], z: DOWN, note: 'case bottom face center' },
    { name: 'end_output', origin: [s.axis_from_end, 0, s.H / 2], z: [1, 0, 0], note: 'case end face nearest the output (+X)' },
    { name: 'end_back', origin: [s.axis_from_end - s.L, 0, s.H / 2], z: [-1, 0, 0], note: 'case end face away from the output (-X), where the cable leaves' },
    { name: 'side', origin: [cx, s.W / 2, s.H / 2], z: [0, 1, 0], note: 'case side face +Y' },
    { name: 'side_neg', origin: [cx, -s.W / 2, s.H / 2], z: [0, -1, 0], note: 'case side face -Y' },
  ]
  if (s.tabs) {
    out.push(
      { name: 'mount', origin: [cx, 0, s.tabs.z], z: DOWN, note: `underside of the mounting tabs at the case center, z down: fasten it to the top face of a plate with a ${r2(s.L + 0.6)} × ${r2(s.W + 0.6)} mm cutout` },
      { name: 'tab_output', origin: [cx + s.tabs.hole_x / 2, 0, s.tabs.z], z: DOWN, note: `tab underside on the output end, between its ${s.tabs.screw} holes` },
      { name: 'tab_back', origin: [cx - s.tabs.hole_x / 2, 0, s.tabs.z], z: DOWN, note: `tab underside on the back end, between its ${s.tabs.screw} holes` },
      { name: 'tabs_back', origin: [cx - s.tabs.L / 2, 0, s.H / 2], z: [-1, 0, 0], note: 'the back end of the tabs (they stick out past the case end): fasten the servo against a bracket web or a plate here; end_back would push the tabs into it' },
    )
  }
  return out
}

/** The spec of a servo std_part. */
export function servoSpec(size: string): StdSpec {
  const key = servoKey(size)
  const s = servoData(size)
  const dims: Record<string, number> = { L: s.L, W: s.W, H: s.H, top: s.top, axis_from_end: s.axis_from_end, mass: s.mass, range: s.range }
  if (s.tabs) Object.assign(dims, { tab_z: s.tabs.z, tab_t: s.tabs.t, tab_L: s.tabs.L, hole_x: s.tabs.hole_x, hole_y: s.tabs.hole_y, hole_d: s.tabs.d })
  const t = servoTorque(key)
  return {
    kind: 'servo',
    size: key,
    designation: `Servo ${key} (${s.maker}, ${s.control === 'pwm' ? 'PWM' : 'serial bus'}, ${t.stall_kgcm} kg·cm @ ${t.volts} V)`,
    dims,
    connectors: servoConnectors(s),
    servo: {
      maker: s.maker,
      control: s.control,
      volts: s.volts,
      stall_kgcm: s.stall,
      stall_nm: s.stall.map((p) => ({ v: p.v, nm: Math.round(p.kgcm * KG * 1000) / 1000 })),
      ...(s.rated ? { rated_kgcm: s.rated } : {}),
      speed_s60: s.speed,
      stall_current_a: s.stall_current,
      mass_g: s.mass,
      range_deg: s.range,
      spline: s.spline,
      horn: hornFor(s),
      ...(s.tabs ? { mount: `tabs: ${s.tabs.screw}, holes ${s.tabs.hole_x}${s.tabs.hole_y ? ` × ${s.tabs.hole_y}` : ''} mm apart` } : {}),
      ...(s.bottom_holes ? { mount: `case: ${s.bottom_holes.screw} holes in the bottom (≈ ${s.bottom_holes.x} × ${s.bottom_holes.y}) and the idler horn on the back` } : {}),
      notes: s.notes,
    },
  }
}

export function hornSpec(size: string): StdSpec {
  const h = HORNS[size]
  if (!h) throw new Error(`unknown servo horn "${size}"; horns: ${Object.keys(HORNS).join(', ')} (round_<family> / arm_<family>; the family is in the servo's spec: micro for SG90/MG90S, 25T for MG996R/DS3218/CLS6336HV/STS3215/LX-16A)`)
  const conns: StdConnector[] = [
    { name: 'hub', origin: [0, 0, 0], z: UP, radius: h.hub / 2, note: 'hub underside on the axis, z along the axis away from the servo: revolute (or concentric) onto the servo\'s output' },
    { name: 'top', origin: [0, 0, h.t], z: UP, note: 'top face on the axis: fasten a bracket or link to it' },
  ]
  if (h.shape === 'arm') conns.push({ name: 'tip', origin: [h.D - h.w! / 2, 0, h.t], z: UP, note: 'top of the arm at its last hole (+X)' })
  return {
    kind: 'servo_horn',
    size,
    designation: `Servo horn ${size} (${h.shape}, ${h.family}${h.shape === 'round' ? `, Ø${h.D}` : `, ${h.D} mm arm`})`,
    dims: { D: h.D, t: h.t, hub: h.hub, hole_circle: h.hole_circle, holes: h.holes, hole_d: h.hole_d, ...(h.w ? { w: h.w } : {}) },
    connectors: conns,
  }
}

/** A U-bracket sized for a servo; length overrides the reach (axis to the web's inner face). */
export function bracketSpec(size: string, length?: number): StdSpec {
  const key = servoKey(size)
  const s = servoData(size)
  const b = bracketDims(s, length)
  if (length !== undefined && length < b.min_reach) throw new Error(`servo_bracket ${key}: length ${length} mm is too short; the web must clear the case end, so length ≥ ${b.min_reach} mm`)
  return {
    kind: 'servo_bracket',
    size: key,
    designation: `U-bracket for ${key} (reach ${b.reach} mm, gap ${b.gap} mm)`,
    dims: { gap: b.gap, w: b.w, t: b.t, reach: b.reach, min_reach: b.min_reach },
    connectors: [
      { name: 'horn', origin: [0, 0, 0], z: DOWN, note: 'inner face of the horn-side arm on the axis, z toward the servo: fasten it onto the horn\'s "top"' },
      { name: 'axis', origin: [0, 0, 0], z: UP, radius: 1.5, note: 'the hinge axis at the horn-side arm, pointing away from the servo like the servo\'s "output": a revolute mate onto the servo\'s output (offset = horn thickness) turns the bracket about it' },
      { name: 'pivot', origin: [0, 0, -b.gap], z: UP, note: 'inner face of the pivot arm on the axis: a bearing or the servo\'s idler goes here' },
      { name: 'end', origin: [b.reach + b.t, 0, -b.gap / 2], z: [1, 0, 0], note: 'outside of the web, centered: the next servo (its "bottom" or "mount") or a link fastens here' },
      { name: 'end_axis', origin: [b.reach + b.t, 0, -b.gap / 2], z: UP, note: 'same point as end, z along the hinge axis (for parts that keep the hinge direction)' },
    ],
  }
}
