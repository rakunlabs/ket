// The CAD commands. Each feature command adds a feature, or replaces the
// feature of the same name when replace is true, so a model can redefine a
// part without deleting and re-adding everything that depends on it.

import { z } from 'zod'

import { type Doc, type Feature, cloneDoc, dependsOn, findFeature, inputsOf, refsOf, sketchesOf, withConfiguration } from './doc'
import { namesIn } from './expr'
import { pruneLDrawFiles } from './ldraw-files'
import { define } from './registry'
import { dropFromRig, renameInRig } from './rig'
import { checkDef, common, expr, featureName, featureRef, ident, placement, plane, profile, selector, vec2, vec3 } from './schema'
import { mateSchema } from './mates'

const replace = z
  .boolean()
  .optional()
  .describe('Replace the existing feature with this name, keeping its position in the list (default false: fail if the name exists)')

const anchor = z.enum(['min', 'center', 'max'])


export function upsert(doc: Doc, f: Feature, replaceIt: boolean | undefined): { doc: Doc; summary: string } {
  const next = cloneDoc(doc)
  for (const s of sketchesOf(f)) {
    if (!next.sketches.some((x) => x.name === s)) {
      throw new Error(`sketch "${s}" does not exist; sketches are: ${next.sketches.map((x) => x.name).join(', ') || '(none yet; create one with sketch)'}`)
    }
  }
  const i = next.features.findIndex((x) => x.name === f.name)
  if (i >= 0) {
    if (!replaceIt) {
      throw new Error(`a feature named "${f.name}" exists (${next.features[i].type}); pick another name, or pass replace: true to redefine it`)
    }
    next.features[i] = f
    return { doc: next, summary: `replaced ${f.type} ${f.name}` }
  }
  for (const input of dependsOn(f, next)) {
    if (!findFeature(next, input)) {
      const known = next.features.map((x) => x.name)
      throw new Error(`"${input}" does not exist; features are: ${known.join(', ') || '(none yet)'}`)
    }
  }
  next.features.push(f)
  return { doc: next, summary: `added ${f.type} ${f.name}` }
}

/** Removes undefined fields so the stored op and document stay compact. */
export function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
}

export function featureCommand<S extends z.ZodRawShape>(
  name: string,
  type: Feature['type'],
  description: string,
  shape: S,
  examples: z.input<z.ZodObject<S & typeof common & { replace: typeof replace }>>[],
) {
  const args = z.object({ ...common, ...shape, replace })
  define({
    name,
    group: 'cad',
    kind: 'mutate',
    description,
    args,
    examples,
    apply(doc, a) {
      const { replace: r, ...rest } = a as Record<string, unknown> & { replace?: boolean }
      return upsert(doc, compact({ ...rest, type }) as unknown as Feature, r)
    },
  })
}

// ── Parameters ──────────────────────────────────────────────────────────

define({
  name: 'set_parameters',
  group: 'params',
  kind: 'mutate',
  description:
    'Create or update named parameters. Values are numbers (mm, degrees) or expressions over other parameters. Use parameters for every dimension that matters (board size, wall, clearance) so the design stays editable: change one and every feature that uses it rebuilds.',
  args: z.object({
    parameters: z
      .array(
        z.object({
          name: ident,
          expr: expr,
          unit: z.string().optional(),
          description: z.string().optional(),
        }),
      )
      .min(1),
  }),
  examples: [
    {
      parameters: [
        { name: 'board_w', expr: 50, description: 'PCB width' },
        { name: 'wall', expr: 2 },
        { name: 'case_w', expr: 'board_w + 2*wall + 1' },
      ],
    },
  ],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const changed: string[] = []
    for (const p of a.parameters) {
      const entry = compact({ name: p.name, expr: p.expr, unit: p.unit, description: p.description })
      const i = next.parameters.findIndex((x) => x.name === p.name)
      if (i >= 0) next.parameters[i] = { ...next.parameters[i], ...entry }
      else next.parameters.push(entry)
      changed.push(`${p.name}=${p.expr}`)
    }
    return { doc: next, summary: `set ${changed.join(', ')}` }
  },
})

define({
  name: 'delete_parameters',
  group: 'params',
  kind: 'mutate',
  description: 'Delete parameters. Fails while a parameter, feature or check still uses one of them.',
  args: z.object({ names: z.array(z.string()).min(1) }),
  apply(doc, a) {
    const next = cloneDoc(doc)
    const drop = new Set(a.names)
    const users: string[] = []
    const scan = (owner: string, v: unknown) => {
      if (typeof v === 'string') {
        try {
          for (const n of namesIn(v)) if (drop.has(n)) users.push(`${owner} uses ${n}`)
        } catch {
          // not an expression
        }
      } else if (Array.isArray(v)) v.forEach((x) => scan(owner, x))
      else if (v && typeof v === 'object') for (const x of Object.values(v)) scan(owner, x)
    }
    for (const p of next.parameters) if (!drop.has(p.name)) scan(`parameter ${p.name}`, p.expr)
    for (const c of next.configurations ?? []) for (const [k, v] of Object.entries(c.values)) if (!drop.has(k)) scan(`configuration ${c.name} (${k})`, v)
    for (const f of next.features) scan(`feature ${f.name}`, { ...f, name: undefined, target: undefined, tools: undefined })
    for (const c of next.checks) scan(`check ${c.name}`, c)
    if (users.length) throw new Error(`cannot delete: ${users.join('; ')}`)
    const missing = a.names.filter((n) => !next.parameters.some((p) => p.name === n))
    if (missing.length) throw new Error(`no parameter ${missing.join(', ')}`)
    next.parameters = next.parameters.filter((p) => !drop.has(p.name))
    // Configurations stop overriding what is gone.
    for (const c of next.configurations ?? []) for (const k of Object.keys(c.values)) if (drop.has(k)) delete c.values[k]
    return { doc: next, summary: `deleted parameters ${a.names.join(', ')}` }
  },
})

define({
  name: 'set_configuration',
  group: 'params',
  kind: 'mutate',
  description:
    'Create or update a configuration: a named variant of the design whose values replace those of the base parameters (e.g. "esp32s3" with board_w 52, "esp32c3" with board_w 40). Only existing parameters can be overridden; values are numbers or expressions like any parameter. Merges into an existing configuration with this name (pass replace: true to start it over). The design keeps building with the base parameters until use_configuration picks one. Verify every variant with run_checks configurations: "all".',
  args: z.object({
    name: ident,
    values: z.record(z.string(), expr).describe('Parameter name → value in this configuration'),
    note: z.string().optional(),
    replace: z.boolean().optional().describe('Replace the configuration instead of merging into it'),
  }),
  examples: [{ name: 'large', values: { board_w: 80, wall: 2.4 }, note: 'Bigger board, thicker walls' }],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const unknown = Object.keys(a.values).filter((k) => !next.parameters.some((p) => p.name === k))
    if (unknown.length) throw new Error(`no parameter ${unknown.join(', ')}; a configuration only overrides existing parameters (add them with set_parameters first)`)
    next.configurations ??= []
    const i = next.configurations.findIndex((c) => c.name === a.name)
    const old = i >= 0 && !a.replace ? next.configurations[i] : undefined
    const entry = compact({ name: a.name, values: { ...(old?.values ?? {}), ...a.values }, note: a.note ?? old?.note })
    if (i >= 0) next.configurations[i] = entry
    else next.configurations.push(entry)
    const n = Object.keys(entry.values).length
    return { doc: next, summary: `${i >= 0 ? 'updated' : 'added'} configuration ${a.name} (${n} value${n === 1 ? '' : 's'})` }
  },
})

define({
  name: 'use_configuration',
  group: 'params',
  kind: 'mutate',
  description: 'Build the design with a configuration (its values replace the base parameters), or with the base parameters when name is omitted. Everything rebuilds: features, the board, checks. Exports use it too.',
  args: z.object({ name: z.string().optional().describe('Configuration name; omit for the base parameters') }),
  apply(doc, a) {
    const next = withConfiguration(cloneDoc(doc), a.name)
    return { doc: next, summary: a.name ? `building with configuration ${a.name}` : 'building with the base parameters' }
  },
})

define({
  name: 'delete_configurations',
  group: 'params',
  kind: 'mutate',
  description: 'Delete configurations. When the active one goes, the design builds with the base parameters again.',
  args: z.object({ names: z.array(z.string()).min(1) }),
  apply(doc, a) {
    const next = cloneDoc(doc)
    const missing = a.names.filter((n) => !next.configurations?.some((c) => c.name === n))
    if (missing.length) throw new Error(`no configuration ${missing.join(', ')}`)
    next.configurations = next.configurations!.filter((c) => !a.names.includes(c.name))
    if (!next.configurations.length) delete next.configurations
    if (next.configuration && a.names.includes(next.configuration)) delete next.configuration
    return { doc: next, summary: `deleted configurations ${a.names.join(', ')}` }
  },
})

// ── Groups ──────────────────────────────────────────────────────────────

define({
  name: 'set_group',
  group: 'cad',
  kind: 'mutate',
  description:
    'Create or replace a named group of bodies that belong together: a printed shell with the clear windows printed into it (multi-material), a lid with its buttons. Groups change no geometry; export groups: ["<name>"] downloads every body of a group in one file (3MF keeps one object per body, ready for its own filament), and the Export menu offers them. A body can be in several groups. Groups follow rename_feature; deleted bodies leave them.',
  args: z.object({
    name: ident,
    bodies: z.array(featureRef).min(1).describe('Body names, e.g. ["front_shell", "eye_cap_l"]; "board" and "part_*" bodies too'),
    note: z.string().optional(),
  }),
  examples: [{ name: 'top_print', bodies: ['front_shell', 'eye_cap_l', 'eye_cap_r'], note: 'orange shell with clear eyes, printed together' }],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const known = new Set([...next.features.map((f) => f.name), ...(next.pcb ? ['board', ...next.pcb.components.map((c) => `part_${c.ref}`)] : [])])
    const unknown = a.bodies.filter((b) => !known.has(b))
    if (unknown.length) throw new Error(`no body ${unknown.join(', ')}; get_document lists the bodies`)
    const consumed = new Set(next.features.flatMap(inputsOf))
    const inner = a.bodies.filter((b) => consumed.has(b))
    if (inner.length) throw new Error(`${inner.join(', ')} ${inner.length === 1 ? 'is' : 'are'} consumed by a later feature and not a body; group the final result instead`)
    const entry = compact({ name: a.name, bodies: [...new Set(a.bodies)], note: a.note })
    next.groups ??= []
    const i = next.groups.findIndex((g) => g.name === a.name)
    if (i >= 0) next.groups[i] = entry
    else next.groups.push(entry)
    return { doc: next, summary: `${i >= 0 ? 'updated' : 'added'} group ${a.name}: ${entry.bodies.join(', ')}` }
  },
})

define({
  name: 'delete_groups',
  group: 'cad',
  kind: 'mutate',
  description: 'Delete body groups by name. The bodies stay.',
  args: z.object({ names: z.array(z.string()).min(1) }),
  apply(doc, a) {
    const next = cloneDoc(doc)
    const missing = a.names.filter((n) => !next.groups?.some((g) => g.name === n))
    if (missing.length) throw new Error(`no group ${missing.join(', ')}; groups are: ${next.groups?.map((g) => g.name).join(', ') || '(none)'}`)
    next.groups = next.groups!.filter((g) => !a.names.includes(g.name))
    if (!next.groups.length) delete next.groups
    return { doc: next, summary: `deleted groups ${a.names.join(', ')}` }
  },
})

// ── Primitives ──────────────────────────────────────────────────────────

featureCommand(
  'box',
  'box',
  'Add a box. By default it is centered on X and Y and sits on Z=0 (from z=0 to z=size[2]). Set center to choose per axis: [true,true,false] is the default, true centers all axes, false puts the corner at the origin.',
  {
    size: vec3.describe('[x, y, z] size in mm'),
  center: z.union([z.boolean(), z.tuple([z.boolean(), z.boolean(), z.boolean()])]).optional(),
    ...placement,
  },
  [{ name: 'case_body', size: ['case_w', 'case_d', 'case_h'] }, { name: 'tab', size: [10, 5, 2], translate: [20, 0, 0] }],
)

featureCommand(
  'cylinder',
  'cylinder',
  'Add a cylinder. Its base circle is centered on the origin and it extends along +axis (default Z) by h.',
  { r: expr.describe('Radius'), h: expr.describe('Height'), axis: z.enum(['X', 'Y', 'Z']).optional(), ...placement },
  [{ name: 'standoff', r: 2.5, h: 'standoff_h', translate: [20, 15, 'wall'] }],
)

featureCommand('sphere', 'sphere', 'Add a sphere centered on the origin.', { r: expr, ...placement }, [{ name: 'knob', r: 5, translate: [0, 0, 20] }])

const blobPos = vec3
const blobShared = {
  op: z.enum(['union', 'cut', 'intersect']).optional().describe('union adds (default); cut carves it out of what came before (an eye socket, a mouth); intersect keeps the overlap'),
  blend: expr.optional().describe('Blend radius with the parts before it, mm: how far the join is smoothed (a neck into a head: 10-30% of the smaller size; 0 = a sharp join)'),
  mirror: z.enum(['X', 'Y', 'Z']).optional().describe('Also add the part mirrored across the plane through the origin normal to this axis: both arms, both ears, both eyes'),
}
featureCommand(
  'blob',
  'blob',
  'An organic shape: spheres, ellipsoids, capsules (tapered with r2), rounded boxes and tori joined with smooth blends, as a sculptor blocks a figure: characters, animals, plants, trees, rocks, food, cushions, terrain props. Parts join in order; blend sets how softly each melts into what came before; op cut carves; mirror adds the other side. The field is meshed into a closed mesh body (boolean, transform, checks, export_game all work on it; fillet/shell need B-rep bodies). noise roughens the surface (bark, stone). Build big masses first, then limbs and details; check with render from several sides. Moving parts (a jaw, a door, wheels) must be separate bodies.',
  {
    parts: z
      .array(
        z.discriminatedUnion('shape', [
          z.object({ shape: z.literal('sphere'), at: blobPos, r: expr, ...blobShared }),
          z.object({ shape: z.literal('ellipsoid'), at: blobPos, radii: vec3.describe('Half sizes along X, Y, Z, mm'), rotate: vec3.optional(), ...blobShared }),
          z.object({ shape: z.literal('capsule'), a: blobPos, b: blobPos, r: expr.describe('Radius at a'), r2: expr.optional().describe('Radius at b (tapered: a limb, a horn, a branch)'), ...blobShared }),
          z.object({ shape: z.literal('box'), at: blobPos.describe('Center'), size: vec3, round: expr.optional().describe('Edge radius, mm'), rotate: vec3.optional(), ...blobShared }),
          z.object({ shape: z.literal('torus'), at: blobPos, R: expr.describe('Ring radius'), r: expr.describe('Tube radius'), rotate: vec3.optional().describe('Default: the ring lies in XY'), ...blobShared }),
        ]),
      )
      .min(1)
      .describe('Primitives in order; positions in mm'),
    resolution: expr.optional().describe('Mesh edge length, mm (default about 1/60 of the size); smaller is finer and slower'),
    noise: z.object({ amp: expr.describe('Bumps up to this many mm'), scale: expr.describe('Feature size of the bumps, mm'), seed: z.number().int().optional() }).optional().describe('Roughen the surface: bark, rock, skin'),
    ...placement,
  },
  [
    {
      name: 'snowman',
      parts: [
        { shape: 'sphere', at: [0, 0, 60], r: 60 },
        { shape: 'sphere', at: [0, 0, 150], r: 42, blend: 15 },
        { shape: 'sphere', at: [0, 0, 215], r: 30, blend: 10 },
        { shape: 'capsule', a: [0, -28, 215], b: [0, -60, 212], r: 6, r2: 1.5, blend: 3 },
        { shape: 'sphere', at: [12, -25, 225], r: 4, op: 'cut', blend: 1, mirror: 'X' },
      ],
    },
    {
      name: 'tree',
      parts: [
        { shape: 'capsule', a: [0, 0, 0], b: [0, 0, 900], r: 90, r2: 50 },
        { shape: 'capsule', a: [0, 0, 600], b: [350, 0, 1000], r: 45, r2: 20, blend: 60 },
        { shape: 'ellipsoid', at: [0, 0, 1350], radii: [650, 600, 500], blend: 120 },
      ],
      noise: { amp: 30, scale: 180 },
    },
  ],
)

featureCommand(
  'extrude',
  'extrude',
  'Extrude a closed 2D outline into a solid. Either sketch (a constrained sketch, see the sketch command; holes inside the outline stay holes) or a quick profile on a plane (rect with optional corner r, circle, slot, polygon), or a 2D drawing file: profile { kind: "svg" | "dxf", url or text } turns a logo, a laser-cut outline or a gasket drawing into the outline (holes inside outlines stay holes; layer / id pick part of it; fit sets the width in mm). XY extrudes along +Z from z=offset, XZ along +Y, YZ along +X; a negative distance goes the other way; symmetric centers it on the sketch plane.',
  {
    sketch: z.string().optional().describe('Name of a sketch; its plane and offset are used'),
    plane: plane.optional().describe('With profile: sketch plane'),
    offset: expr.optional().describe('With profile: distance of the sketch plane from the origin along its normal'),
    profile: profile.optional(),
    distance: expr.describe('Extrusion length; negative goes the other way'),
    symmetric: z.boolean().optional().describe('Extrude distance/2 to both sides'),
    ...placement,
  },
  [
    { name: 'plate', sketch: 'plate_outline', distance: 'plate_t' },
    { name: 'lid', plane: 'XY', offset: 'case_h', profile: { kind: 'rect', w: 'case_w', h: 'case_d', r: 3 }, distance: 2 },
    { name: 'usb_hole', plane: 'YZ', offset: -40, profile: { kind: 'slot', length: 9.5, width: 3.5, center: [0, 6] }, distance: 10 },
    { name: 'logo', plane: 'XY', offset: 'case_h', profile: { kind: 'svg', url: 'ket:asset/0b6e/logo.svg', fit: 30, center: [0, 0] }, distance: 0.6 },
    { name: 'gasket', plane: 'XY', profile: { kind: 'dxf', url: 'ket:asset/7f21/gasket.dxf', layer: 'CUT' }, distance: 1.5 },
  ],
)

featureCommand(
  'revolve',
  'revolve',
  'Revolve a closed outline (sketch or profile) about an axis through the origin that lies in its plane: XZ sketches about Z (lathe-like parts: knobs, bushings) or X, XY about X or Y, YZ about Y or Z. The outline must not cross the axis.',
  {
    sketch: z.string().optional(),
    plane: plane.optional(),
    profile: profile.optional(),
    axis: z.enum(['X', 'Y', 'Z']),
    angle: expr.optional().describe('Degrees, default 360'),
    ...placement,
  },
  [{ name: 'knob', sketch: 'knob_profile', axis: 'Z' }],
)

define({
  name: 'loft',
  group: 'cad',
  kind: 'mutate',
  description:
    'Blend a solid through 2 or more cross-sections in order (e.g. a rectangle at the base to a circle at the top: funnels, transitions, tapered bosses). Each section is a sketch or a profile on a plane with an offset; sections are usually parallel and spaced along the normal. Each must be one closed loop without holes (cut holes afterwards). ruled: straight faces between sections instead of a smooth blend.',
  args: z.object({
    ...common,
    sections: z
      .array(
        z.object({
          sketch: z.string().optional().describe('Name of a sketch'),
          plane: plane.optional(),
          offset: expr.optional().describe('Distance of the plane from the origin along its normal'),
          profile: profile.optional(),
        }),
      )
      .min(2),
    ruled: z.boolean().optional(),
    ...placement,
    replace,
  }),
  examples: [
    {
      name: 'funnel',
      sections: [
        { plane: 'XY', offset: 0, profile: { kind: 'rect', w: 30, h: 30, r: 2 } },
        { plane: 'XY', offset: 25, profile: { kind: 'circle', r: 6 } },
      ],
    },
  ],
  apply(doc, a) {
    const { replace: r, ...rest } = a
    return upsert(doc, compact({ ...rest, type: 'loft' }) as unknown as Feature, r)
  },
})

define({
  name: 'sweep',
  group: 'cad',
  kind: 'mutate',
  description:
    'Sweep a cross-section along a 3D path (cable channels, handles, bent rods, gaskets). The path goes straight through the points; bend rounds every corner with that radius (recommended, sharp corners are mitered). The cross-section (profile or sketch, in its own u/v coordinates) is centered on the first point, perpendicular to the first segment; u is horizontal (perpendicular to the path and Z) and v is up. One loop without holes: for a tube sweep the inner profile too and cut it.',
  args: z.object({
    ...common,
    profile: profile.optional(),
    sketch: z.string().optional().describe('Use a sketch\'s outline as the cross-section (its plane is ignored)'),
    path: z.array(vec3).min(2).describe('Path points [x, y, z] in order'),
    bend: expr.optional().describe('Corner radius of the path; 0 = sharp'),
    smooth: z.boolean().optional().describe('Run a smooth curve through the points instead of straight runs (a hose, a cable, a curved handle); not with bend. Its bends must stay wider than half the cross-section'),
    ...placement,
    replace,
  }),
  examples: [
    {
      name: 'handle',
      profile: { kind: 'circle', r: 4 },
      path: [
        [-30, 0, 0],
        [-30, 0, 25],
        [30, 0, 25],
        [30, 0, 0],
      ],
      bend: 8,
    },
  ],
  apply(doc, a) {
    const { replace: r, ...rest } = a
    return upsert(doc, compact({ ...rest, type: 'sweep' }) as unknown as Feature, r)
  },
})

// ── Operations ──────────────────────────────────────────────────────────

const num1 = expr
define({
  name: 'gear',
  group: 'cad',
  kind: 'mutate',
  description:
    'Add an involute gear: spur, helical, herringbone, internal (ring), rack, worm or bevel. Size: module (tooth size; pitch diameter = module × teeth) and teeth; width is the face width along the axis. Place the first gear of a train with center, axis and rotation; every other gear uses mesh: { with: "<earlier gear>", angle } (angle in degrees around the partner, or toward [x,y,z]) and gets its center, axis, hand and tooth phase solved so the teeth interlock, or coaxial: { with, offset } to share a shaft (compound trains). Then the whole train turns from one parameter: make the first gear\'s rotation an expression (e.g. "crank") and change it. Worm: teeth = starts, length, diameter; its wheel meshes with it as kind "helical" and gets the lead angle as helix. Bevel: pair_teeth = teeth of its mate (90° shafts; teeth are tapered involutes, fine for prints and models). Rack: length, meshes with a spur gear and slides. Optional: bore, hub, shaft, lightening holes, profile_shift for few teeth, backlash. get_gears lists ratios and diameters.',
  args: z.object({
    ...common,
    kind: z.enum(['spur', 'helical', 'herringbone', 'internal', 'rack', 'worm', 'bevel']),
    teeth: num1.optional().describe('Teeth; for a worm the number of starts (1-6); not needed for a rack'),
    module: num1.describe('Module in mm (0.5..3 for printed gears; ≥ 1 for FDM). Meshing gears share it; a worm pair uses the axial module'),
    width: num1.optional().describe('Face width along the axis (rack: across it). Not for worms'),
    length: num1.optional().describe('Worm or rack length'),
    pressure_angle: num1.optional().describe('Degrees, default 20'),
    helix: num1.optional().describe('Helical/herringbone helix angle, degrees (default 20; + right hand, − left). A mate gets the opposite hand by itself'),
    hand: z.enum(['right', 'left']).optional().describe('Worm thread hand (default right)'),
    profile_shift: z.union([num1, z.literal('auto')]).optional().describe('Profile shift coefficient x (-0.8..0.8); "auto" picks the smallest shift that avoids undercut (for pinions under 17 teeth)'),
    backlash: num1.optional().describe('Play between teeth, mm (default 0.04·module + 0.03)'),
    diameter: num1.optional().describe('Worm pitch diameter (default 8 × module)'),
    pair_teeth: num1.optional().describe('Bevel: teeth of the mating bevel (sets the cone angle for 90° shafts)'),
    cone_angle: num1.optional().describe('Bevel: pitch cone angle, degrees (instead of pair_teeth)'),
    bore: num1.optional().describe('Shaft hole diameter'),
    hub: z.object({ d: num1, length: num1 }).optional().describe('Boss on the +axis side (bevels: on the back)'),
    shaft: z.object({ d: num1, length: num1 }).optional().describe('A solid shaft through the gear, centered on it'),
    holes: z.object({ count: num1, d: num1, at: num1.optional().describe('Radius of the hole circle (default midway)') }).optional().describe('Lightening holes in the web'),
    rim: num1.optional().describe('Internal gear: outside diameter of the ring; rack: thickness behind the roots'),
    center: vec3.optional().describe('First gear only: center (mid-face; back face for bevels)'),
    axis: z.enum(['X', 'Y', 'Z', '-X', '-Y', '-Z']).optional().describe('First gear only: axis direction (default Z)'),
    rotation: num1.optional().describe('First gear only: rotation about its axis, degrees; drive the train with an expression'),
    travel: num1.optional().describe('First gear only (a free rack): position along its length'),
    mesh: z
      .object({
        with: featureRef.describe('An earlier gear'),
        angle: num1.optional().describe('Where around the partner, degrees in its plane (0 = its reference direction)'),
        toward: vec3.optional().describe('Or: a direction from the partner center toward this gear'),
      })
      .optional(),
    coaxial: z
      .object({ with: featureRef, offset: num1.optional().describe('Along the shared axis, mm'), phase: num1.optional().describe('Extra rotation, degrees') })
      .optional()
      .describe('Same shaft as an earlier gear: turns with it'),
    replace,
  }),
  examples: [
    { name: 'drive', kind: 'spur', teeth: 20, module: 1.5, width: 6, bore: 5, rotation: 'crank' },
    { name: 'idler', kind: 'spur', teeth: 32, module: 1.5, width: 6, bore: 5, mesh: { with: 'drive', angle: 0 } },
    { name: 'worm', kind: 'worm', teeth: 1, module: 1.5, length: 30, diameter: 14, axis: 'X', rotation: 'crank' },
    { name: 'wheel', kind: 'helical', teeth: 30, module: 1.5, width: 8, mesh: { with: 'worm', toward: [0, 0, 1] } },
  ],
  apply(doc, a) {
    const { replace: r, ...rest } = a
    const ref = a.mesh?.with ?? a.coaxial?.with
    if (ref) {
      const p = doc.features.find((f) => f.name === ref)
      if (!p) throw new Error(`no gear "${ref}"; gears are: ${doc.features.filter((f) => f.type === 'gear').map((f) => f.name).join(', ') || '(none yet; place the first gear with center and axis)'}`)
      if (p.type !== 'gear') throw new Error(`"${ref}" is a ${p.type}, not a gear`)
    }
    return upsert(doc, compact({ ...rest, type: 'gear' }) as unknown as Feature, r)
  },
})

// ── Operations (boolean, fillet, ...) ───────────────────────────────────

define({
  name: 'text',
  group: 'cad',
  kind: 'mutate',
  description:
    'Lettering as real geometry: the outline of a text extruded by depth from a plane (raised labels, engraved serials, embossed logos that must print or machine). size is the cap height in mm; at is where the middle of the text sits in plane coordinates (u, v as in sketch); anchor picks which end of the text is at at. Union it onto a body to raise it, or give a negative depth / cut it to engrave. For printed-on labels that need no geometry use add_decal.',
  args: z.object({
    ...common,
    text: z.string().min(1).max(200),
    size: expr.describe('Cap height in mm (≥ 1.5 for FDM, ≥ 0.6 for resin)'),
    depth: expr.describe('Extrusion along the plane normal; negative goes the other way'),
    plane,
    offset: expr.optional().describe('Distance of the plane from the origin along its normal'),
    at: vec2.optional().describe('[u, v] of the text anchor in plane coordinates (default [0, 0])'),
    anchor: z.enum(['center', 'left', 'right']).optional().describe('Which part of the text sits at at (default center); vertically the cap height is centered'),
    angle: expr.optional().describe('Rotation in the plane, degrees counter-clockwise'),
    font: z.enum(['regular', 'bold']).optional().describe('Monospace font weight (default regular)'),
    ...placement,
    replace,
  }),
  examples: [
    { name: 'label', text: 'KET-01', size: 4, depth: 0.6, plane: 'XY', offset: 'case_h', at: [0, -10] },
    { name: 'serial_cut', text: 'SN 0042', size: 2.5, depth: -0.4, plane: 'XZ', offset: '-case_d/2', font: 'bold' },
  ],
  apply(doc, a) {
    const { replace: r, ...rest } = a
    return upsert(doc, compact({ ...rest, type: 'text' }) as unknown as Feature, r)
  },
})

featureCommand(
  'boolean',
  'boolean',
  'Combine features: union merges the tools into the target, cut subtracts them, intersect keeps the common volume. Inputs are consumed: only the result is a visible body. To cut a hole, first add the tool body (box, cylinder, extrude), then cut it from the target. A union of parts that do not touch (keys, wheels) is one body of separate solids: pass separate: true to say that is intended.',
  {
    op: z.enum(['union', 'cut', 'intersect']),
    target: featureRef,
    tools: z.array(featureRef).min(1),
    separate: z.boolean().optional().describe('union: the parts are meant to stay separate solids; skips the "does not touch" warnings'),
    paint: z
      .record(featureRef, z.number().int().min(1).max(16))
      .optional()
      .describe('Slicer paint (3MF) for the faces a tool leaves, as a filament number per tool, e.g. {"notch_1": 2}: a cut pocket or finger notch prints in that filament. Without it new faces take the paint of nearby faces. Only for painted mesh bodies (imported 3MF)'),
  },
  [{ name: 'case_open', op: 'cut', target: 'case_shell', tools: ['usb_hole', 'led_hole'] }],
)

featureCommand(
  'fillet',
  'fillet',
  'Round edges of a feature with radius r. Select edges with a selector; without one all edges are rounded. Fillet last when you can: shell and cuts on filleted bodies fail more often.',
  { target: featureRef, r: expr, edges: selector.optional() },
  [{ name: 'case_round', target: 'case_body', r: 3, edges: { where: '|Z' } }],
)

featureCommand(
  'chamfer',
  'chamfer',
  'Bevel edges of a feature by distance d. Select edges with a selector; without one all edges are chamfered.',
  { target: featureRef, d: expr, edges: selector.optional() },
  [{ name: 'base_chamfer', target: 'case_body', d: 0.5, edges: { where: '<Z' } }],
)

featureCommand(
  'shell',
  'shell',
  'Hollow a solid into walls of the given thickness, removing the faces picked by open (default the top face, ">Z"). Walls grow inwards, so outer dimensions stay.',
  { target: featureRef, thickness: expr, open: selector.optional() },
  [{ name: 'case_shell', target: 'case_round', thickness: 'wall', open: { where: '>Z' } }],
)

// ── Mechanical features ─────────────────────────────────────────────────

const faceSel = selector.describe('One flat face of target the holes start from, e.g. { where: ">Z" } for the top; they go in along its normal. Positions at are (u, v) on that face from its center, as for a sketch on a face')
const metric = z.enum(['M2', 'M2.5', 'M3', 'M4', 'M5', 'M6'])

featureCommand(
  'hole',
  'hole',
  'Drill screw holes into a face of a body: plain (clearance hole, ISO 273 normal fit by default), counterbore (room for a socket head cap screw, ISO 4762), countersink (90° for a flat head, ISO 10642), tapped (tap drill for a thread cut later or a self-tapping screw in plastic) or insert (heat-set insert hole, M2..M5, its length + 0.5 deep). size (M2..M6) sets the diameters; d overrides the hole diameter. Through the whole body unless depth is given. clearance adds to every diameter for 3D printing (0.1..0.2 mm). The face is found by selector on every rebuild. Holes that fasten one part to another are a stack: drill the first part on a face (counterbore / plain), then give each next part a hole with from: "<that hole>" instead of face/at: it follows those axes as built (also after the part moved) and is drilled where each axis meets this target (default through; tapped 2 × d deep, insert its length + 0.5), so the holes always line up. Then fasteners holes: "<first hole>" puts the screws in. list_holes shows the axes.',
  {
    target: featureRef,
    face: faceSel.optional().describe('One flat face of target the holes start from, e.g. { where: ">Z" }; they go in along its normal. Not with from'),
    at: z.array(vec2).min(1).max(200).optional().describe('Hole centers [u, v] on the face from its center: u along the part\'s own X (world X for an unmoved part; on a mated/instanced/turned part its X turned with it, so the same at fits every copy), v = normal × u. Not with from'),
    from: featureRef.optional().describe('A hole feature on the part this one is fastened to: use its axes (where that part is now) instead of face/at; the size defaults to its size'),
    kind: z.enum(['plain', 'counterbore', 'countersink', 'tapped', 'insert']).optional().describe('Default plain'),
    size: metric.optional(),
    d: expr.optional().describe('Hole diameter, mm (overrides the size)'),
    fit: z.enum(['close', 'normal']).optional().describe('Clearance fit for plain/counterbore/countersink (default normal)'),
    depth: expr.optional().describe('Depth below the face (with from: below where the axis enters target), mm; default through, with from: tapped 2 × d, insert its length + 0.5'),
    clearance: expr.optional().describe('Added to every diameter, mm (default 0)'),
  },
  [
    { name: 'lid_screws', target: 'lid', face: { where: '>Z' }, at: [[-16, -10], [16, -10], [-16, 10], [16, 10]], kind: 'countersink', size: 'M3', clearance: 0.15 },
    { name: 'base_inserts', target: 'base', from: 'lid_screws', kind: 'insert' },
  ],
)

featureCommand(
  'fasteners',
  'fasteners',
  'Put screws (or bolts) into every axis of a hole stack, as one body: holes is the first hole of the stack (where the heads go); hole features with from pointing to it (transitively) are the rest. Each screw sits on its hole axis with the head on the counterbore floor, flush in a countersink (countersunk ISO 10642) or on the face of a plain hole; washer adds a washer under the head, nut a nut (and washer) at the far end. length auto (default) takes the stack along the axis: into a tapped or insert hole at the end, the longest stock length (ISO 4762: M3 4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 25, 30, 35, 40) that does not bottom out (0.5 mm short of the end); through with a nut, the shortest that passes the nut by 1 mm. Warns when no hole continues the axis (the screw holds nothing), the stack ends in a clearance hole without a nut, a screw sticks out or bottoms out, or less than 1.5 × d is in a tapped hole. get_bom counts the screws, nuts and washers; list_holes shows the stack.',
  {
    holes: featureRef.describe('The first hole feature of the stack (counterbore / countersink / plain on the part the heads are on)'),
    kind: z.enum(['screw', 'bolt']).optional().describe('screw: socket head cap screw ISO 4762 (countersunk ISO 10642 in a countersink), default; bolt: hex bolt ISO 4014'),
    size: z.enum(['M2', 'M2.5', 'M3', 'M4', 'M5', 'M6', 'M8', 'M10', 'M12']).optional().describe('Default the hole\'s size'),
    length: z.union([expr, z.literal('auto')]).optional().describe('Length under the head (countersunk: overall), mm, or "auto" (default): from the stack, a stock length'),
    nut: z.boolean().optional().describe('A hex nut ISO 4032 at the far end of the stack (through clearance holes)'),
    washer: z.boolean().optional().describe('Washers ISO 7089 under the head (and the nut)'),
  },
  [
    { name: 'lid_fasteners', holes: 'lid_screws' },
    { name: 'bracket_bolts', holes: 'bracket_holes', nut: true, washer: true },
  ],
)

featureCommand(
  'insert_boss',
  'insert_boss',
  'Add bosses with holes for brass heat-set inserts (M2..M5, common short inserts) on a face of a body, or (height 0) holes straight into the face. The hole is the insert\'s melt diameter and its length + 0.5 mm deep; the boss is hole + 2 × wall unless d is given. Bosses overlap the face 0.3 mm so they fuse with it. Warns when the wall is thin or the hole goes through the part.',
  {
    target: featureRef,
    face: faceSel,
    at: z.array(vec2).min(1).max(200).describe('Boss centers [u, v] on the face'),
    size: z.enum(['M2', 'M2.5', 'M3', 'M4', 'M5']),
    height: expr.optional().describe('Boss height above the face, mm (default 0: holes in the face)'),
    d: expr.optional().describe('Boss outer diameter, mm'),
  },
  [{ name: 'base_bosses', target: 'base_shell', face: { where: '<Z', near: [0, 0, 2] }, at: [[-20, -12], [20, 12]], size: 'M3', height: 4 }],
)

featureCommand(
  'thread',
  'thread',
  'Make a metric thread (ISO 60° profile) as a solid along +axis (default Z) from the origin: external is the threaded rod; internal is a tool to cut a threaded hole with boolean. size (M2..M6) gives d and coarse pitch, or set d and pitch. clearance opens printed threads (default 0.15 mm radial for internal). lead_in takes the sharp thread start off both ends with a 45° chamfer (rod) or countersink (hole tool, from the tool ends: make the tool overhang the part by less than lead_in), so a nut starts from either end. Threads under M3 rarely print well: use a tapped hole or a heat-set insert. Heavy geometry: use few threads per part.',
  {
    kind: z.enum(['external', 'internal']),
    size: metric.optional(),
    d: expr.optional().describe('Major diameter, mm'),
    pitch: expr.optional().describe('Thread pitch, mm'),
    length: expr,
    clearance: expr.optional(),
    lead_in: expr.optional().describe('45° lead-in at both ends, mm (default 0): chamfer on a rod, countersink on a hole tool'),
    axis: z.enum(['X', 'Y', 'Z']).optional(),
    ...placement,
  },
  [
    { name: 'knob_thread', kind: 'external', size: 'M6', length: 12, translate: [0, 0, 5] },
    { name: 'toy_rod', kind: 'external', d: 40, pitch: 5, length: 160, lead_in: 3 },
  ],
)

featureCommand(
  'draft',
  'draft',
  'Taper faces by an angle (degrees) from a neutral plane, for molded or cast parts and for walls that release from a print bed or a mold. The faces keep their place where they cross the neutral plane (default XY at z = 0) and lean in as they go away from it along the plane normal (+Z for XY), so a part standing on the plane narrows upward and pulls out of a mold; a negative angle widens it. Select side walls, e.g. { where: "#Z" }. Apply before fillets and shells.',
  { target: featureRef, faces: selector, angle: expr, plane: plane.optional(), offset: expr.optional() },
  [{ name: 'case_draft', target: 'case_body', faces: { where: '#Z' }, angle: 2 }],
)

featureCommand(
  'snap_fit',
  'snap_fit',
  'A cantilever snap-fit: part hook is a beam standing on z = 0 (thickness along X from 0, width along Y centered, length up +Z) with a catch on +X at the top (flat underside that holds, 30° lead-in on top); place it with translate/rotate and union it with its part. part window (hook: the hook feature) is the matching opening, placed where the catch latches, to cut from the mating wall with boolean; it follows the hook\'s placement. Warns when the bending strain is above what PLA takes (about 3%).',
  {
    part: z.enum(['hook', 'window']),
    hook: featureRef.optional().describe('window: the snap_fit hook it takes'),
    length: expr.optional().describe('hook: beam length, mm (default 10)'),
    width: expr.optional().describe('hook: beam width (default 6)'),
    thickness: expr.optional().describe('hook: beam thickness (default 1.6)'),
    catch: expr.optional().describe('hook: catch overhang (default 1)'),
    catch_length: expr.optional().describe('hook: catch height along the beam (default 2)'),
    clearance: expr.optional().describe('window: gap around the catch (default 0.3)'),
    wall: expr.optional().describe('window: thickness of the wall it cuts through (default 2)'),
    ...placement,
  },
  [
    { name: 'lid_hook', part: 'hook', length: 8, thickness: 1.2, catch: 0.8, translate: [20, 0, 0] },
    { name: 'base_window', part: 'window', hook: 'lid_hook' },
  ],
)

featureCommand(
  'transform',
  'transform',
  'Move and/or rotate a copy of a feature; the original is consumed. align places the body by its bounding box instead of by hand-computed offsets: after rotate, the anchor point of its box (default the middle of the bottom) goes to align.to; translate is added after that. Use it to lay a part into a pocket ("center, center, min" at the pocket floor center) or stand it on the plate. mate places it by geometry instead: a connector on it (a face, a cylinder axis, a std_part connector) onto a connector of another body (fastened: on a face; concentric: shaft in a bore); list_connectors shows the frames and the result.',
  {
    target: featureRef,
    align: z
      .object({
        to: vec3.describe('Where the anchor point of the box goes, [x, y, z]; expressions allowed'),
        anchor: z.tuple([anchor, anchor, anchor]).optional().describe('Box point per axis X, Y, Z: min, center or max (default ["center", "center", "min"])'),
      })
      .optional(),
    mate: mateSchema.optional(),
    ...placement,
  },
  [
    { name: 'lid_placed', target: 'lid', translate: [0, 0, 30], rotate: [180, 0, 0] },
    { name: 'queen_in_pocket', target: 'queen', rotate: [0, 90, 0], align: { to: ['pocket_x', 'pocket_y', 'floor_z + 0.2'] } },
    { name: 'shaft_in', target: 'shaft', mate: { to: 'bearing_1', to_connector: { name: 'bore' }, connector: { face: { type: 'cylinder' } }, kind: 'concentric' } },
  ],
)

featureCommand(
  'instance',
  'instance',
  'Place another copy of a body without consuming it: the second (third, ...) of the same part in an assembly, e.g. four identical feet, two hinges. The source stays a body where it is; the instance follows it whenever it changes (edit the source once). Each instance is its own body for checks, measure, explode, motion joints and export (STEP writes one named product per instance). For a pattern that becomes one merged body, use pattern instead. mate places the copy by connectors (see transform).',
  { of: featureRef.describe('The body to place again'), mate: mateSchema.optional(), ...placement },
  [{ name: 'foot_2', of: 'foot', translate: [60, 0, 0] }],
)

featureCommand(
  'solids',
  'solids',
  'Take some of the separate solids of a body as a new body, without consuming it: one chess piece out of a printed set, one part of an imported plate. The source stays as it is. Pick them by near (the solid nearest a point), inBox (box centers inside [[x0,y0,z0],[x1,y1,z1]]), index (from list_solids) and largest (only the n biggest); without any, all solids (a copy). list_solids shows each solid with its index, box, center and volume. Works on mesh bodies (STL, 3MF) and B-rep bodies.',
  {
    source: featureRef.describe('The body to take solids from; it is not consumed'),
    pick: z
      .object({
        near: vec3.optional().describe('The solid nearest this point'),
        inBox: z.tuple([vec3, vec3]).optional().describe('Solids whose box center is inside this box'),
        index: z.array(z.number().int().min(0)).optional().describe('Indices from list_solids'),
        largest: z.number().int().min(1).optional().describe('Keep only the n largest by volume'),
      })
      .optional(),
  },
  [
    { name: 'queen', source: 'pieces', pick: { near: [120, 58, 10] } },
    { name: 'back_row', source: 'pieces', pick: { inBox: [[40, 45, 0], [220, 70, 50]] } },
  ],
)

featureCommand(
  'import',
  'import',
  'Bring in a real 3D model as a solid body you can place, check (inside, no_overlap, min_distance) and cut with. STEP (vendor or library model: a switch, a keycap, a dev board) becomes a B-rep solid. STL, OBJ, PLY (scans, MeshLab, Blender), 3MF (a print model, a slicer project) and GLB (glTF binary from Blender, a game engine or a 3D generator) become a triangle-mesh body: boolean (union/cut/intersect with any body), transform, pattern, mirror, checks, measure and STL/3MF export work on it even at hundreds of thousands of triangles (decimate makes a heavy scan lighter before booleans); fillet, chamfer, shell and face/edge selectors need B-rep bodies, so make cutting tools with box/extrude/sketch and cut them out of the mesh. url is an uploaded file ("ket:asset/<id>/<file>", from the Import model button in the UI; list them with list_assets) or https on an open model library: raw.githubusercontent.com (e.g. kiswitch/kiswitch for Cherry MX switches and Kailh hot-swap sockets, anhthang/dsa-keycap for keycaps, adafruit/Adafruit_CAD_Parts), gitlab.com (KiCad kicad-packages3D) or a vendor (files.seeedstudio.com). For a zip add #<file> to pick the model inside; for a 3MF with several objects add #<object id> or #<object name> (list_assets shows them). A GLB that is only placed keeps its textures, skeleton and animations through export_game; cut or combined, it has to be one closed solid. The model keeps its own origin and orientation (a 3MF object stays where the slicer placed it on the plate): measure it, then rotate (applied first) and translate it into place; scale converts units (0.0254 for inches... rarely needed).',
  {
    url: z.string().url().describe('ket:asset/<id>/<file> of an uploaded file, or https URL of a .step/.stp/.stl/.obj/.ply/.3mf/.glb file (or a zip with #file inside); #<object id or name> picks one object of a 3MF. OBJ: v/f lines, polygons triangulated, objects and groups merged; PLY: ASCII or binary with vertex and face elements. A 2D drawing (.svg, .dxf) is not a model: use it as an extrude profile'),
    scale: expr.optional().describe('Uniform scale about the file origin (default 1)'),
    ...placement,
  },
  [
    { name: 'mx_switch', url: 'https://raw.githubusercontent.com/kiswitch/kiswitch/main/library/3dmodels/3d-library.3dshapes/SW_Cherry_MX_PCB.stp', translate: [0, 0, 5] },
    { name: 'xiao', url: 'https://files.seeedstudio.com/wiki/XIAO-BLE/seeed-studio-xiao-nrf52840-3d-model.zip#XIAO-nRF52840 v15.step', rotate: [90, 0, 0] },
  ],
)

featureCommand(
  'decimate',
  'decimate',
  'Make a lighter triangle mesh of a body: a 3D scan, a heavy STL/OBJ/PLY, or a B-rep body (tessellated), simplified to a triangle budget (max_triangles: the coarsest result within it) or to a tolerance in mm (the largest allowed deviation from the surface). The result is a new mesh body and the target is consumed. Use it before booleans, checks and exports on meshes with hundreds of thousands of triangles: they get much faster. Refuses results that lose the shape (too few triangles, volume off by more than half) and warns when the volume changes by more than 2%. The feature status info (get_document, get_feature) says triangles before → after, the tolerance used and the volume change.',
  {
    target: featureRef.describe('The body to simplify (consumed)'),
    max_triangles: expr.optional().describe('Triangle budget, e.g. 20000 (a scan for booleans), 2000 (a preview)'),
    tolerance: expr.optional().describe('Largest deviation from the original surface, mm (e.g. 0.05 for print fits, 0.2 for looks); with max_triangles it is the limit: the mesh gets only as coarse as the budget needs and never coarser than this, and a warning gives the tolerance the budget would take'),
  },
  [
    { name: 'scan_light', target: 'scan', max_triangles: 20000 },
    { name: 'bracket_mesh', target: 'bracket_stl', tolerance: 0.05 },
  ],
)

define({
  name: 'pattern',
  group: 'cad',
  kind: 'mutate',
  description:
    'Repeat a feature: linear (count copies, each moved by step [x,y,z] from the previous), grid (count [nx, ny] copies with step [dx, dy] on XY) or polar (count copies rotated about an axis through center: spokes, bolt circles, gear teeth; angle is the total sweep, default 360 = evenly spaced all round). The copies are fused into one body; use it as a tool to cut many holes at once.',
  args: z
    .object({
      ...common,
      kind: z.enum(['linear', 'grid', 'polar']),
      target: featureRef,
      count: z.union([expr, vec2]).describe('linear/polar: number of copies; grid: [nx, ny]'),
      step: z.union([vec3, vec2]).optional().describe('linear: [dx, dy, dz] between copies; grid: [dx, dy]'),
      axis: z.enum(['X', 'Y', 'Z']).optional().describe('polar: rotation axis direction (default Z)'),
      center: vec3.optional().describe('polar: a point on the rotation axis (default [0, 0, 0])'),
      angle: expr.optional().describe('polar: total angle in degrees (default 360: copies spaced 360/count; less: first and last copy at the ends)'),
      replace,
    })
    .superRefine((a, ctx) => {
      if (a.kind === 'linear' && (Array.isArray(a.count) || !Array.isArray(a.step) || a.step.length !== 3)) {
        ctx.addIssue({ code: 'custom', message: 'linear needs count as a number and step as [dx, dy, dz]' })
      }
      if (a.kind === 'grid' && (!Array.isArray(a.count) || !Array.isArray(a.step) || a.step.length !== 2)) {
        ctx.addIssue({ code: 'custom', message: 'grid needs count as [nx, ny] and step as [dx, dy]' })
      }
      if (a.kind === 'polar' && (Array.isArray(a.count) || a.step !== undefined)) {
        ctx.addIssue({ code: 'custom', message: 'polar needs count as a number, an axis and a center; it takes no step' })
      }
      if (a.kind !== 'polar' && (a.axis !== undefined || a.center !== undefined || a.angle !== undefined)) {
        ctx.addIssue({ code: 'custom', message: 'axis, center and angle are for kind "polar" only' })
      }
    }),
  examples: [
    { name: 'vents', kind: 'linear', target: 'vent_slot', count: 6, step: [4, 0, 0] },
    { name: 'standoffs', kind: 'grid', target: 'standoff', count: [2, 2], step: ['hole_dx', 'hole_dy'] },
    { name: 'spokes', kind: 'polar', target: 'spoke', count: 8, axis: 'Y', center: [0, 0, 'wheel_r'] },
  ],
  apply(doc, a) {
    const { replace: r, ...rest } = a as Record<string, unknown> & { replace?: boolean }
    return upsert(doc, compact({ ...rest, type: 'pattern' }) as unknown as Feature, r)
  },
})

define({
  name: 'mirror',
  group: 'cad',
  kind: 'mutate',
  description:
    'Mirror a feature across a plane: XY (z = offset), XZ (y = offset) or YZ (x = offset). By default keep: true fuses the original and its mirror image into one body (model one side of a symmetric part, then mirror it: left/right wheels, brackets); keep: false leaves only the mirrored copy. The original is consumed.',
  args: z.object({
    ...common,
    target: featureRef,
    plane: z.enum(['XY', 'XZ', 'YZ']).describe('Mirror plane: XY flips Z, XZ flips Y, YZ flips X'),
    offset: expr.optional().describe('Position of the plane along its normal (default 0)'),
    keep: z.boolean().optional().describe('Fuse the original with its mirror image (default true)'),
    replace,
  }),
  examples: [
    { name: 'wheels', target: 'wheels_left', plane: 'XZ' },
    { name: 'bracket_r', target: 'bracket_l', plane: 'YZ', keep: false },
  ],
  apply(doc, a) {
    const { replace: r, ...rest } = a
    return upsert(doc, compact({ ...rest, type: 'mirror' }) as unknown as Feature, r)
  },
})

define({
  name: 'update_feature',
  group: 'cad',
  kind: 'mutate',
  description:
    'Change some fields of an existing feature without restating it, e.g. {"name":"case_round","set":{"r":2}}. Use null to remove an optional field. The feature type cannot change; use the feature command with replace: true for that. Adding a tool to a boolean that was created after it (a new cutter) moves that tool before the boolean.',
  args: z.object({
    name: featureRef,
    set: z.record(z.string(), z.unknown()).describe('Fields to change, as in the feature command'),
  }),
  examples: [{ name: 'case_body', set: { size: ['case_w', 'case_d', 30] } }],
  apply(doc, a) {
    const next = cloneDoc(doc)
    let i = next.features.findIndex((f) => f.name === a.name)
    if (i < 0) throw new Error(`no feature "${a.name}"; features are: ${next.features.map((f) => f.name).join(', ') || '(none)'}`)
    if ('type' in a.set || 'name' in a.set) throw new Error('set cannot change type or name; use rename_feature or the feature command with replace: true')
    const f = { ...next.features[i] } as Record<string, unknown>
    for (const [k, v] of Object.entries(a.set)) {
      if (v === null) delete f[k]
      else f[k] = v
    }
    next.features[i] = f as unknown as Feature
    // Inputs defined later (a cutting tool added after the cut): move them,
    // with the features they are built from, to just before this feature,
    // when nothing else uses them and they need nothing defined after it.
    for (const input of inputsOf(next.features[i])) {
      const j = next.features.findIndex((x) => x.name === input)
      if (j <= i) continue
      // The tool and its inputs, transitively.
      const tree = new Set<string>()
      const walk = (n: string) => {
        if (tree.has(n)) return
        tree.add(n)
        const f2 = next.features.find((x) => x.name === n)
        if (f2) for (const d of inputsOf(f2)) walk(d)
      }
      walk(input)
      const members = next.features.filter((x) => tree.has(x.name))
      const usedElsewhere = next.features.some((x) => x.name !== a.name && !tree.has(x.name) && inputsOf(x).some((d) => tree.has(d)))
      if (usedElsewhere || members.some((x) => sketchesOf(x).length || refsOf(x).length)) continue
      next.features = next.features.filter((x) => !tree.has(x.name))
      const at = next.features.findIndex((x) => x.name === a.name)
      next.features.splice(at, 0, ...members)
      i = at + members.length
    }
    const before = new Set(next.features.slice(0, i).map((x) => x.name))
    for (const input of dependsOn(next.features[i], next)) {
      if (before.has(input)) continue
      const later = next.features.some((x) => x.name === input)
      throw new Error(
        later
          ? `"${input}" is defined after "${a.name}"; a feature can only use features before it. Create a new feature after "${input}" that combines them instead`
          : `"${input}" does not exist; features are: ${[...before].join(', ') || '(none before this one)'}`,
      )
    }
    return { doc: next, summary: `updated ${a.name}: ${Object.keys(a.set).join(', ')}` }
  },
})

define({
  name: 'set_appearance',
  group: 'cad',
  kind: 'mutate',
  description:
    'Set how bodies look in the viewport: a color and an opacity (0.05..1; e.g. 0.3 for a see-through case that shows the board inside). Display only: geometry, exports and checks do not change. null resets to the default. Verify with render.',
  args: z.object({
    names: z.array(featureRef).min(1).describe('Bodies to change'),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'color must be #rrggbb, e.g. "#4a90d9"')
      .nullable()
      .optional()
      .describe('#rrggbb, or null for the default grey'),
    opacity: z.number().min(0.05).max(1).nullable().optional().describe('0.05..1, or null for opaque'),
  }),
  examples: [{ names: ['case_body'], opacity: 0.3 }, { names: ['button_cap'], color: '#d6a100' }],
  apply(doc, a) {
    if (a.color === undefined && a.opacity === undefined) throw new Error('set color, opacity or both (null resets one)')
    const next = cloneDoc(doc)
    for (const n of a.names) {
      const i = next.features.findIndex((f) => f.name === n)
      if (i < 0) throw new Error(`no feature "${n}"; features are: ${next.features.map((f) => f.name).join(', ') || '(none)'}`)
      const f = { ...next.features[i] }
      if (a.color === null) delete f.color
      else if (a.color !== undefined) f.color = a.color.toLowerCase()
      if (a.opacity === null || a.opacity === 1) delete f.opacity
      else if (a.opacity !== undefined) f.opacity = Math.round(a.opacity * 100) / 100
      next.features[i] = f
    }
    const what = [a.color !== undefined && `color ${a.color ?? 'default'}`, a.opacity !== undefined && `opacity ${a.opacity ?? 1}`].filter(Boolean).join(', ')
    return { doc: next, summary: `${a.names.join(', ')}: ${what}` }
  },
})

define({
  name: 'rename_feature',
  group: 'cad',
  kind: 'mutate',
  description:
    'Rename a feature and every reference to it. To put a new step after a finished body (one more cut on case_shell), rename it to case_shell_a and add the step under the old name: checks, decals and groups stay on the final body with keep_checks: true.',
  args: z.object({
    name: featureRef,
    to: featureName,
    keep_checks: z.boolean().optional().describe('Leave checks, decals and groups on the old name (the body that will replace it), default false'),
  }),
  apply(doc, a) {
    const next = cloneDoc(doc)
    if (!findFeature(next, a.name)) throw new Error(`no feature "${a.name}"`)
    if (findFeature(next, a.to)) throw new Error(`"${a.to}" exists already`)
    const ren = (n: string) => (n === a.name ? a.to : n)
    next.features = next.features.map((f) => {
      const g = { ...f, name: ren(f.name) } as Record<string, unknown>
      if (typeof g.target === 'string') g.target = ren(g.target)
      if (Array.isArray(g.tools)) g.tools = (g.tools as string[]).map(ren)
      if (typeof g.source === 'string') g.source = ren(g.source)
      if (typeof g.of === 'string') g.of = ren(g.of)
      if (typeof g.hook === 'string') g.hook = ren(g.hook)
      // Hole stacks: a hole continues another (from), fasteners name the first hole.
      if (g.type === 'hole' && typeof g.from === 'string') g.from = ren(g.from)
      if (g.type === 'fasteners' && typeof g.holes === 'string') g.holes = ren(g.holes)
      // Gears follow the gear they mesh with or share a shaft with; a geneva wheel its drive.
      for (const k of ['mesh', 'coaxial'] as const) {
        const m = g[k] as { with?: string } | undefined
        if (m && typeof m.with === 'string') g[k] = { ...m, with: ren(m.with) }
      }
      if (typeof g.drive === 'string') g.drive = ren(g.drive)
      const at = g.attach as { to?: string } | undefined
      if (at && typeof at.to === 'string') g.attach = { ...at, to: ren(at.to) }
      const mt = g.mate as { to?: string; close?: { to?: string } } | undefined
      if (mt && typeof mt.to === 'string') g.mate = { ...mt, to: ren(mt.to), ...(mt.close && typeof mt.close.to === 'string' ? { close: { ...mt.close, to: ren(mt.close.to) } } : {}) }
      return g as unknown as Feature
    })
    // Sketches on a face of it follow the new name.
    next.sketches = next.sketches.map((s) => (s.on?.feature === a.name ? { ...s, on: { ...s.on, feature: a.to } } : s))
    if (a.keep_checks) return { doc: next, summary: `renamed ${a.name} → ${a.to} (checks, decals and groups stay on ${a.name})` }
    next.checks = next.checks.map((c) => {
      const g = { ...c } as Record<string, unknown>
      for (const k of ['a', 'b', 'inner', 'outer', 'target']) if (typeof g[k] === 'string') g[k] = ren(g[k] as string)
      return g as unknown as typeof c
    })
    if (next.decals) next.decals = next.decals.map((d) => ({ ...d, target: ren(d.target) }))
    if (next.groups) next.groups = next.groups.map((g) => ({ ...g, bodies: g.bodies.map(ren) }))
    if (next.build) {
      const b = next.build
      next.build = {
        ...b,
        ...(b.steps ? { steps: b.steps.map((s) => (s.adds ? { ...s, adds: s.adds.map(ren) } : s)) } : {}),
        ...(b.down ? { down: Object.fromEntries(Object.entries(b.down).map(([n, d]) => [ren(n), d])) } : {}),
      }
    }
    if (next.motion) {
      const m = next.motion
      next.motion = {
        ...m,
        ...(m.joints ? { joints: m.joints.map((j) => ({ ...j, body: ren(j.body), ...(j.follow ? { follow: ren(j.follow) } : {}), ...(j.cam ? { cam: ren(j.cam) } : {}) })) } : {}),
        ...(m.physics ? { physics: { ...m.physics, bodies: m.physics.bodies.map((b) => ({ ...b, name: ren(b.name), ...(b.soft?.pin ? { soft: { ...b.soft, pin: ren(b.soft.pin) } } : {}) })) } } : {}),
      }
    }
    if (next.rig) next.rig = renameInRig(next.rig, ren)
    if (next.presentation) {
      const p = next.presentation
      next.presentation = {
        ...p,
        ...(p.callouts ? { callouts: p.callouts.map((c) => ({ ...c, body: ren(c.body) })) } : {}),
        ...(p.tour ? { tour: p.tour.map((s) => ({ ...s, ...(s.focus ? { focus: s.focus.map(ren) } : {}), ...(s.isolate ? { isolate: s.isolate.map(ren) } : {}) })) } : {}),
      }
    }
    return { doc: next, summary: `renamed ${a.name} → ${a.to}` }
  },
})

define({
  name: 'move_feature',
  group: 'cad',
  kind: 'mutate',
  description:
    'Move features to another place in the history (before or after a feature), e.g. a cutting tool added last that must be cut before a body is mated or unioned: add the tool, move it before the boolean that should use it, then update that boolean\'s tools. Features keep their order among themselves. Fails when a moved feature would come before something it uses, or after something that uses it: say which.',
  args: z.object({
    names: z.array(featureRef).min(1).describe('Features to move, kept in their current order'),
    before: featureRef.optional().describe('Put them right before this feature'),
    after: featureRef.optional().describe('Put them right after this feature'),
  }),
  examples: [{ names: ['lightening_slot'], before: 'arm_body' }],
  apply(doc, a) {
    if (!a.before === !a.after) throw new Error('give exactly one of before or after')
    const next = cloneDoc(doc)
    const moving = new Set(a.names)
    for (const n of a.names) if (!findFeature(next, n)) throw new Error(`no feature "${n}"`)
    const anchor = (a.before ?? a.after)!
    if (moving.has(anchor)) throw new Error(`"${anchor}" is one of the features to move; pick a feature outside the list`)
    if (!findFeature(next, anchor)) throw new Error(`no feature "${anchor}"`)
    const moved = next.features.filter((f) => moving.has(f.name))
    const rest = next.features.filter((f) => !moving.has(f.name))
    const at = rest.findIndex((f) => f.name === anchor) + (a.after ? 1 : 0)
    const order = [...rest.slice(0, at), ...moved, ...rest.slice(at)]
    // Every feature must come after what it uses.
    const pos = new Map(order.map((f, i) => [f.name, i]))
    for (const f of order) {
      for (const d of dependsOn(f, { ...next, features: order })) {
        const pd = pos.get(d)
        if (pd !== undefined && pd > pos.get(f.name)!) {
          const who = moving.has(f.name) ? `${f.name} uses ${d}` : `${f.name} uses ${d}, which would come after it`
          throw new Error(`cannot move there: ${who}; move ${moving.has(f.name) ? 'it later or move ' + d + ' too' : 'it to before ' + f.name}`)
        }
      }
    }
    next.features = order
    return { doc: next, summary: `moved ${a.names.join(', ')} ${a.before ? 'before' : 'after'} ${anchor}` }
  },
})

define({
  name: 'delete_features',
  group: 'cad',
  kind: 'mutate',
  description: 'Delete features. Fails while another feature or a check uses one of them, unless cascade is true (then the users are deleted too).',
  args: z.object({ names: z.array(featureRef).min(1), cascade: z.boolean().optional() }),
  apply(doc, a) {
    const next = cloneDoc(doc)
    const drop = new Set(a.names)
    for (const n of a.names) if (!findFeature(next, n)) throw new Error(`no feature "${n}"`)
    // Grow the set with every feature that (transitively) uses a dropped one.
    let grew = true
    const users: string[] = []
    while (grew) {
      grew = false
      for (const f of next.features) {
        if (drop.has(f.name)) continue
        const used = dependsOn(f, next).filter((i) => drop.has(i))
        if (used.length) {
          users.push(`${f.name} uses ${used.join(', ')}`)
          if (a.cascade) {
            drop.add(f.name)
            grew = true
          }
        }
      }
    }
    for (const s of next.sketches) if (s.on && drop.has(s.on.feature) && !users.some((u) => u.includes(`sketch ${s.name}`))) users.push(`sketch ${s.name} lies on a face of ${s.on.feature}`)
    if (users.length && !a.cascade) throw new Error(`cannot delete: ${users.join('; ')}. Pass cascade: true to delete them too.`)
    // Cascade: sketches on a deleted feature's faces go too (their users were collected above).
    const droppedSketches = next.sketches.filter((s) => s.on && drop.has(s.on.feature)).map((s) => s.name)
    next.sketches = next.sketches.filter((s) => !droppedSketches.includes(s.name))
    next.features = next.features.filter((f) => !drop.has(f.name))
    pruneLDrawFiles(next)
    const refs = (c: Record<string, unknown>) => ['a', 'b', 'inner', 'outer', 'target'].some((k) => drop.has(c[k] as string))
    const droppedChecks = next.checks.filter((c) => refs(c as never)).map((c) => c.name)
    next.checks = next.checks.filter((c) => !refs(c as never))
    const droppedDecals = (next.decals ?? []).filter((d) => drop.has(d.target)).map((d) => d.name)
    if (next.decals) next.decals = next.decals.filter((d) => !drop.has(d.target))
    if (next.groups) {
      next.groups = next.groups.map((g) => ({ ...g, bodies: g.bodies.filter((b) => !drop.has(b)) })).filter((g) => g.bodies.length)
      if (!next.groups.length) delete next.groups
    }
    if (next.rig) dropFromRig(next, drop)
    if (next.build?.down) {
      next.build = { ...next.build, down: Object.fromEntries(Object.entries(next.build.down).filter(([n]) => !drop.has(n))) }
      if (!Object.keys(next.build.down!).length) delete next.build.down
    }
    return {
      doc: next,
      summary: `deleted ${[...drop].join(', ')}${droppedSketches.length ? `; removed sketches ${droppedSketches.join(', ')}` : ''}${droppedChecks.length ? `; removed checks ${droppedChecks.join(', ')}` : ''}${droppedDecals.length ? `; removed decals ${droppedDecals.join(', ')}` : ''}`,
    }
  },
})

// ── Checks ──────────────────────────────────────────────────────────────

define({
  name: 'set_checks',
  group: 'checks',
  kind: 'mutate',
  description:
    'Add or replace (by name) design checks: requirements that run_checks verifies after every change. Write the requirements first, then model, then run_checks. Kinds: expr (boolean over parameters), min_distance (clearance between two bodies), no_overlap, inside (inner fits in outer with margin), volume (min/max), overhang (surface steeper than angle from vertical for the print direction, which needs support) and min_wall (walls thinner than min, found by sampling: approximate). beam: a beam-theory strength check (fields as beam_check). fea: a voxel FEA strength check of one body (fields as the fea query; a few seconds per run). section: the cut of a body by a plane (axis, at) has the expected number of closed loops and area (a wall ring is 2 loops: outside and hole; a channel stays open; a cut part fell apart). grounded: a body stands on the build plate or a floor: its lowest point at z = at (default 0) within tol, its contact area there ≥ min_area and its center of mass over the footprint (it does not tip).',
  args: z.object({ checks: z.array(checkDef).min(1) }),
  examples: [
    {
      checks: [
        { name: 'wall_printable', kind: 'expr', expr: 'wall >= 1.2', note: 'FDM minimum' },
        { name: 'board_fits', kind: 'inside', inner: 'pcb', outer: 'cavity', margin: 0.3 },
      ],
    },
  ],
  apply(doc, a) {
    const next = cloneDoc(doc)
    for (const c of a.checks) {
      const i = next.checks.findIndex((x) => x.name === c.name)
      if (i >= 0) next.checks[i] = compact(c) as never
      else next.checks.push(compact(c) as never)
    }
    return { doc: next, summary: `set checks ${a.checks.map((c) => c.name).join(', ')}` }
  },
})

define({
  name: 'delete_checks',
  group: 'checks',
  kind: 'mutate',
  description: 'Delete design checks by name.',
  args: z.object({ names: z.array(z.string()).min(1) }),
  apply(doc, a) {
    const next = cloneDoc(doc)
    const missing = a.names.filter((n) => !next.checks.some((c) => c.name === n))
    if (missing.length) throw new Error(`no check ${missing.join(', ')}`)
    next.checks = next.checks.filter((c) => !a.names.includes(c.name))
    return { doc: next, summary: `deleted checks ${a.names.join(', ')}` }
  },
})

define({
  name: 'set_display_units',
  group: 'project',
  kind: 'mutate',
  description:
    'How lengths are shown in this project (display only; the design and every command stay in mm): unit "mm" or "in" (inch) and decimals. Dimension lines, the dimension editor, picked sizes, renders and drawings use it; values typed in the viewport editor are in this unit and are stored in mm.',
  args: z.object({ unit: z.enum(['mm', 'in']).optional(), decimals: z.number().int().min(0).max(6).optional() }),
  examples: [{ unit: 'in', decimals: 3 }, { unit: 'mm', decimals: 1 }],
  apply(doc, a) {
    const next = cloneDoc(doc)
    const d = { ...next.meta.display, ...compact({ unit: a.unit, decimals: a.decimals }) }
    if (d.unit === 'mm') delete d.unit
    next.meta = { ...next.meta, ...(Object.keys(d).length ? { display: d } : {}) }
    if (!Object.keys(d).length) delete next.meta.display
    return { doc: next, summary: `lengths shown in ${a.unit ?? doc.meta.display?.unit ?? 'mm'}${d.decimals !== undefined ? `, ${d.decimals} decimals` : ''}` }
  },
})

define({
  name: 'set_description',
  group: 'project',
  kind: 'mutate',
  description: 'Set the design brief: what is being built and the key requirements, in a few lines. It is shown to every agent that opens the project.',
  args: z.object({ description: z.string() }),
  apply(doc, a) {
    const next = cloneDoc(doc)
    next.meta = { ...next.meta, description: a.description }
    return { doc: next, summary: 'updated description' }
  },
})
