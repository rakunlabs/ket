// Machine design commands: shaft details (keyways, retaining ring grooves,
// D-flats, cross holes), ISO 286 limits and fits, and mass properties.

import { z } from 'zod'

import { bodies } from './doc'
import { COMMON_FITS, fit, limits } from './fits'
import { KEYS } from './kernel/shaft'
import { define } from './registry'
import { featureCommand } from './commands'
import { expr, featureRef, selector } from './schema'
import { catalogueMass } from './std-mass'

const cylFace = selector.describe('Picks one cylindrical face of target: the outside of a shaft or the inside of a bore, e.g. { type: "cylinder", near: [0, 0, 30] }; list_faces shows them')

featureCommand(
  'shaft_feature',
  'shaft_feature',
  'Cut a standard detail into one cylindrical face (a shaft or a bore) of a body: keyway (DIN 6885 parallel key: width and depth from the diameter, the hub depth for a bore; round ends where it stops inside a shaft), circlip_groove (DIN 471 on a shaft, DIN 472 in a bore, for standard diameters), flat (a D-flat for a set screw or a motor coupling, default 10 % of d deep) or cross_hole (a hole across the axis: a pin hole through a shaft, or a set screw hole from a bore out through the hub, tapped size for a hub). The axis comes from the face, so it follows the shaft. at is along the axis from the face\'s low end (the end nearer -X/-Y/-Z; negative from the other end); angle turns the detail about the axis from +Z (horizontal shafts) or +X (vertical ones). Verify with section or list_faces.',
  {
    target: featureRef,
    kind: z.enum(['keyway', 'circlip_groove', 'flat', 'cross_hole']),
    face: cylFace,
    at: expr.optional().describe('Start along the axis, mm (cross_hole: its center; default 0, cross_hole the middle)'),
    angle: expr.optional().describe('Degrees about the axis (default 0)'),
    length: expr.optional().describe('keyway, flat: length along the axis (default to the end of the face)'),
    width: expr.optional().describe('keyway, groove: override the standard width'),
    depth: expr.optional().describe('keyway, groove, flat: override the standard depth; cross_hole: how deep (default through)'),
    d: expr.optional().describe('cross_hole: diameter'),
    size: z.enum(['M2', 'M2.5', 'M3', 'M4', 'M5', 'M6']).optional().describe('cross_hole: screw size (tap drill in a bore, clearance through a shaft)'),
  },
  [
    { name: 'shaft_key', target: 'shaft', kind: 'keyway', face: { type: 'cylinder', near: [0, 0, 20] }, at: 5, length: 20 },
    { name: 'shaft_clip', target: 'shaft_key', kind: 'circlip_groove', face: { type: 'cylinder', near: [0, 0, 20] }, at: -3 },
    { name: 'hub_screw', target: 'pulley', kind: 'cross_hole', face: { type: 'cylinder', near: [2.5, 0, 4] }, size: 'M3', at: 4 },
  ],
)

define({
  name: 'fit',
  group: 'query',
  kind: 'query',
  description:
    'ISO 286 limits and fits: the sizes a hole and a shaft must be made to. Give nominal (mm) and fit "H7/g6" for both and the kind of fit (clearance, transition, interference) with its clearance range, or tolerance "H7" / "k6" for one size range. Without a fit or tolerance: the common fits and what they are for. Model machined parts at mid (the middle of the band); for 3D printing add clearance on top (printers do not hold IT7). Pair with a fit check in set_checks to keep modelled bores and shafts in their classes. Bearing seats: shaft k6/j6 (rotating inner ring), housing H7.',
  args: z.object({
    nominal: z.number().positive().max(500).optional().describe('Nominal diameter, mm'),
    fit: z.string().optional().describe('"H7/g6": hole class / shaft class'),
    tolerance: z.string().optional().describe('One class: "H7" (hole) or "g6" (shaft)'),
  }),
  examples: [{ nominal: 8, fit: 'H7/g6' }, { nominal: 22, tolerance: 'H7' }, {}],
  async run(_ctx, a) {
    if (!a.fit && !a.tolerance) return { common_fits: COMMON_FITS, keys_din6885: KEYS }
    if (a.nominal === undefined) throw new Error('give nominal (the diameter in mm)')
    if (a.tolerance) return limits(a.tolerance, a.nominal)
    const m = /^\s*([A-Za-z]{1,2}\d{1,2})\s*\/\s*([A-Za-z]{1,2}\d{1,2})\s*$/.exec(a.fit!)
    if (!m) throw new Error(`fit "${a.fit}" must be "hole/shaft", e.g. "H7/g6"`)
    return fit(a.nominal, m[1], m[2])
  },
})

define({
  name: 'mass_properties',
  group: 'query',
  kind: 'query',
  description:
    'Volume, mass, center of mass and moments of inertia (kg·mm² about axes through the center of mass, parallel to X, Y, Z) of bodies, and the total mass with its center. Density per body comes from the body\'s material (set_material density, assign_material), else the catalogue mass of bought std_parts (battery, battery_holder, servo), else density here. Use it for weight budgets, balance (where the center of mass sits over the feet or the pivot) and motor sizing (torque = inertia × angular acceleration). Mesh bodies give mass and center but no inertia.',
  args: z.object({
    names: z.array(featureRef).min(1).optional().describe('Bodies (default: every visible body except board parts)'),
    density: z.number().positive().max(25).optional().describe('g/cm³ for bodies without a material density (PLA 1.24, aluminium 2.70, steel 7.85)'),
  }),
  examples: [{ names: ['arm', 'base'], density: 1.24 }],
  async run(ctx, a) {
    const build = await ctx.kernel.build()
    const names = a.names ?? bodies(ctx.doc).map((f) => f.name).filter((n) => build.bodies.includes(n))
    const items = names.map((name) => {
      const f = ctx.doc.features.find((x) => x.name === name)
      const mat = f?.material ? ctx.doc.materials?.find((m) => m.name === f.material) : undefined
      if (mat?.density !== undefined) return { name, density: mat.density, from: `material ${mat.name}` }
      // Bought parts (batteries, holders, servos): the catalogue mass, spread over the solid (density 1 here, scaled below).
      if (catalogueMass(ctx.doc, name)) return { name, density: 1, from: 'catalogue' }
      if (a.density !== undefined) return { name, density: a.density, from: 'argument' }
      return { name }
    })
    const list = (await ctx.kernel.massProps(items)) as { name: string; mass?: number; center_of_mass?: number[]; inertia?: number[]; density?: number; density_from?: string }[]
    for (const x of list) {
      const cm = x.density_from === 'catalogue' ? catalogueMass(ctx.doc, x.name) : undefined
      if (!cm || !x.mass) continue
      const k = cm.mass / x.mass
      x.mass = cm.mass
      x.density = Math.round(x.density! * k * 1000) / 1000
      x.density_from = cm.what
      if (x.inertia) x.inertia = x.inertia.map((v) => Math.round(v * k * 10000) / 10000)
    }
    const weighed = list.filter((x) => x.mass !== undefined && x.center_of_mass)
    const total = weighed.reduce((s, x) => s + x.mass!, 0)
    const com = total > 0 ? [0, 1, 2].map((i) => Math.round((weighed.reduce((s, x) => s + x.mass! * x.center_of_mass![i], 0) / total) * 1000) / 1000) : undefined
    const missing = list.filter((x) => x.mass === undefined).map((x) => x.name)
    return {
      bodies: list,
      ...(weighed.length ? { total_mass: Math.round(total * 1000) / 1000, center_of_mass: com, units: { mass: 'g', inertia: 'kg·mm²', length: 'mm' } } : {}),
      ...(missing.length ? { no_density: missing, hint: 'give density, or set_material with density and assign_material, to weigh these' } : {}),
    }
  },
})
