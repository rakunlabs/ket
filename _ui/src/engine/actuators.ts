// Quasi-direct-drive (QDD) BLDC actuators as standard parts: a pancake
// outrunner + low-ratio planetary + FOC driver + encoder in one housing
// (CubeMars AK, Steadywin GIM, MyActuator RMD-X, Unitree GO, the MIT Mini
// Cheetah module), with datasheet torque, current, speed and mass, and a
// simple torque-speed model for sizing arms and legs (arm.ts).
//
// Natural frame: the output axis is Z through the origin; the mounting
// (stator / back) face lies on z = 0, the output flange face at z = L.
// The cable / connector stub leaves the back toward +X.
//
// Sources (checked 2026-12):
// [CM] CubeMars product pages and catalogue — cubemars.com/product/ak70-10-kv100-robotic-actuator.html,
//      .../ak60-6-v1-1-kv80-robotic-actuator.html, .../ak80-9-kv100-robotic-actuator.html,
//      .../ak10-9-v2-0-kv100-robotic-actuator.html, cubemars.com/images/file/20260205/cubemars-product-catalog.pdf;
//      AK70-10 2D drawing cubemars.com/data/cms/202602/ak70-10-robotic-actuator-2d-drawing.pdf;
//      AK80-9 V3 2D drawing .../ak80-9-v3-0-robotic-actuator-2d-drawing.pdf;
//      model comparison table openelab.io/blogs/deep-dive/cubemars-ak-series-motors-their-compatibility-with-rlink-v2-0-amp-v3-0
// [SW] Steadywin — steadywin.cn/en/pd.jsp?id=133 (GIM8108-8), steadywin.cn/en/pd.jsp?id=116 (GIM6010-8);
//      GIM8108-8 installation drawing (8-M3 on Ø92, 6-M3 on Ø25, Ø20.4 pilot) download.s21i.co99.net/14180476/0/0/ABUIABA9GAAg-fH5xQYo8Kn63AI.pdf
// [MA] MyActuator X-series manual V1.1 files.seeedstudio.com/products/Myactuator/User_Manual_X_Series_Products_V1.1.pdf;
//      RMD-X V3 catalogue brushless.a2v.fr/doc/myactuator/catalogue-rmd-x.pdf (X8-20)
// [UT] Unitree GO-M8010-6 — unitree.com/go1/motor ; support.unitree.com/home/en/Motor_SDK_Dev_Guide
// [MC] B. Katz, A Low Cost Modular Actuator for Dynamic Robots, MIT S.M. 2018 — hdl.handle.net/1721.1/118671
// Drivers: moteus github.com/mjbots/moteus ; ODrive S1 docs.odriverobotics.com/v/latest/hardware/s1-datasheet.html
//
// ≈ marks values not published by the maker (estimated from drawings,
// distributors or the other figures). Prices are ≈ list prices with the
// integrated driver, USD, and change often.

import type { StdConnector, StdSpec } from './stdparts'

export interface BoltCircle {
  /** Pitch circle diameter, mm. */
  pcd: number
  n: number
  screw: string
  /** Thread depth, mm. */
  depth: number
  /** Centering pilot (recess / spigot) diameter on that face, mm. */
  pilot?: number
  /** Not taken from a maker drawing: measure before machining. */
  approx?: boolean
}

export interface ActuatorData {
  maker: string
  /** Gear ratio (motor turns per output turn). */
  ratio: number
  /** Nominal bus voltage the speed figures belong to, and the allowed range. */
  volts: number
  volts_range: [number, number]
  /** Continuous (rated, thermal) and peak output torque, N·m. */
  rated_nm: number
  peak_nm: number
  /** Motor (phase / q-axis) current at rated and peak torque, A. */
  rated_a: number
  peak_a: number
  /** No-load output speed at `volts`, rpm. */
  noload_rpm: number
  /** Phase-to-phase winding resistance, Ω (copper loss), where published. */
  r_ll?: number
  /** Rotor inertia, g·cm² (motor side; reflected × ratio²), where published. */
  rotor_gcm2?: number
  /** Back-drive torque at the output, N·m, where published. */
  back_drive_nm?: number
  backlash_arcmin?: number
  /** Mass with the driver, g. */
  mass: number
  /** Housing diameter and length (with driver), mm. */
  D: number
  L: number
  encoder: string
  bus: string
  driver: string
  output: BoltCircle
  mount: BoltCircle
  price_usd?: number
  source: string
  notes: string
}

export const ACTUATORS: Record<string, ActuatorData> = {
  'AK40-10': {
    maker: 'CubeMars',
    ratio: 10,
    volts: 24,
    volts_range: [18, 28],
    rated_nm: 1.3,
    peak_nm: 4.1,
    rated_a: 2.7,
    peak_a: 7.3,
    noload_rpm: 435,
    mass: 200,
    D: 53,
    L: 37,
    encoder: '14-bit magnetic (motor side)',
    bus: 'CAN 1 Mbps (servo / MIT mode), UART',
    driver: 'integrated',
    output: { pcd: 20, n: 4, screw: 'M2.5', depth: 4, approx: true },
    mount: { pcd: 45, n: 4, screw: 'M2.5', depth: 4, approx: true },
    price_usd: 230,
    source: '[CM] comparison table',
    notes: 'Wrist / gripper class. Bolt circles ≈ (not checked against a drawing).',
  },
  'AK45-10': {
    maker: 'CubeMars',
    ratio: 10,
    volts: 24,
    volts_range: [18, 28],
    rated_nm: 2.5,
    peak_nm: 7,
    rated_a: 2.1,
    peak_a: 5,
    noload_rpm: 180,
    mass: 260,
    D: 53,
    L: 43,
    encoder: '14-bit magnetic',
    bus: 'CAN 1 Mbps (servo / MIT mode), UART',
    driver: 'integrated',
    output: { pcd: 20, n: 4, screw: 'M2.5', depth: 4, approx: true },
    mount: { pcd: 45, n: 4, screw: 'M2.5', depth: 4, approx: true },
    price_usd: 260,
    source: '[CM] comparison table',
    notes: 'Wrist class, slow (180 rpm). Bolt circles ≈.',
  },
  'AK60-6': {
    maker: 'CubeMars (V1.1 KV80)',
    ratio: 6,
    volts: 24,
    volts_range: [18, 28],
    rated_nm: 3,
    peak_nm: 9,
    rated_a: 3.8,
    peak_a: 13.1,
    noload_rpm: 320,
    r_ll: 0.605,
    rotor_gcm2: 243.5,
    back_drive_nm: 0.2,
    backlash_arcmin: 33,
    mass: 368,
    D: 79,
    L: 39.5,
    encoder: '14-bit magnetic (motor side)',
    bus: 'CAN 1 Mbps (servo / MIT mode), UART',
    driver: 'integrated',
    output: { pcd: 24, n: 6, screw: 'M3', depth: 5, pilot: 18, approx: true },
    mount: { pcd: 72, n: 8, screw: 'M3', depth: 4, approx: true },
    price_usd: 299,
    source: '[CM] AK60-6 V1.1 KV80 page ($298.90)',
    notes: 'KV140 version: same torque, 560 rpm no-load, 22.7 A peak. Backlash 0.55° in the table (0.2° in the feature graphic). Bolt circles ≈.',
  },
  'AK70-10': {
    maker: 'CubeMars (KV100)',
    ratio: 10,
    volts: 48,
    volts_range: [18, 52],
    rated_nm: 8.3,
    peak_nm: 24.8,
    rated_a: 7.2,
    peak_a: 23.2,
    noload_rpm: 480,
    r_ll: 0.272,
    rotor_gcm2: 414,
    back_drive_nm: 0.48,
    backlash_arcmin: 12,
    mass: 621,
    D: 89,
    L: 50.25,
    encoder: '14-bit magnetic (motor side)',
    bus: 'CAN 1 Mbps (servo / MIT mode), UART',
    driver: 'integrated',
    output: { pcd: 25, n: 6, screw: 'M3', depth: 7, pilot: 20 },
    mount: { pcd: 83, n: 8, screw: 'M3', depth: 3.5 },
    price_usd: 390,
    source: '[CM] AK70-10 KV100 page and 2D drawing (6-M3×7 on Ø25, Ø20 pilot; 8-M3 on Ø83)',
    notes: '240 rpm no-load at 24 V. Mass 621 g on the maker page, 521 g at some sellers. Crossed-roller output bearing (C 2000 N).',
  },
  'AK80-9': {
    maker: 'CubeMars (KV100)',
    ratio: 9,
    volts: 48,
    volts_range: [18, 52],
    rated_nm: 9,
    peak_nm: 18,
    rated_a: 10.3,
    peak_a: 22.3,
    noload_rpm: 533,
    r_ll: 0.17,
    rotor_gcm2: 607,
    back_drive_nm: 0.51,
    backlash_arcmin: 11,
    mass: 485,
    D: 98,
    L: 38.5,
    encoder: '14-bit magnetic (motor side)',
    bus: 'CAN 1 Mbps (servo / MIT mode), UART',
    driver: 'integrated',
    output: { pcd: 28, n: 6, screw: 'M4', depth: 5, approx: true },
    mount: { pcd: 85, n: 8, screw: 'M3', depth: 5 },
    price_usd: 480,
    source: '[CM] AK80-9 KV100 page ($479.90); bolt circles from the AK80-9 V3 drawing (8-M3 on Ø85, 6-M4 on Ø28)',
    notes: 'V3.0: 22 N·m peak, 12 A rated, 570 rpm, 490 g. The output circle is from the V3 drawing (≈ for the classic).',
  },
  'AK10-9': {
    maker: 'CubeMars (V2.0 KV60)',
    ratio: 9,
    volts: 48,
    volts_range: [18, 52],
    rated_nm: 18,
    peak_nm: 48,
    rated_a: 10.6,
    peak_a: 29.8,
    noload_rpm: 320,
    r_ll: 0.195,
    rotor_gcm2: 1002,
    back_drive_nm: 0.8,
    backlash_arcmin: 20,
    mass: 960,
    D: 98,
    L: 61.7,
    encoder: 'dual: 14-bit motor side + 15-bit output',
    bus: 'CAN 1 Mbps (servo / MIT mode), UART',
    driver: 'integrated',
    output: { pcd: 40, n: 8, screw: 'M4', depth: 6, approx: true },
    mount: { pcd: 85, n: 8, screw: 'M3', depth: 5, approx: true },
    price_usd: 700,
    source: '[CM] AK10-9 V2.0 page, comparison table (KV60: 18/48 N·m, 10.6/29.8 A, 160/320 rpm at 24/48 V)',
    notes: 'KV100: 15/38 N·m by the table (18/48 on the page), 533 rpm. Bolt circles ≈.',
  },
  'AK80-64': {
    maker: 'CubeMars (KV80)',
    ratio: 64,
    volts: 48,
    volts_range: [18, 52],
    rated_nm: 48,
    peak_nm: 120,
    rated_a: 7,
    peak_a: 19,
    noload_rpm: 75,
    mass: 850,
    D: 98,
    L: 61.9,
    encoder: '14-bit magnetic',
    bus: 'CAN 1 Mbps (servo / MIT mode), UART',
    driver: 'integrated',
    output: { pcd: 40, n: 8, screw: 'M4', depth: 6, approx: true },
    mount: { pcd: 85, n: 8, screw: 'M3', depth: 5, approx: true },
    price_usd: 700,
    source: '[CM] comparison table (64:1, 48/120 N·m, 7/19 A, 37/75 rpm at 24/48 V, 850 g)',
    notes: 'Two-stage planetary: not backdrivable in practice; for arm shoulders where speed is low. Bolt circles ≈.',
  },
  'GIM6010-8': {
    maker: 'Steadywin (GDS68 driver, 24 V winding)',
    ratio: 8,
    volts: 24,
    volts_range: [12, 56],
    rated_nm: 5,
    peak_nm: 11,
    rated_a: 10.5,
    peak_a: 23.4,
    noload_rpm: 420,
    r_ll: 0.44,
    backlash_arcmin: 15,
    mass: 388,
    D: 80,
    L: 40,
    encoder: '16-bit on the driver; optional second (output) encoder',
    bus: 'CAN (MIT-style and own protocol)',
    driver: 'integrated GDS68 (or GDZ468: CAN + RS485)',
    output: { pcd: 25, n: 6, screw: 'M3', depth: 5, pilot: 20, approx: true },
    mount: { pcd: 72, n: 8, screw: 'M3', depth: 5, approx: true },
    price_usd: 110,
    source: '[SW] GIM6010-8 table (Ø80 × 29.5 without, × 40 with driver; 370 / 388 g)',
    notes: '48 V winding: 4.6/17.9 N·m, 280 rpm. Very low price; check the driver firmware and encoder calibration. Bolt circles ≈.',
  },
  'GIM8108-8': {
    maker: 'Steadywin (GDS68 driver, 48 V)',
    ratio: 8,
    volts: 48,
    volts_range: [12, 56],
    rated_nm: 7.5,
    peak_nm: 22,
    rated_a: 7,
    peak_a: 22,
    noload_rpm: 320,
    r_ll: 0.67,
    backlash_arcmin: 15,
    mass: 396,
    D: 92,
    L: 55,
    encoder: '16-bit on the driver; optional second (output) encoder',
    bus: 'CAN (GDZ468 driver: CAN + RS485)',
    driver: 'integrated GDS68',
    output: { pcd: 25, n: 6, screw: 'M3', depth: 5, pilot: 20.4 },
    mount: { pcd: 92, n: 8, screw: 'M3', depth: 6 },
    price_usd: 150,
    source: '[SW] GIM8108-8 table and installation drawing (Ø92 × 44 without, × 55 with driver; flange Ø97; 8-M3×6 on Ø92; 6-M3×5 on Ø25, Ø20.4 pilot, 3 × Ø4 dowels)',
    notes: '24 V (GDZ468): 6.6/18.3 N·m, 308 rpm max. The mounting flange is Ø97 (the body Ø92 is modelled). Max axial 225 N, radial 900 N.',
  },
  'RMD-X4-P12': {
    maker: 'MyActuator (RMD-X4-P12.5-10, V4)',
    ratio: 12.6,
    volts: 24,
    volts_range: [12, 32],
    rated_nm: 4,
    peak_nm: 10,
    rated_a: 7.8,
    peak_a: 19.5,
    noload_rpm: 317,
    r_ll: 0.32,
    backlash_arcmin: 10,
    mass: 260,
    D: 56,
    L: 46,
    encoder: 'dual 17/18-bit absolute',
    bus: 'CAN 1 Mbps or EtherCAT',
    driver: 'integrated',
    output: { pcd: 22, n: 6, screw: 'M2.5', depth: 4, approx: true },
    mount: { pcd: 48, n: 6, screw: 'M2.5', depth: 4, approx: true },
    price_usd: 300,
    source: '[MA] X-series manual V1.1 table',
    notes: 'Wrist class with dual absolute encoders (no homing). Housing size and bolt circles ≈.',
  },
  'RMD-X4-P36': {
    maker: 'MyActuator (RMD-X4-P36-36, V4)',
    ratio: 36,
    volts: 24,
    volts_range: [12, 32],
    rated_nm: 10.5,
    peak_nm: 34,
    rated_a: 6.1,
    peak_a: 21.5,
    noload_rpm: 111,
    r_ll: 0.35,
    backlash_arcmin: 10,
    mass: 360,
    D: 56,
    L: 56,
    encoder: 'dual 17/18-bit absolute',
    bus: 'CAN 1 Mbps or EtherCAT',
    driver: 'integrated',
    output: { pcd: 22, n: 6, screw: 'M2.5', depth: 4, approx: true },
    mount: { pcd: 48, n: 6, screw: 'M2.5', depth: 4, approx: true },
    price_usd: 350,
    source: '[MA] X-series manual V1.1 table',
    notes: '36:1 two-stage: high torque for its mass (elbow / wrist pitch of a small arm), barely backdrivable. Housing size and bolt circles ≈.',
  },
  'RMD-X6-P20': {
    maker: 'MyActuator (RMD-X6-P20-60, V4)',
    ratio: 19.6,
    volts: 48,
    volts_range: [24, 52],
    rated_nm: 20,
    peak_nm: 60,
    rated_a: 9.5,
    peak_a: 29.1,
    noload_rpm: 176,
    r_ll: 0.41,
    backlash_arcmin: 10,
    mass: 820,
    D: 76,
    L: 66,
    encoder: 'dual 17/18-bit absolute',
    bus: 'CAN 1 Mbps or EtherCAT',
    driver: 'integrated',
    output: { pcd: 36, n: 8, screw: 'M3', depth: 5, approx: true },
    mount: { pcd: 66, n: 8, screw: 'M3', depth: 5, approx: true },
    price_usd: 500,
    source: '[MA] X-series manual V1.1 table',
    notes: 'Elbow / small-shoulder class. Housing size and bolt circles ≈.',
  },
  'RMD-X8-P6': {
    maker: 'MyActuator (RMD-X8-P6-20, V3; was X8-Pro-H 1:6)',
    ratio: 6,
    volts: 48,
    volts_range: [24, 52],
    rated_nm: 10,
    peak_nm: 20,
    rated_a: 5.2,
    peak_a: 10.5,
    noload_rpm: 240,
    back_drive_nm: 0.4,
    backlash_arcmin: 10,
    mass: 780,
    D: 98,
    L: 51,
    encoder: '16-bit input + 14-bit output',
    bus: 'CAN 1 Mbps or RS485',
    driver: 'integrated',
    output: { pcd: 40, n: 8, screw: 'M3', depth: 5, approx: true },
    mount: { pcd: 88, n: 8, screw: 'M3', depth: 5, approx: true },
    price_usd: 450,
    source: '[MA] RMD-X V3 catalogue (rated 190 rpm; no-load ≈)',
    notes: 'No-load speed ≈ (rated 190 rpm at 48 V). Housing size and bolt circles ≈.',
  },
  'RMD-X8-P20': {
    maker: 'MyActuator (RMD-X8-P20-120, V4)',
    ratio: 19.6,
    volts: 48,
    volts_range: [24, 52],
    rated_nm: 43,
    peak_nm: 120,
    rated_a: 17.6,
    peak_a: 43.8,
    noload_rpm: 158,
    r_ll: 0.18,
    backlash_arcmin: 10,
    mass: 1400,
    D: 98,
    L: 72,
    encoder: 'dual 17-bit absolute',
    bus: 'CAN 1 Mbps or EtherCAT',
    driver: 'integrated',
    output: { pcd: 50, n: 8, screw: 'M4', depth: 6, approx: true },
    mount: { pcd: 88, n: 8, screw: 'M4', depth: 6, approx: true },
    price_usd: 800,
    source: '[MA] X-series manual V1.1 table; myactuator.us RMD-X8-P20-120',
    notes: 'Shoulder class for ≈ 3-5 kg arms. Housing size and bolt circles ≈.',
  },
  'GO-M8010-6': {
    maker: 'Unitree',
    ratio: 6.33,
    volts: 24,
    volts_range: [12, 30],
    rated_nm: 7.5,
    peak_nm: 23.7,
    rated_a: 12,
    peak_a: 40,
    noload_rpm: 286,
    mass: 530,
    D: 96.5,
    L: 42.3,
    encoder: '15-bit motor side',
    bus: 'RS485 4 Mbps (not CAN), up to 15 per bus',
    driver: 'integrated',
    output: { pcd: 40, n: 6, screw: 'M3', depth: 5, approx: true },
    mount: { pcd: 86, n: 6, screw: 'M3', depth: 5, approx: true },
    price_usd: 200,
    source: '[UT] 23.7 N·m max, 30 rad/s at 24 V, 0.639 N·m/A, 40 A, 530 g, 96.5 × 92.5 × 42.3',
    notes: 'Unitree publishes no rated torque: 7.5 N·m and 12 A are ≈ (a third of peak). Bolt circles ≈.',
  },
  MiniCheetah: {
    maker: 'MIT Mini Cheetah module (open design; HT-03 clones)',
    ratio: 6,
    volts: 24,
    volts_range: [12, 30],
    rated_nm: 6.9,
    peak_nm: 17,
    rated_a: 12.6,
    peak_a: 31,
    noload_rpm: 382,
    backlash_arcmin: 17,
    mass: 480,
    D: 96,
    L: 40,
    encoder: 'AS5047P 14-bit (motor side)',
    bus: 'CAN 1 Mbps (MIT mode: p, v, kp, kd, τ_ff)',
    driver: 'integrated (bgkatz 3phase_integrated)',
    output: { pcd: 30, n: 6, screw: 'M3', depth: 5, approx: true },
    mount: { pcd: 86, n: 6, screw: 'M3', depth: 5, approx: true },
    price_usd: 300,
    source: '[MC] Table 2.2: 480 g, Ø96 × 40, 17 / 6.9 N·m, 40 rad/s at 24 V; continuous current 12.6 A (Table 4.1)',
    notes: 'Price is the BOM; HT-03 clones ≈ 610 g. Peak current ≈ from Kt 0.09 × 6. Bolt circles ≈.',
  },
}

export const ACTUATOR_SIZES = Object.keys(ACTUATORS)

const r2 = (v: number) => Math.round(v * 100) / 100

export function actuatorKey(name: string): string | undefined {
  return ACTUATOR_SIZES.find((k) => k.toLowerCase() === name.trim().toLowerCase())
}

export function actuatorData(name: string): ActuatorData {
  const k = actuatorKey(name)
  if (!k) throw new Error(`unknown actuator "${name}"; actuators: ${ACTUATOR_SIZES.join(', ')} (find_std_parts kind "actuator" with min_torque / volts picks one)`)
  return ACTUATORS[k]
}

/** Output torque per motor ampere, N·m/A (peak torque over peak current). */
export function ktOut(a: ActuatorData): number {
  return a.peak_nm / a.peak_a
}

/** No-load output speed at a bus voltage, rad/s (back-EMF scales with voltage). */
export function noloadRadS(a: ActuatorData, volts = a.volts): number {
  return ((a.noload_rpm * volts) / a.volts) * ((2 * Math.PI) / 60)
}

/**
 * Peak torque available at an output speed (rad/s) and bus voltage: the
 * current limit up to half the no-load speed, then falling linearly to zero
 * at no-load (voltage limit). ≈ model; makers' T-N curves are steeper at
 * low voltage and flatter with field weakening.
 */
export function peakTorqueAt(a: ActuatorData, omega: number, volts = a.volts): number {
  const w0 = noloadRadS(a, volts)
  const w = Math.abs(omega)
  if (w <= w0 / 2) return a.peak_nm
  if (w >= w0) return 0
  return a.peak_nm * ((w0 - w) / (w0 / 2))
}

/** Motor current for an output torque, A. */
export function currentFor(a: ActuatorData, torque: number): number {
  return Math.abs(torque) / ktOut(a)
}

/** Copper loss at an output torque, W (≈ 0.75 · I² · R_ll for FOC; undefined without R). */
export function copperLoss(a: ActuatorData, torque: number): number | undefined {
  if (a.r_ll === undefined) return undefined
  const i = currentFor(a, torque)
  return 0.75 * i * i * a.r_ll
}

/** Reflected rotor inertia at the output, kg·m² (where published). */
export function reflectedInertia(a: ActuatorData): number | undefined {
  return a.rotor_gcm2 === undefined ? undefined : a.rotor_gcm2 * 1e-7 * a.ratio * a.ratio
}

export function actuatorSummary(name: string, volts?: number): Record<string, unknown> {
  const a = actuatorData(name)
  const v = volts ?? a.volts
  return {
    maker: a.maker,
    ratio: a.ratio,
    volts: a.volts,
    volts_range: a.volts_range,
    rated_nm: a.rated_nm,
    peak_nm: a.peak_nm,
    rated_a: a.rated_a,
    peak_a: a.peak_a,
    kt_out_nm_per_a: r2(ktOut(a)),
    noload_rpm: a.noload_rpm,
    ...(volts !== undefined && volts !== a.volts ? { noload_rpm_at: { volts: v, rpm: Math.round((a.noload_rpm * v) / a.volts) } } : {}),
    torque_density_nm_per_kg: r2(a.peak_nm / (a.mass / 1000)),
    mass_g: a.mass,
    ...(a.r_ll !== undefined ? { r_phase_to_phase_ohm: a.r_ll } : {}),
    ...(a.back_drive_nm !== undefined ? { back_drive_nm: a.back_drive_nm } : {}),
    ...(a.backlash_arcmin !== undefined ? { backlash_arcmin: a.backlash_arcmin } : {}),
    backdrivable: a.ratio <= 10 ? 'yes (QDD, ≤ 10:1)' : a.ratio <= 20 ? 'partly (stiff by hand)' : 'no (two-stage, high ratio)',
    encoder: a.encoder,
    bus: a.bus,
    driver: a.driver,
    output_flange: `${a.output.n}-${a.output.screw} × ${a.output.depth} on Ø${a.output.pcd}${a.output.pilot ? `, Ø${a.output.pilot} pilot` : ''}${a.output.approx ? ' (≈: measure)' : ''}`,
    mount_face: `${a.mount.n}-${a.mount.screw} × ${a.mount.depth} on Ø${a.mount.pcd}${a.mount.approx ? ' (≈: measure)' : ''}`,
    ...(a.price_usd !== undefined ? { price_usd: a.price_usd } : {}),
    thermal: `rated ${a.rated_nm} N·m is the continuous (thermal) limit; peak ${a.peak_nm} N·m only for seconds (watch the winding temperature)`,
    source: a.source,
    notes: a.notes,
  }
}

const UP: [number, number, number] = [0, 0, 1]
const DOWN: [number, number, number] = [0, 0, -1]

/** The spec of an actuator std_part. */
export function actuatorSpec(size: string): StdSpec {
  const key = actuatorKey(size)
  const a = actuatorData(size)
  const conns: StdConnector[] = [
    { name: 'output', origin: [0, 0, a.L], z: UP, radius: (a.output.pilot ?? a.output.pcd * 0.8) / 2, note: 'output flange face on the axis, z out of it: a revolute mate of the next link goes here (bolt it to the output bolt circle)' },
    { name: 'mount', origin: [0, 0, 0], z: DOWN, note: 'back (stator / mounting) face on the axis, z out of it: fasten it to the link or bracket that holds the actuator (mount bolt circle)' },
    { name: 'axis', origin: [0, 0, a.L / 2], z: UP, radius: a.D / 2, note: 'the output axis at the middle of the housing, z toward the output' },
    { name: 'side', origin: [a.D / 2, 0, a.L / 2], z: [1, 0, 0], note: 'housing side at +X (where the cable leaves), middle of the length' },
    { name: 'output_hole', origin: [a.output.pcd / 2, 0, a.L], z: UP, radius: METRIC_D(a.output.screw) / 2, note: `first ${a.output.screw} hole of the output circle (the others every ${r2(360 / a.output.n)}°)` },
    { name: 'mount_hole', origin: [a.mount.pcd / 2, 0, 0], z: DOWN, radius: METRIC_D(a.mount.screw) / 2, note: `first ${a.mount.screw} hole of the mount circle (the others every ${r2(360 / a.mount.n)}°)` },
  ]
  return {
    kind: 'actuator',
    size: key!,
    designation: `QDD actuator ${key} (${a.maker}, ${a.ratio}:1, ${a.rated_nm}/${a.peak_nm} N·m, ${a.volts} V)`,
    dims: { D: a.D, L: a.L, ratio: a.ratio, rated_nm: a.rated_nm, peak_nm: a.peak_nm, mass: a.mass, output_pcd: a.output.pcd, output_n: a.output.n, mount_pcd: a.mount.pcd, mount_n: a.mount.n },
    connectors: conns,
    actuator: actuatorSummary(key!),
    mass_g: a.mass,
  }
}

function METRIC_D(screw: string): number {
  return Number(screw.replace(/^M/i, '')) || 3
}

/** Bolt-circle hole positions (x, y) in the actuator's frame. */
export function boltCircle(b: BoltCircle): [number, number][] {
  return Array.from({ length: b.n }, (_, i) => {
    const t = (2 * Math.PI * i) / b.n
    return [(b.pcd / 2) * Math.cos(t), (b.pcd / 2) * Math.sin(t)]
  })
}

export function screwDiameter(screw: string): number {
  return METRIC_D(screw)
}
