// Assembly commands: standard parts with catalogue dimensions (bearings,
// extrusion, rods, nuts, washers, screws), the connectors that mates use,
// and the parts list of the mechanical design.

import { z } from 'zod'

import { type Doc, type Feature, type StdPartKind, bodies, effectiveParameters, inputsOf } from './doc'
import { num, resolveParameters } from './expr'
import { compact, upsert } from './commands'
import { mateSchema } from './mates'
import { define } from './registry'
import { common, expr, featureRef, placement, selector } from './schema'
import { servoData, servoTorque } from './servos'
import { actuatorData, actuatorSummary } from './actuators'
import type { FastenerPart } from './kernel/holes'
import { type StdSpec, BEARINGS, EXTRUSIONS, LINEAR_BEARINGS, METRIC, STD_KINDS, stdCatalog, stdSpec } from './stdparts'

const kind = z.enum(STD_KINDS as [StdPartKind, ...StdPartKind[]])

define({
  name: 'std_part',
  group: 'cad',
  kind: 'mutate',
  description:
    'Add a standard part with real catalogue dimensions as a solid: bearing (deep groove ISO 15: 623..626, 608, 6000..6006, 6200..6204, thin section 6800..6802, 6805..6808, 6810, 6812 (SKF names 61805.. work too), 6900, 6901, 6905, 6906, MR85, MR105; crossed roller CRBH208, CRBH258, CRBH3010, CRBH4010, CRBH5013, CRBH6013, CRBH7013, CRBH8016, CRBH9016 for arm joints: radial, axial and moment load in one bearing, with load ratings and catalogue mass), tube (arm links; length: "AL-20x2", "AL-25x2", "AL-30x2", "AL-40x2" aluminium 6061-T6 outside × wall, "AL-SQ20x2", "AL-SQ25x2", "AL-SQ30x2" square, "CF-16x14", "CF-20x18", "CF-25x23", "CF-30x28" carbon fibre outside × inside; connectors axis, end_a, end_b, bore; catalogue mass from density and a beam section for beam_check), gas_spring (counterbalance: "GS-<rod>-<tube>-<stroke>-<F1>N", series 6-15, 8-18, 10-22, 14-28, e.g. "GS-8-18-100-300N"; length = installed length between the steel ends (default extended); tube end on z = 0, rod up; connectors end_a, end_b, axis; counterbalance_plan sizes and places one), linear_bearing (LM6UU..LM12UU), extrusion (T-slot 2020, 2040, 3030, 4040; length), rod (size = diameter, length, optional chamfer), nut (ISO 4032), washer (ISO 7089), screw (socket head ISO 4762; length) and bolt (hex ISO 4014; length), metric M2..M12; threads are plain shanks; standoff (hex spacer for boards and plates: "M2", "M2.5", "M3" female-female, "M2-MF", "M2.5-MF", "M3-MF" male-female with the stud down; length = the hex body; connectors bottom, top, axis, stud_tip: fasten its bottom on the plate over a hole, the board sits on top). Screws in hole stacks: fasteners puts them on the hole axes with the length chosen. Robots: actuator (QDD BLDC with planetary and driver: AK40-10, AK45-10, AK60-6, AK70-10, AK80-9, AK10-9, AK80-64, GIM6010-8, GIM8108-8, RMD-X4-P12, RMD-X4-P36, RMD-X6-P20, RMD-X8-P6, RMD-X8-P20, GO-M8010-6, MiniCheetah: housing on z = 0 (mount face) .. L (output flange), axis Z, cable toward +X; connectors output, mount, axis, side, output_hole, mount_hole; datasheet rated/peak torque, current, speed, catalogue mass), servo (SG90, MG90S, MG996R, DS3218, CLS6336HV, STS3215, STS3215_12V, LX-16A, XL430-W250, XM430-W350, XL330-M288: case, tabs, output spline, datasheet torque/speed/current; output axis is Z through the origin, case on z = 0..H, output end toward +X; connectors output, idler, mount, tab_output, tab_back, tabs_back, top, bottom, end_output, end_back, side, side_neg), servo_horn (round_micro, arm_micro, round_25T, arm_25T, round_XL430, round_XL330; connectors hub, top, tip) and servo_bracket (size = the servo; length = reach from the axis to the web; connectors horn, axis, pivot, end, end_axis): mate the bracket revolute on the servo output, the next servo fastened on its end by tabs_back (servos with tabs) or end_back. Power: battery (cells "18650", "18650-P28A", "18650-30Q", "18650-VTC6", "18650-HG2", "18650-35E", "18650-NCR18650B", "21700", "21700-P45B", "21700-P42A", "21700-40T", "21700-50E", "21700-M50LT", "LiFePO4-26650", "AA", "AA-NiMH", "AAA", "AAA-NiMH", "CR2032", "9V"; packs "LiPo-1S-100/500/1000/1200/2000" pouch cells, "LiPo-2S-1300", "LiPo-2S-2200", "LiPo-3S-2200", "LiPo-3S-5000", "LiPo-4S-1500", "LiPo-6S-2200", "LiPo-6S-5000" RC packs (6S for 24 V BLDC actuators); cells stand on z = 0 with + up, connectors axis, positive, negative; packs lie flat centered, z = 0..thickness, leads out of +X, connectors bottom, top, leads, side; catalogue mass and voltage/capacity/current data) and battery_holder ("18650x1", "18650x2", "21700x1", "AAx2", "AAx4", "CR2032": base on z = 0, cells along X; slot_1.. are the cell axes: mate the cell axis concentric on a slot). Electronics modules: sbc ("RPi5", "RPi5+ActiveCooler", "RPi4B", "RPiZero2W", "JetsonOrinNanoDevKit", "ESP32-S3-DevKitC-1"), camera_module ("PiCam3", "PiCam3Wide", "PiGlobalShutter", "Arducam-IMX708-UVC", "OAK-D-Lite", "D405", "D435") and imu ("Adafruit-BNO085", "Adafruit-ICM-20948", "Adafruit-ISM330DHCX", "GY-521"): board flat and centered, underside on z = 0 (cased cameras: back face on z = 0, lens toward +Z); connectors hole_1.. (mounting holes, z down: concentric on a standoff top), mount_1.. / tripod (threaded mounts of cased cameras), the ports (usb3, ethernet, usb_c_power, cam_disp_0, ffc, usb, lens, sensor...) and bottom/top; catalogue mass, power and interface data. battery_plan picks one for a load. Natural place: axis +Z, bearings/nuts/washers/rods/extrusion standing on z = 0, screws with the head on z = 0..k and the shank down to -length; axis turns that frame. Place it with translate/rotate, or better with mate (e.g. its "bore" connector concentric on a shaft). find_std_parts picks a size by fit; list_connectors shows its named connectors; get_bom lists the parts.',
  args: z.object({
    ...common,
    kind,
    size: z.string().describe('Designation: "608", "6001", "LM8UU", "2020", "M3"; rod: its diameter "8"; servo / servo_bracket: "MG996R", "STS3215"; horn: "round_25T"; battery: "18650-P28A", "LiPo-2S-2200", "CR2032"; battery_holder: "18650x2"; tube: "AL-30x2", "CF-25x23"; gas_spring: "GS-8-18-100-300N"; bearing: "6806", "CRBH5013"'),
    length: expr.optional().describe('extrusion, rod, tube, screw, bolt: length in mm (screws: under the head); gas_spring: installed length between the steel ends, compressed..extended (default extended; make it an expression of the joint angle so it follows the arm); servo_bracket: reach from the hinge axis to the web, mm (default the shortest that clears the case)'),
    chamfer: expr.optional().describe('rod: 45° chamfer at both ends, mm'),
    axis: z.enum(['X', 'Y', 'Z', '-X', '-Y', '-Z']).optional().describe('Direction of the part\'s axis (default Z): the natural +Z turned onto it'),
    mate: mateSchema.optional(),
    ...placement,
    replace: z.boolean().optional().describe('Replace the existing feature with this name (default false)'),
  }),
  examples: [
    { name: 'bearing_1', kind: 'bearing', size: '608', translate: [0, 0, 10] },
    { name: 'rail', kind: 'extrusion', size: '2020', length: 300, axis: 'X' },
    { name: 'coxa_servo', kind: 'servo', size: 'MG996R' },
    { name: 'lid_screw', kind: 'screw', size: 'M3', length: 10, mate: { to: 'lid', to_connector: { face: { type: 'cylinder', near: [10, 10, 3] }, at: 'end' }, connector: { name: 'head_seat' }, kind: 'concentric', flip: true } },
  ],
  apply(doc, a) {
    const { replace: r, ...rest } = a
    // Catalogue errors at once (a length that is an expression is checked on build).
    const len = typeof a.length === 'number' ? a.length : a.length !== undefined && a.kind !== 'servo_bracket' && a.kind !== 'gas_spring' ? 1 : undefined
    const spec = stdSpec(a.kind, a.size, len)
    if (a.mate && (a.translate || a.rotate)) throw new Error('use mate or translate / rotate, not both: mate places the part by itself (move it with mate.offset, mate.angle and mate.offset_uv)')
    const out = upsert(doc, compact({ ...rest, type: 'std_part' }) as unknown as Feature, r)
    return { doc: out.doc, summary: `${out.summary} (${typeof a.length === 'string' ? `${a.kind} ${spec.size}, length ${a.length}` : spec.designation})` }
  },
})

define({
  name: 'list_connectors',
  group: 'query',
  kind: 'query',
  description:
    'The connector frames of a body for mates: each face (filtered by an optional selector) with its frame (flat: origin = face center, z = outward normal, area; cylinder: origin on the axis at the middle, z along the axis, radius, diameter, start/end/length and hole = a bore), the named connectors of a std_part (where they are now), and for a mated body how its connector sits on the other (along/across distance, axis_angle; 0 = aligned). Use it to pick connector selectors and to verify a mate.',
  args: z.object({ name: featureRef, selector: selector.optional(), limit: z.number().int().positive().optional().describe('Faces to list (default 60)') }),
  examples: [{ name: 'housing', selector: { type: 'cylinder' } }],
  async run(ctx, a) {
    return ctx.kernel.connectors(a.name, a.selector, a.limit)
  },
})

define({
  name: 'get_mates',
  group: 'query',
  kind: 'query',
  description:
    'Every mate of the built design: the body, the body it is mated to (to), kind, the fixed connector axis and origin (hinge line or slide direction, world coordinates), the current angle (degrees) and offset (mm), the degrees of freedom it leaves (revolute 1, slider 1, cylindrical 2, placement mates 0), limits, driven (its value follows the driven parameter), moves (it moves in Play, by its own joint or riding on a moving body: rides_on) and param_range (values of the driven parameter that keep it within its limits). problems names values outside limits and mates that cannot move. Use it after mating a mechanism, then get_motion and sweep_motion.',
  args: z.object({}),
  async run(ctx) {
    const plan = await ctx.kernel.motion()
    return {
      param: plan.param,
      ...(plan.param ? { value: plan.base } : {}),
      mates: plan.mates ?? [],
      ...(plan.joint_range ? { joint_range: plan.joint_range } : {}),
      ...(plan.problems.length ? { problems: plan.problems } : {}),
    }
  },
})

function row(s: StdSpec) {
  return { kind: s.kind, size: s.size, designation: s.designation, dims: s.dims, connectors: s.connectors.map((c) => c.name), ...(s.fit ? { fit: s.fit } : {}), ...(s.servo ? { servo: s.servo } : {}), ...(s.battery ? { battery: s.battery } : {}), ...(s.actuator ? { actuator: s.actuator } : {}), ...(s.module ? { module: s.module } : {}), ...(s.beam ? { beam: s.beam } : {}), ...(s.gas_spring ? { gas_spring: s.gas_spring } : {}), ...(s.mass_g !== undefined ? { mass_g: s.mass_g } : {}) }
}

define({
  name: 'find_std_parts',
  group: 'query',
  kind: 'query',
  description:
    'Search the standard parts library (std_part): bearings (deep groove, thin section, crossed roller CRBH), linear bearings, T-slot extrusion, tubes (aluminium, carbon fibre: mass and beam section), gas springs (forces, lengths), rods, nuts, washers, screws, bolts, hex standoffs, servos, batteries and battery holders with their key dimensions, connectors and, for bearings, the recommended ISO 286 fits (housing H7, shaft k6 / j6). Filter by kind, by the shaft it must take (shaft: 8 → bearings with an 8 mm bore, nuts/washers/screws M8), by the largest outside diameter or width, or by text in the designation. Batteries (kind battery, battery_holder): voltages (nominal/full/cutoff), capacity, continuous and burst current, mass, charging and protection; text filters ("21700", "LiPo-2S", "NiMH"); battery_plan ranks them for a load. Electronics modules (kind sbc, camera_module, imu): size, holes, port positions, mass, power and interfaces (text: "Pi 5", "RealSense", "BNO085"). Robot servos (kind servo): min_torque (kg·cm stall) and volts pick the lightest servo strong enough; size it with joint_torques (keep it under 30-50 % of stall). QDD BLDC actuators (kind actuator): min_torque = peak N·m, min_rated = continuous N·m, volts = bus voltage; each with ratio, Kt, no-load speed, flange bolt circles and ≈ price; arm_plan sizes a whole arm.',
  args: z.object({
    kind: kind.optional(),
    shaft: z.number().positive().optional().describe('Bore / thread / rod diameter that must match, mm'),
    max_od: z.number().positive().optional().describe('Largest outside diameter (bearings, washers) or across-flats (nuts) or profile width (extrusion), mm'),
    max_width: z.number().positive().optional().describe('Bearings: largest width B (or L), mm'),
    text: z.string().optional().describe('Text in the size or designation, e.g. "62", "LM", "ISO 4762"'),
    min_torque: z.number().positive().optional().describe('Servos: stall torque at least this, kg·cm (at volts, else at the best datasheet voltage); actuators (kind "actuator"): peak torque at least this, N·m; sorted lightest first'),
    min_rated: z.number().positive().optional().describe('Actuators: rated (continuous) torque at least this, N·m'),
    volts: z.number().positive().optional().describe('Servos: the supply voltage the torque is read at (e.g. 6 for a 5-6 V BEC, 7.4 for 2S); actuators: the bus voltage it must accept (24 for 6S, 48 for 12S)'),
    limit: z.number().int().positive().optional().describe('Default 40'),
  }),
  examples: [{ kind: 'bearing', shaft: 8 }, { shaft: 3 }, { kind: 'servo', min_torque: 15, volts: 6 }, { kind: 'actuator', min_torque: 20, volts: 24 }],
  run(_ctx, a) {
    const bore = (s: StdSpec) => s.dims.d ?? s.dims.d1 ?? s.dims.bore
    const od = (s: StdSpec) => s.dims.D ?? s.dims.d2 ?? s.dims.s ?? s.dims.dk ?? s.dims.w ?? s.dims.d
    const width = (s: StdSpec) => s.dims.B ?? s.dims.L ?? s.dims.m ?? s.dims.h
    let list = stdCatalog(a.kind)
    if (a.shaft !== undefined) list = list.filter((s) => s.kind !== 'extrusion' && Math.abs((s.kind === 'washer' ? METRIC[s.size].d : bore(s)) - a.shaft!) < 1e-6)
    if (a.max_od !== undefined) list = list.filter((s) => od(s) <= a.max_od! + 1e-9)
    if (a.max_width !== undefined) list = list.filter((s) => width(s) === undefined || width(s) <= a.max_width! + 1e-9)
    if (a.kind === 'actuator' || a.min_rated !== undefined) {
      list = list.filter((s) => s.kind === 'actuator')
      const d = (s: StdSpec) => actuatorData(s.size)
      if (a.volts !== undefined) list = list.filter((s) => a.volts! >= d(s).volts_range[0] - 1e-9 && a.volts! <= d(s).volts_range[1] + 1e-9)
      if (a.min_torque !== undefined) list = list.filter((s) => d(s).peak_nm >= a.min_torque! - 1e-9)
      if (a.min_rated !== undefined) list = list.filter((s) => d(s).rated_nm >= a.min_rated! - 1e-9)
      list.sort((x, y) => d(x).mass - d(y).mass)
      if (a.volts !== undefined) list = list.map((s) => ({ ...s, actuator: actuatorSummary(s.size, a.volts) }))
    } else if (a.min_torque !== undefined || a.volts !== undefined) {
      list = list.filter((s) => s.kind === 'servo')
      const tq = (s: StdSpec) => servoTorque(s.size, a.volts).stall_kgcm
      if (a.volts !== undefined) list = list.filter((s) => { const d = servoData(s.size); return a.volts! >= d.volts[0] - 1e-9 && a.volts! <= d.volts[1] + 1e-9 })
      if (a.min_torque !== undefined) list = list.filter((s) => tq(s) >= a.min_torque! - 1e-9)
      list.sort((x, y) => x.dims.mass - y.dims.mass)
      list = list.map((s) => ({ ...s, servo: { ...s.servo, at: servoTorque(s.size, a.volts) } }))
    }
    if (a.text) {
      const t = a.text.toLowerCase()
      list = list.filter((s) => s.size.toLowerCase().includes(t) || s.designation.toLowerCase().includes(t))
    }
    const limit = a.limit ?? 40
    const lengthNote = 'extrusion, rod, tube, screw, bolt and standoff designations show a sample length of 20 mm: give length in std_part'
    if (!list.length) {
      return {
        count: 0,
        parts: [],
        hint: `nothing matches; bearings: ${Object.keys(BEARINGS).join(', ')}; linear: ${Object.keys(LINEAR_BEARINGS).join(', ')}; extrusion: ${Object.keys(EXTRUSIONS).join(', ')}; metric: ${Object.keys(METRIC).join(', ')}; rods any diameter`,
      }
    }
    return { count: list.length, parts: list.slice(0, limit).map(row), ...(list.length > limit ? { truncated: true } : {}), note: lengthNote }
  },
})

/** The std part a body is, through plain transforms and instances (what the BOM counts). */
function stdOf(doc: Doc, name: string, depth = 0): Extract<Feature, { type: 'std_part' }> | undefined {
  const f = doc.features.find((x) => x.name === name)
  if (!f || depth > 100) return undefined
  if (f.type === 'std_part') return f
  if (f.type === 'transform') return stdOf(doc, f.target, depth + 1)
  if (f.type === 'instance') return stdOf(doc, f.of, depth + 1)
  return undefined
}

/** The fasteners feature a body is, through plain transforms and instances. */
function stdFasteners(doc: Doc, name: string, depth = 0): string | undefined {
  const f = doc.features.find((x) => x.name === name)
  if (!f || depth > 100) return undefined
  if (f.type === 'fasteners') return f.name
  if (f.type === 'transform') return stdFasteners(doc, f.target, depth + 1)
  if (f.type === 'instance') return stdFasteners(doc, f.of, depth + 1)
  return undefined
}

/** Parts list of the mechanical design: standard parts by designation, and the other bodies (made parts). */
export function bom(doc: Doc, fasteners: Record<string, FastenerPart[]> = {}): Record<string, unknown> {
  let params = new Map<string, number>()
  try {
    params = resolveParameters(effectiveParameters(doc))
  } catch {
    // Lengths that are expressions show as such when the parameters do not resolve.
  }
  const used = new Set(doc.features.flatMap(inputsOf))
  const rows = new Map<string, { kind: string; size: string; designation: string; count: number; bodies: string[] }>()
  const made: string[] = []
  const errors: string[] = []
  // Std parts that went into a boolean as tools are cut away, not bought: only visible bodies count.
  for (const f of bodies(doc)) {
    // Fasteners: the screws, nuts and washers the kernel put on each axis.
    const fs = fasteners[stdFasteners(doc, f.name) ?? '']
    if (fs) {
      for (const x of fs) {
        const r = rows.get(x.designation) ?? { kind: x.kind, size: x.size, designation: x.designation, count: 0, bodies: [] }
        r.count += x.count
        if (!r.bodies.includes(f.name)) r.bodies.push(f.name)
        rows.set(x.designation, r)
      }
      continue
    }
    if (stdFasteners(doc, f.name)) {
      errors.push(`${f.name}: the fasteners are not built (fix the failed feature first), so they are not counted`)
      continue
    }
    const sp = stdOf(doc, f.name)
    if (!sp) {
      made.push(f.name)
      continue
    }
    let designation: string
    try {
      const len = sp.length !== undefined ? num(sp.length, params, `${sp.name}.length`) : undefined
      designation = stdSpec(sp.kind, sp.size, len).designation
    } catch (e) {
      errors.push(`${f.name}: ${(e as Error).message}`)
      continue
    }
    const r = rows.get(designation) ?? { kind: sp.kind, size: sp.size, designation, count: 0, bodies: [] }
    r.count++
    r.bodies.push(f.name)
    rows.set(designation, r)
  }
  const consumed = doc.features.filter((f) => f.type === 'std_part' && used.has(f.name) && !bodies(doc).some((b) => stdOf(doc, b.name)?.name === f.name)).map((f) => f.name)
  return {
    standard_parts: [...rows.values()].sort((x, y) => x.kind.localeCompare(y.kind) || x.designation.localeCompare(y.designation, undefined, { numeric: true })),
    total_standard: [...rows.values()].reduce((s, r) => s + r.count, 0),
    made_parts: made,
    ...(consumed.length ? { not_counted: consumed.map((n) => `${n}: used up by a boolean (a cutting tool), not a part`) } : {}),
    ...(errors.length ? { errors } : {}),
    ...(doc.pcb ? { note: 'PCB components are not listed here: check_bom and export_fab have the board BOM' } : {}),
  }
}

define({
  name: 'get_bom',
  group: 'query',
  kind: 'query',
  description:
    'Bill of materials of the mechanical design: standard parts (std_part bodies and their transforms / instances, and the screws, nuts and washers of fasteners features, one per hole axis) grouped by designation with count and body names, and the other visible bodies as made parts (printed, machined). Std parts used up as cutting tools are not counted. The board\'s electronic BOM is check_bom / export_fab.',
  args: z.object({}),
  async run(ctx) {
    const fasteners = ctx.doc.features.some((f) => f.type === 'fasteners') ? (await ctx.kernel.holes('')).fasteners : {}
    return bom(ctx.doc, fasteners)
  },
})

define({
  name: 'list_holes',
  group: 'query',
  kind: 'query',
  description:
    'The hole features and their axes, where the parts are now: per hole feature its target, the body it ends up in, from (the hole it continues), used_by (holes with from pointing to it, and fasteners on its stack), and each axis: origin (entry point on the part, world), dir (into the material), d, depth (into the part), kind, through, size, seat (where a head sits along dir: the counterbore floor). missed lists from axes that do not meet the target (parts not aligned). Use it to check that a stack lines up and before fasteners.',
  args: z.object({ name: featureRef.optional().describe('One hole feature (default all)') }),
  async run(ctx, a) {
    const r = await ctx.kernel.holes(a.name)
    return { holes: r.holes, ...(Object.keys(r.fasteners).length ? { fasteners: r.fasteners } : {}) }
  },
})
