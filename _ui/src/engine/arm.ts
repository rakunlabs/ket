// Arm sizing (arm_plan): a serial arm stretched out horizontally (the worst
// gravity pose for every pitch joint) with the payload at the tip. For each
// joint, from the wrist to the base, it sums the static gravity torque of
// everything further out (links, actuators, gripper, payload), adds the
// torque to accelerate that mass at the TCP acceleration, applies the safety
// factors and picks the lightest catalogue actuator (actuators.ts) whose
// rated torque, peak torque at the needed speed and bus voltage fit. Distal
// actuators are chosen first because their mass loads the proximal joints.
// Pure: no I/O, no kernel. Rigid-body, planar, quasi-static; not a
// replacement for a full dynamics model or a test on the real arm.

import { ACTUATORS, type ActuatorData, actuatorData, actuatorKey, copperLoss, ktOut, noloadRadS, peakTorqueAt } from './actuators'

const G = 9.81

export type ArmJointKind = 'yaw' | 'pitch' | 'roll'

export interface ArmPlanInput {
  dof?: number
  /** Shoulder→elbow, elbow→wrist centre, wrist centre→TCP, m. */
  links?: { upper?: number; forearm?: number; tool?: number }
  /** Horizontal reach from the shoulder axis to the TCP, m (splits into equal upper arm and forearm when links are not given). */
  reach?: number
  payload_kg: number
  gripper_kg?: number
  /** Sideways offset of the payload from the roll axes, m (loads the roll joints). */
  payload_offset?: number
  tcp_speed?: number
  tcp_accel?: number
  /** Link structure mass per metre, kg/m (tube + clamps), unless link_masses gives them. */
  link_kg_per_m?: number
  link_masses?: { upper?: number; forearm?: number }
  /** Actuator per joint name (e.g. { shoulder: "AK10-9" }); the rest are picked. */
  actuators?: Record<string, string>
  volts?: number
  /** Continuous: rated ≥ static × this (default 1.3). Peak: peak ≥ (static + dynamic) × this (default 1.5). */
  sf_continuous?: number
  sf_peak?: number
  /** Share of the shoulder's static gravity torque taken by a spring / gas spring (0..0.9). */
  counterbalance?: number
  /** The elbow actuator sits at the shoulder and drives the elbow by belt / linkage. */
  elbow_drive?: 'at_elbow' | 'at_shoulder'
  /** Only actuators with ratio ≤ 10 (backdrivable QDD). */
  qdd_only?: boolean
  /** Extra reduction after the actuator per joint (timing belt, cycloidal stage), e.g. { shoulder: 3 }: torque × ratio × efficiency, speed ÷ ratio. */
  reduction?: Record<string, number>
  /** Efficiency of those stages (default 0.9: one timing-belt stage). */
  reduction_efficiency?: number
}

/** An actuator behind an extra stage of ratio k and efficiency eta, as one actuator at the joint. */
export function staged(a: ActuatorData, k: number, eta: number): ActuatorData {
  if (k === 1) return a
  return { ...a, ratio: a.ratio * k, rated_nm: a.rated_nm * k * eta, peak_nm: a.peak_nm * k * eta, noload_rpm: a.noload_rpm / k, ...(a.back_drive_nm !== undefined ? { back_drive_nm: a.back_drive_nm * k } : {}) }
}

interface J {
  name: string
  kind: ArmJointKind
  /** Where its actuator sits (m from the shoulder axis along the stretched arm). */
  at: number
  /** Where its axis is. */
  axis: number
}

const r = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d

export function armLayout(dof: number, L1: number, L2: number): J[] {
  const w = L1 + L2
  const all: Record<number, J[]> = {
    4: [
      { name: 'base_yaw', kind: 'yaw', at: 0, axis: 0 },
      { name: 'shoulder', kind: 'pitch', at: 0, axis: 0 },
      { name: 'elbow', kind: 'pitch', at: L1, axis: L1 },
      { name: 'wrist_pitch', kind: 'pitch', at: w, axis: w },
    ],
    5: [
      { name: 'base_yaw', kind: 'yaw', at: 0, axis: 0 },
      { name: 'shoulder', kind: 'pitch', at: 0, axis: 0 },
      { name: 'elbow', kind: 'pitch', at: L1, axis: L1 },
      { name: 'wrist_pitch', kind: 'pitch', at: w, axis: w },
      { name: 'wrist_roll', kind: 'roll', at: w + 0.04, axis: w + 0.04 },
    ],
    6: [
      { name: 'base_yaw', kind: 'yaw', at: 0, axis: 0 },
      { name: 'shoulder', kind: 'pitch', at: 0, axis: 0 },
      { name: 'elbow', kind: 'pitch', at: L1, axis: L1 },
      { name: 'wrist_roll_1', kind: 'roll', at: L1 + 0.2 * L2, axis: L1 + 0.2 * L2 },
      { name: 'wrist_pitch', kind: 'pitch', at: w, axis: w },
      { name: 'wrist_roll_2', kind: 'roll', at: w + 0.04, axis: w + 0.04 },
    ],
    7: [
      { name: 'base_yaw', kind: 'yaw', at: 0, axis: 0 },
      { name: 'shoulder', kind: 'pitch', at: 0, axis: 0 },
      { name: 'upper_roll', kind: 'roll', at: 0.2 * L1, axis: 0.2 * L1 },
      { name: 'elbow', kind: 'pitch', at: L1, axis: L1 },
      { name: 'wrist_roll_1', kind: 'roll', at: L1 + 0.2 * L2, axis: L1 + 0.2 * L2 },
      { name: 'wrist_pitch', kind: 'pitch', at: w, axis: w },
      { name: 'wrist_roll_2', kind: 'roll', at: w + 0.04, axis: w + 0.04 },
    ],
  }
  const l = all[dof]
  if (!l) throw new Error(`dof must be 4, 5, 6 or 7 (got ${dof}); 6 = base yaw, shoulder, elbow, wrist roll, wrist pitch, wrist roll`)
  return l
}

interface Mass {
  what: string
  kg: number
  x: number
  /** Own inertia about a perpendicular axis through its centre (rods), kg·m². */
  i0?: number
  /** Radius of gyration about the arm axis (roll joints), m. */
  rg: number
}

export interface ArmJointRow {
  joint: string
  kind: ArmJointKind
  axis_m: number
  static_nm: number
  dynamic_nm: number
  need_rated_nm: number
  need_peak_nm: number
  speed_rad_s: number
  speed_rpm: number
  actuator?: string
  rated_nm?: number
  peak_nm?: number
  peak_at_speed_nm?: number
  noload_rpm_at_bus?: number
  utilisation_rated?: number
  utilisation_peak?: number
  current_peak_a?: number
  mass_g?: number
  price_usd?: number
  ratio?: number
  backdrive?: string
  ok: boolean
  why?: string
  picked?: boolean
}

function backdrive(a: ActuatorData): string {
  if (a.ratio <= 10) return `${a.ratio}:1 single stage: backdrivable, current ≈ torque (impedance control, collision detection by current)`
  if (a.ratio <= 20) return `${a.ratio}:1: stiff to backdrive by hand; torque from current is rougher (friction)`
  return `${a.ratio}:1 two-stage: not backdrivable; holds a pose without much current but hides collisions from current sensing`
}

/** Sizes an arm; pure. */
export function armPlan(input: ArmPlanInput): Record<string, unknown> {
  const dof = input.dof ?? 6
  const tool = input.links?.tool ?? 0.1
  let L1 = input.links?.upper
  let L2 = input.links?.forearm
  if (L1 === undefined || L2 === undefined) {
    if (input.reach === undefined) throw new Error('give reach (m, shoulder axis to the TCP) or links { upper, forearm, tool } (m)')
    const rest = input.reach - tool - (L1 ?? 0) - (L2 ?? 0)
    if (!(rest > 0.02)) throw new Error(`reach ${input.reach} m is too short for a ${tool} m tool; give a longer reach or a shorter links.tool`)
    if (L1 === undefined && L2 === undefined) {
      L1 = rest / 2
      L2 = rest / 2
    } else if (L1 === undefined) L1 = rest
    else L2 = rest
  }
  if (!(L1! > 0 && L2! > 0 && tool >= 0)) throw new Error('links must be > 0 m (upper, forearm) and tool ≥ 0')
  if (L1! + L2! > 3) throw new Error(`links ${L1} + ${L2} m: give metres, not millimetres`)
  if (!(input.payload_kg >= 0)) throw new Error('payload_kg must be ≥ 0')
  const reach = L1! + L2! + tool
  const v = input.tcp_speed ?? 0.5
  const acc = input.tcp_accel ?? 2
  const volts = input.volts ?? 24
  const sfC = input.sf_continuous ?? 1.3
  const sfP = input.sf_peak ?? 1.5
  const cb = Math.min(0.9, Math.max(0, input.counterbalance ?? 0))
  const kgm = input.link_kg_per_m ?? 0.6
  const gripper = input.gripper_kg ?? 0.3
  const offset = input.payload_offset ?? 0.03
  const layout = armLayout(dof, L1!, L2!)
  const elbowAtShoulder = input.elbow_drive === 'at_shoulder'
  const eta = input.reduction_efficiency ?? 0.9
  const stage = Object.fromEntries(Object.entries(input.reduction ?? {}).map(([k, val]) => {
    if (!layout.some((j) => j.name === k)) throw new Error(`reduction: no joint "${k}" in a ${dof}-DOF arm; joints are ${layout.map((j) => j.name).join(', ')}`)
    if (!(val >= 1 && val <= 50)) throw new Error(`reduction.${k} = ${val}: give the extra stage ratio, 1-50 (e.g. 3 for a 20T → 60T belt)`)
    return [k, val]
  }))
  const at = (joint: string, a: ActuatorData) => staged(a, stage[joint] ?? 1, eta)
  const given = Object.fromEntries(Object.entries(input.actuators ?? {}).map(([k, val]) => {
    if (!layout.some((j) => j.name === k)) throw new Error(`actuators: no joint "${k}" in a ${dof}-DOF arm; joints are ${layout.map((j) => j.name).join(', ')}`)
    const key = actuatorKey(val)
    if (!key) actuatorData(val)
    return [k, key!]
  }))

  // Fixed masses: link structure (uniform rods), gripper + payload at the TCP.
  const mU = input.link_masses?.upper ?? kgm * L1!
  const mF = input.link_masses?.forearm ?? kgm * L2!
  const fixed: Mass[] = [
    { what: 'upper arm link', kg: mU, x: L1! / 2, i0: (mU * L1! * L1!) / 12, rg: 0.02 },
    { what: 'forearm link', kg: mF, x: L1! + L2! / 2, i0: (mF * L2! * L2!) / 12, rg: 0.02 },
    { what: 'gripper', kg: gripper, x: reach, rg: 0.04 },
    { what: 'payload', kg: input.payload_kg, x: reach, rg: Math.max(0.03, offset) },
  ]
  const tip = { kg: gripper + input.payload_kg }
  const chosen = new Map<string, ActuatorData & { key: string }>()
  const actuatorMasses = (from: number): Mass[] =>
    layout
      .slice(from)
      .filter((j) => chosen.has(j.name))
      .map((j) => {
        const a = chosen.get(j.name)!
        const x = j.name === 'elbow' && elbowAtShoulder ? 0 : j.at
        return { what: `${j.name} actuator`, kg: a.mass / 1000, x, rg: a.D / 2000 / Math.SQRT2 }
      })

  const evaluate = (i: number, a?: ActuatorData): Omit<ArmJointRow, 'ok'> => {
    const j = layout[i]
    // Everything that moves with this joint: masses further out than its axis, plus actuators of later joints.
    const out = [...fixed.filter((m) => m.x > j.axis + 1e-9), ...actuatorMasses(i + 1).filter((m) => m.x > j.axis + 1e-9 || j.kind !== 'pitch')]
    const R = Math.max(0.05, reach - j.axis)
    let stat = 0
    let inertia = 0
    let omega: number
    let alpha: number
    if (j.kind === 'pitch') {
      for (const m of out) {
        stat += m.kg * G * (m.x - j.axis)
        inertia += m.kg * (m.x - j.axis) ** 2 + (m.i0 ?? 0)
      }
      if (j.name === 'shoulder') stat *= 1 - cb
      omega = v / R
      alpha = acc / R
    } else if (j.kind === 'yaw') {
      for (const m of out) inertia += m.kg * m.x * m.x + (m.i0 ?? 0)
      omega = v / reach
      alpha = acc / reach
    } else {
      // Roll about the arm axis: only the payload offset carries gravity torque.
      stat = tip.kg * G * offset
      for (const m of out) inertia += m.kg * m.rg * m.rg
      omega = Math.min(v / 0.1, 2 * Math.PI)
      alpha = acc / 0.1
    }
    if (a?.rotor_gcm2 !== undefined) inertia += a.rotor_gcm2 * 1e-7 * a.ratio * a.ratio
    const dyn = inertia * alpha
    const needR = stat * sfC
    const needP = (stat + dyn) * sfP
    const row: Omit<ArmJointRow, 'ok'> = {
      joint: j.name,
      kind: j.kind,
      axis_m: r(j.axis),
      static_nm: r(stat, 2),
      dynamic_nm: r(dyn, 2),
      need_rated_nm: r(needR, 2),
      need_peak_nm: r(needP, 2),
      speed_rad_s: r(omega, 2),
      speed_rpm: r((omega * 60) / (2 * Math.PI), 1),
    }
    if (!a) return row
    const avail = peakTorqueAt(a, omega, volts)
    return {
      ...row,
      rated_nm: a.rated_nm,
      peak_nm: a.peak_nm,
      peak_at_speed_nm: r(avail, 2),
      noload_rpm_at_bus: Math.round((noloadRadS(a, volts) * 60) / (2 * Math.PI)),
      utilisation_rated: r(stat / a.rated_nm, 2),
      utilisation_peak: r((stat + dyn) / Math.max(avail, 1e-9), 2),
      current_peak_a: r(currentFor(a, stat + dyn), 1),
      mass_g: a.mass,
      ...(a.price_usd !== undefined ? { price_usd: a.price_usd } : {}),
      ratio: a.ratio,
      backdrive: backdrive(a),
    }
  }
  const fits = (row: Omit<ArmJointRow, 'ok'>, a: ActuatorData): string | undefined => {
    if (volts < a.volts_range[0] || volts > a.volts_range[1]) return `bus ${volts} V is outside its ${a.volts_range[0]}-${a.volts_range[1]} V`
    if (a.rated_nm < row.need_rated_nm - 1e-9) return `rated ${a.rated_nm} N·m < ${row.need_rated_nm} N·m needed to hold the arm out (static ${row.static_nm} × ${sfC})`
    if ((row.peak_at_speed_nm ?? 0) < row.need_peak_nm - 1e-9) return `peak at ${row.speed_rpm} rpm is ${row.peak_at_speed_nm} N·m < ${row.need_peak_nm} N·m needed ((static + dynamic) × ${sfP})`
    return undefined
  }

  const rows: ArmJointRow[] = []
  for (let i = layout.length - 1; i >= 0; i--) {
    const j = layout[i]
    if (given[j.name]) {
      const a = { ...at(j.name, ACTUATORS[given[j.name]]), key: given[j.name] }
      chosen.set(j.name, a)
      const row = evaluate(i, a)
      const why = fits(row, a)
      rows.unshift({ ...row, actuator: a.key, ok: !why, ...(why ? { why } : {}), ...(stage[j.name] ? { reduction: stage[j.name] } : {}) })
      continue
    }
    const options = Object.entries(ACTUATORS)
      .filter(([, a]) => !input.qdd_only || a.ratio <= 10)
      .map(([k, a0]) => {
        const a = at(j.name, a0)
        return { k, a, row: evaluate(i, a) }
      })
      .filter((o) => !fits(o.row, o.a))
      .sort((x, y) => x.a.mass - y.a.mass || (x.a.price_usd ?? 1e9) - (y.a.price_usd ?? 1e9))
    if (!options.length) {
      // Nothing fits: carry the strongest so the joints nearer the base still see a mass, and say so.
      const strongest = Object.entries(ACTUATORS).filter(([, a]) => volts >= a.volts_range[0] && volts <= a.volts_range[1]).sort((x, y) => y[1].peak_nm - x[1].peak_nm)[0]
      const row = evaluate(i)
      if (strongest) chosen.set(j.name, { ...strongest[1], key: strongest[0] })
      rows.unshift({ ...row, ok: false, why: `no actuator in the catalogue${input.qdd_only ? ' (qdd_only)' : ''} at ${volts} V gives rated ${row.need_rated_nm} N·m and peak ${row.need_peak_nm} N·m at ${row.speed_rpm} rpm${strongest ? `; the proximal joints are sized as if ${strongest[0]} (${strongest[1].mass} g) sat here` : ''}` })
      continue
    }
    const best = options[0]
    chosen.set(j.name, { ...best.a, key: best.k })
    rows.unshift({ ...best.row, actuator: best.k, ok: true, picked: true, ...(stage[j.name] ? { reduction: stage[j.name] } : {}) })
  }

  const acts = rows.filter((x) => x.actuator)
  const actMass = acts.reduce((s, x) => s + (x.mass_g ?? 0), 0) / 1000
  const linkMass = mU + mF
  const total = actMass + linkMass + gripper
  const prices = acts.map((x) => x.price_usd)
  const cost = prices.every((p) => p !== undefined) ? prices.reduce((s, p) => s + p!, 0) : undefined
  // Bus current: mechanical power at the peak case of every joint at once, plus copper loss, over 85 % drive efficiency.
  let peakW = 0
  let holdW = 0
  for (const row of acts) {
    const a = at(row.joint, ACTUATORS[row.actuator!])
    const tq = row.static_nm + row.dynamic_nm
    peakW += tq * row.speed_rad_s + (copperLoss(a, tq) ?? 0.6 * tq * row.speed_rad_s)
    holdW += copperLoss(a, row.static_nm) ?? 0
  }
  const busPeak = peakW / 0.85 / volts
  const busHold = holdW / 0.85 / volts

  const warnings: string[] = []
  const sh = rows.find((x) => x.joint === 'shoulder')!
  const el = rows.find((x) => x.joint === 'elbow')!
  if (!sh.ok) warnings.push(`shoulder: ${sh.why}. Fix: a counterbalance spring / gas spring (counterbalance: 0.5-0.7 takes that share of the gravity torque), a higher ratio (reduction: { shoulder: 2-4 }, a belt or cycloidal stage after the actuator), a shorter reach, lighter links, or the elbow actuator moved to the shoulder (elbow_drive: "at_shoulder")`)
  else if ((sh.utilisation_rated ?? 0) > 0.6) warnings.push(`shoulder holds the stretched arm at ${Math.round((sh.utilisation_rated ?? 0) * 100)} % of its rated torque: it runs hot when it holds poses; a counterbalance spring / gas spring (counterbalance ≈ 0.5) or a brake helps`)
  if (!el.ok) warnings.push(`elbow: ${el.why}. Fix: elbow_drive "at_shoulder" (actuator at the shoulder, belt or parallel linkage to the elbow) takes its mass off the shoulder and lets it be bigger; or shorten the forearm`)
  for (const row of rows.filter((x) => !x.ok && x.joint !== 'shoulder' && x.joint !== 'elbow')) warnings.push(`${row.joint}: ${row.why}`)
  const wristMass = acts.filter((x) => x.joint.startsWith('wrist')).reduce((s, x) => s + (x.mass_g ?? 0), 0) / 1000
  if (wristMass > Math.max(0.6, 1.5 * (input.payload_kg + gripper))) warnings.push(`the wrist actuators weigh ${r(wristMass, 2)} kg, more than 1.5 × payload + gripper: every gram there costs the shoulder ${r(G * reach, 2)} N·m per kg; use smaller wrist actuators (AK40-10, RMD-X4-P12), a 5-DOF wrist, or drive the wrist from the elbow (belts / cables)`)
  if (acts.some((x) => (x.ratio ?? 0) > 20)) warnings.push(`${acts.filter((x) => (x.ratio ?? 0) > 20).map((x) => `${x.joint} (${x.actuator})`).join(', ')}: high-ratio actuators are not backdrivable; collision detection by current and hand guiding get poor there`)
  if (input.payload_kg > 0 && total / input.payload_kg > 12) warnings.push(`the arm weighs ${r(total, 2)} kg for a ${input.payload_kg} kg payload (×${Math.round(total / input.payload_kg)}); 5-10 × is typical for QDD arms`)
  if (busPeak > 60) warnings.push(`peak bus current ≈ ${Math.round(busPeak)} A at ${volts} V: a ${volts <= 26 ? '6S' : '12S'} pack rated for it (battery_plan with peak_a), XT90, a fuse and a precharge / antispark`)
  const notes = [
    'Every BLDC arm falls when power goes off: give the shoulder and elbow a brake (spring-applied, power-to-release) or a counterbalance, and a controlled shutdown that parks the arm first.',
    'Torque control (MIT mode: position, velocity, kp, kd, τ_ff) with gravity compensation in τ_ff keeps kp low and the arm compliant; limit the current per joint for safety.',
    'Model: arm stretched horizontal (worst gravity pose for every pitch joint), payload and gripper at the TCP, each joint accelerating its outboard mass so the TCP reaches tcp_accel; joints not coupled (no Coriolis), links as uniform rods. Check the result with arm_torques on the modelled arm and on the real one.',
  ]
  return {
    dof,
    layout: layout.map((j) => `${j.name} (${j.kind}) at ${r(j.axis, 3)} m`),
    links_m: { upper: r(L1!), forearm: r(L2!), tool: r(tool), reach: r(reach) },
    payload_kg: input.payload_kg,
    gripper_kg: gripper,
    tcp: { speed_m_s: v, accel_m_s2: acc },
    bus_volts: volts,
    safety: { continuous: sfC, peak: sfP },
    ...(cb ? { counterbalance: cb } : {}),
    ...(elbowAtShoulder ? { elbow_drive: 'at_shoulder (its mass sits on the shoulder axis; add the belt / linkage and its ratio by hand)' } : {}),
    joints: rows,
    ok: rows.every((x) => x.ok),
    mass_kg: { actuators: r(actMass, 3), links: r(linkMass, 3), gripper, total: r(total, 3) },
    ...(cost !== undefined ? { actuator_cost_usd: cost, cost_note: '≈ list prices with the integrated driver; shipping, CAN adapter, cables and controller extra' } : {}),
    power: {
      peak_bus_a: r(busPeak, 1),
      hold_bus_a: r(busHold, 2),
      note: 'peak: every joint at its peak case at once (pessimistic); hold: copper loss holding the stretched arm, where R is published',
    },
    warnings,
    notes,
  }
}

function currentFor(a: ActuatorData, tq: number): number {
  return Math.abs(tq) / ktOut(a)
}

/** Static gravity torque of point masses about a joint axis (world units mm, kg; N·m). */
export function gravityTorque(origin: [number, number, number], axis: [number, number, number], masses: { kg: number; at: [number, number, number] }[]): number {
  let t = 0
  for (const m of masses) {
    const rx = (m.at[0] - origin[0]) / 1000
    const ry = (m.at[1] - origin[1]) / 1000
    // r × F with F = (0, 0, -m g), dotted with the axis.
    const F = -m.kg * G
    t += ry * F * axis[0] - rx * F * axis[1]
  }
  return t
}
