// Shared zod pieces for command arguments. Schemas are converted to JSON
// Schema for MCP and the agent, so every field carries a description: it
// is the documentation the model reads.

import { z } from 'zod'

export const expr = z
  .union([z.number(), z.string()])
  .describe('Number in mm (or degrees), or an expression over parameters such as "wall*2 + 0.2"')

export const vec3 = z.tuple([expr, expr, expr]).describe('[x, y, z]')
export const vec2 = z.tuple([expr, expr]).describe('[x, y]')

export const ident = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'use letters, digits and _ (start with a letter), e.g. "case_body"')

export const featureName = ident.describe('Unique feature name, e.g. "case_body", "usb_cutout"')
export const featureRef = z.string().describe('Name of an existing feature')

export const selector = z
  .object({
    where: z
      .string()
      .optional()
      .describe(
        'CadQuery-style terms joined with " and ": ">Z" farthest along +Z (top), "<Z" bottom, "+Z"/"-Z" faces facing +Z/-Z, "|Z" parallel to Z (edges) or normal ∥ Z (faces), "#Z" perpendicular to Z, "all", "not >Z". Any axis X, Y, Z.',
      ),
    type: z.string().optional().describe('Faces: plane, cylinder, cone, sphere, torus. Edges: line, circle, ellipse, bspline.'),
    inBox: z.tuple([vec3, vec3]).optional().describe('Only elements whose center is in the box [[x0,y0,z0],[x1,y1,z1]]'),
    near: vec3.optional().describe('Only elements touching this point'),
    local: z.boolean().optional().describe('hole face only: near, inBox and the axis words (>Z, -X) are in the part\'s own coordinates, as it was modelled before mates, instances and transforms moved it; the selector then picks the same face on every copy and in every pose'),
  })
  .describe('Picks faces or edges by meaning; check the result with list_faces / list_edges')

export const placement = {
  translate: vec3.optional().describe('Move by [x, y, z] after rotating'),
  rotate: vec3.optional().describe('Rotate by [rx, ry, rz] degrees about the origin, X then Y then Z'),
}

export const common = {
  name: featureName,
  note: z.string().optional().describe('Why this feature exists (helps later edits)'),
  color: z.string().optional().describe('CSS color for the viewport, e.g. "#4a90d9". Display only: use it to tell parts apart (case, lid, buttons, light pipe)'),
  opacity: z.number().min(0.05).max(1).optional().describe('Viewport opacity 0.05..1 (default 1); e.g. 0.3 for a see-through case. Display only'),
  hidden: z.boolean().optional().describe('Hide the body (it can still be used as a tool)'),
}

export const plane = z.enum(['XY', 'XZ', 'YZ']).describe('Sketch plane: XY extrudes along +Z, XZ along +Y, YZ along +X')

/** A 2D drawing file (SVG or DXF) as a profile: its closed outlines, holes by even-odd nesting. */
function drawingFields(kind: 'svg' | 'dxf') {
  const K = kind.toUpperCase()
  return {
    url: z
      .string()
      .optional()
      .describe(`The ${K} file: ket:asset/<id>/<file>.${kind} (uploaded with upload_asset or the Import button) or an https URL on an allowed model host; downloaded before the build like import. Or give text`),
    text: z.string().max(2_000_000).optional().describe(`The ${K} file content itself (a small drawing written by hand or pasted), instead of url`),
    ...(kind === 'dxf'
      ? { layer: z.union([z.string(), z.array(z.string()).min(1)]).optional().describe('Only entities on this layer (or these layers), e.g. "OUTLINE" or "CUT"; without it every layer is read. Blocks are read where they are inserted; their layer 0 shapes are on the insert\'s layer') }
      : { id: z.string().optional().describe('Only the element with this id (a path or a group <g id>), e.g. the logo out of a page') }),
    letters: z.boolean().optional().describe('Draw the text in the file as outlines too, in Ket\'s font (IBM Plex Mono; the original font is not in the file, so widths differ). Text inside an outline is cut out of it. Default false: text is left out with a warning, since it is often only a note'),
    scale: expr.optional().describe(kind === 'svg' ? 'Extra factor after the file\'s units (width/height with mm or in and a viewBox set the size; plain px are 96 per inch)' : 'Extra factor after $INSUNITS (a unitless DXF is read as mm; 25.4 for an inch drawing without units)'),
    fit: expr.optional().describe('Scale the drawing so it is this wide along the plane\'s first axis, mm (replaces scale): a logo 40 mm wide'),
    center: vec2.optional().describe('Put the middle of the drawing\'s box here, plane coordinates (default: where the file has it, the SVG\'s bottom-left corner or the DXF origin at 0, 0)'),
  }
}

export const profile = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('rect'),
      w: expr.describe('Width along the plane\'s first axis'),
      h: expr.describe('Height along the plane\'s second axis'),
      r: expr.optional().describe('Corner radius'),
      center: vec2.optional().describe('Center in plane coordinates (default [0,0])'),
    }),
    z.object({ kind: z.literal('circle'), r: expr, center: vec2.optional() }),
    z.object({
      kind: z.literal('slot'),
      length: expr.describe('Overall length including the round ends'),
      width: expr,
      angle: expr.optional().describe('Rotation in degrees'),
      center: vec2.optional(),
    }),
    z.object({ kind: z.literal('polygon'), points: z.array(vec2).min(3).describe('Closed outline, in order') }),
    z.object({ kind: z.literal('svg'), ...drawingFields('svg') }),
    z.object({ kind: z.literal('dxf'), ...drawingFields('dxf') }),
  ])
  .and(z.object({ inset: expr.optional().describe('Offset the outline inwards by mm (negative grows it), corners stay sharp: the inside of a wall is the same outline with inset: "wall"; a lip "wall - lip_t"') }))
  .describe('2D outline in the sketch plane. svg / dxf: a drawing file (a logo, a laser-cut part, a gasket) as the outline: closed paths and chains of lines/arcs, holes inside outlines (even-odd), Y up as drawn; open segments are left out with a warning')

/** A beam to check by beam theory (strength.ts): the beam_check query and checks of kind beam. */
export const beamFields = {
  support: z.enum(['cantilever', 'simply_supported', 'fixed_fixed']).describe('cantilever: fixed at one end, load at the free end; simply_supported: on two supports, load mid-span; fixed_fixed: clamped at both ends'),
  length: expr.optional().describe('Span, mm (with target: default the body\'s length along axis)'),
  load: expr.describe('Force, N (1 kg ≈ 9.81 N): at the tip / mid-span, or the total spread evenly with load_type distributed'),
  load_type: z.enum(['point', 'distributed']).optional().describe('Default point'),
  axial: expr.optional().describe('Compressive force along the beam, N: adds P/A to the stress and an Euler buckling check'),
  section: z
    .discriminatedUnion('shape', [
      z.object({ shape: z.literal('rect'), w: expr, h: expr.describe('Depth along the load') }),
      z.object({ shape: z.literal('round'), d: expr }),
      z.object({ shape: z.literal('tube'), d: expr.describe('Outside diameter'), t: expr.describe('Wall') }),
      z.object({ shape: z.literal('rect_tube'), w: expr, h: expr.describe('Depth along the load'), t: expr.describe('Wall') }),
      z.object({ shape: z.literal('extrusion'), size: z.enum(['2020', '2040', '4040']), orientation: z.enum(['strong', 'weak']).optional().describe('2040: strong = load along the 40 side (default)') }),
      z.object({ shape: z.literal('custom'), I: expr.describe('Second moment of area about the bending axis, mm⁴ (cm⁴ × 10⁴)'), c: expr.describe('Neutral axis to the farthest fibre, mm'), A: expr.optional().describe('Area, mm² (self weight, axial)'), I_min: expr.optional().describe('Smallest I for buckling (default I)') }),
    ])
    .optional()
    .describe('A standard cross-section; or give target to read it from a body'),
  target: featureRef.optional().describe('A modelled body (B-rep or mesh) whose cross-section is cut across axis at mid-length: area and I from the cut polygon, holes included'),
  axis: z.enum(['X', 'Y', 'Z']).optional().describe('With target: the beam\'s long axis'),
  load_dir: z.enum(['X', 'Y', 'Z']).optional().describe('With target: the direction the load acts in (⟂ axis; default Z, or Y for a vertical beam)'),
  at: expr.optional().describe('With target: where along axis to cut (default the middle of the body); cut through the weakest place'),
  material: z
    .union([z.string(), z.object({ E: expr.describe('GPa'), yield: expr.describe('MPa'), density: expr.optional().describe('g/cm³') })])
    .describe('pla, petg, abs, nylon_pa12, aluminium_6061, steel_s235, stainless_304, carbon_tube, pine; or { E (GPa), yield (MPa), density }'),
  layers: z.enum(['along', 'across']).optional().describe('Printed plastics: the bending stress runs along the layers (full strength) or across them (default: half)'),
  min_safety: expr.optional().describe('Required safety factor against yield (default 2; 3-4 for impact or people)'),
  max_deflection: expr.optional().describe('Allowed deflection, mm'),
  self_weight: z.boolean().optional().describe('Add the beam\'s own weight as a distributed load (needs a density)'),
}

const feaLoad = z.discriminatedUnion('type', [
  z.object({ type: z.literal('force'), face: selector.describe('Face(s) the force is spread over, by area'), force: vec3.describe('Total force vector, N (1 kg ≈ 9.81 N), e.g. [0, 0, -50]') }),
  z.object({ type: z.literal('pressure'), face: selector, pressure: expr.describe('MPa (N/mm²; 1 bar = 0.1 MPa), pushing into the face') }),
  z.object({ type: z.literal('gravity'), g: expr.optional().describe('Multiples of g (default 1; 3 for a drop or shock estimate)'), direction: z.enum(['-Z', '+Z', '-X', '+X', '-Y', '+Y']).optional().describe('Default -Z') }),
])

/** Voxel FEA of a body (kernel/fea.ts): the fea query and checks of kind fea. */
export const feaFields = {
  target: featureRef.describe('The B-rep body to analyse (one part; faces are picked on it)'),
  material: z
    .union([z.string(), z.object({ E: expr.describe('GPa'), yield: expr.describe('MPa'), density: expr.optional().describe('g/cm³ (gravity)'), nu: expr.optional().describe('Poisson\'s ratio') })])
    .describe('pla, petg, abs, nylon_pa12, aluminium_6061, steel_s235, stainless_304, carbon_tube, pine; or { E (GPa), yield (MPa), density, nu }'),
  nu: expr.optional().describe('Poisson\'s ratio override (default from the material, else 0.3)'),
  fixed: z.array(selector).min(1).optional().describe('Faces held still (all three directions): screw bosses, the face against a wall, a clamped end. Each is a selector on the target (where/type/inBox/near). Required unless every case gives its own fixed'),
  loads: z.array(feaLoad).min(1).optional().describe('Loads, all applied together (one load case). For several cases use cases instead'),
  cases: z
    .array(
      z.object({
        name: ident.describe('Case name, e.g. dead, live, wind, landing'),
        loads: z.array(feaLoad).min(1),
        fixed: z.array(selector).min(1).optional().describe('Supports for this case (default: fixed)'),
      }),
    )
    .min(1)
    .optional()
    .describe('Several load cases solved on one mesh; each is reported and the governing one (lowest safety factor) sets the top-level results and ok'),
  combinations: z
    .array(z.object({ name: ident, factors: z.record(z.string(), expr).describe('Case name → factor, e.g. { dead: 1.35, live: 1.5 }') }))
    .optional()
    .describe('Factored sums of cases (linear superposition; the cases must share supports), reported like cases'),
  modal: z.boolean().optional().describe('Also find the lowest natural frequency (Hz) on the fixed supports, lumped mass (needs a density): robot legs, drone arms, anything near a motor or prop speed'),
  min_frequency: expr.optional().describe('Required first natural frequency, Hz (turns modal on); e.g. above 1.5× the motor or prop rotation rate'),
  resolution: expr.optional().describe('Element size, mm (default: about max_elements bricks). Use ≤ half the thinnest wall that carries load'),
  max_elements: z.number().int().min(100).max(60000).optional().describe('Target element count when resolution is not given (default 12000; up to 60000, slower)'),
  layers: z.enum(['along', 'across']).optional().describe('Printed plastics: stress along the layers (full strength) or across them (default: half)'),
  min_safety: expr.optional().describe('Required safety factor against yield (default 2)'),
  max_displacement: expr.optional().describe('Allowed displacement, mm'),
}

export const checkDef = z
  .discriminatedUnion('kind', [
    z.object({
      name: ident,
      kind: z.literal('expr'),
      expr: z.string().describe('Boolean expression over parameters, e.g. "wall >= 1.6"'),
      note: z.string().optional(),
    }),
    z.object({
      name: ident,
      kind: z.literal('min_distance'),
      a: featureRef,
      b: featureRef,
      min: expr.describe('Minimum clearance in mm'),
      note: z.string().optional(),
    }),
    z.object({
      name: ident,
      kind: z.literal('no_overlap'),
      a: featureRef,
      b: featureRef,
      allow: z.number().min(0).optional().describe('Overlap volume that is intended, mm³ (snap-fit clips, press fits, a switch latching into its plate); default 0'),
      note: z.string().optional(),
    }),
    z.object({
      name: ident,
      kind: z.literal('inside'),
      inner: featureRef,
      outer: featureRef.describe('Usually a body representing the free space, e.g. the cavity of a case'),
      margin: expr.optional().describe('Minimum gap to every side of the outer bounding box'),
      note: z.string().optional(),
    }),
    z.object({
      name: ident,
      kind: z.literal('volume'),
      target: featureRef,
      min: expr.optional(),
      max: expr.optional(),
      note: z.string().optional(),
    }),
    z.object({
      name: ident,
      kind: z.literal('overhang'),
      target: featureRef,
      angle: expr.optional().describe('Steepest printable overhang, degrees from vertical (default 45)'),
      axis: z.enum(['+Z', '-Z', '+X', '-X', '+Y', '-Y']).optional().describe('Print direction: the way up on the printer (default +Z, the body as modelled)'),
      max_area: expr.optional().describe('Overhang area allowed, mm² (default 0: any overhang fails); bridges and small chamfers may be fine'),
      note: z.string().optional(),
    }),
    z.object({
      name: ident,
      kind: z.literal('min_wall'),
      target: featureRef,
      min: expr.describe('Thinnest wall the printer makes reliably, mm (e.g. 1.2 for a 0.4 mm nozzle)'),
      note: z.string().optional(),
    }),
    z.object({
      name: ident,
      kind: z.literal('mass'),
      target: featureRef,
      min: expr.optional().describe('g'),
      max: expr.optional().describe('g (a weight budget: a drone arm, a handheld)'),
      density: expr.optional().describe('g/cm³ (PLA 1.24, PETG 1.27, aluminium 2.70, steel 7.85); default: the density of the body\'s material'),
      note: z.string().optional(),
    }),
    z.object({
      name: ident,
      kind: z.literal('fit'),
      fit: z.string().describe('ISO 286 fit "H7/g6": hole class / shaft class at the modelled nominal diameter'),
      hole: featureRef.describe('Body with the bore'),
      hole_face: selector.describe('Picks the bore\'s cylindrical face (type: "cylinder" with near)'),
      shaft: featureRef.describe('Body with the shaft (a pin, an axle, a bearing ring)'),
      shaft_face: selector.describe('Picks the shaft\'s cylindrical face'),
      note: z.string().optional(),
    }),
    z.object({ name: ident, kind: z.literal('beam'), ...beamFields, note: z.string().optional() }),
    z.object({ name: ident, kind: z.literal('fea'), ...feaFields, note: z.string().optional() }),
    z.object({
      name: ident,
      kind: z.literal('assembly'),
      ignore: z.array(featureRef).optional().describe('Bodies held by something not modelled (a cable, glue): left out'),
      ground: z.array(featureRef).optional().describe('Bodies that hold the rest (default the largest body)'),
      tol: z.number().positive().optional().describe('Contact tolerance, mm (default 0.05)'),
      strict: z.boolean().optional().describe('Also fail on warnings (holes with no fasteners, parts resting with nothing holding them)'),
      note: z.string().optional(),
    }),
    z.object({
      name: ident,
      kind: z.literal('section'),
      target: featureRef,
      axis: z.enum(['X', 'Y', 'Z']).describe('The cutting plane is normal to this axis'),
      at: expr.describe('Where along axis, mm, e.g. "case_h / 2"'),
      loops: z.number().int().min(0).optional().describe('Exactly this many closed loops (outsides and holes together): a tube or a wall ring is 2, a solid bar 1, a part cut in two 2'),
      min_loops: z.number().int().min(0).optional(),
      max_loops: z.number().int().min(0).optional(),
      holes: z.number().int().min(0).optional().describe('Exactly this many of the loops are holes (a cable channel that must stay open: holes 1)'),
      min_area: expr.optional().describe('Material area of the cut at least this, mm² (a neck that must carry load)'),
      max_area: expr.optional().describe('Material area at most this, mm²'),
      note: z.string().optional(),
    }),
    z.object({
      name: ident,
      kind: z.literal('grounded'),
      target: featureRef,
      at: expr.optional().describe('Height of the floor or build plate, mm (default 0)'),
      tol: z.number().positive().optional().describe('How far the lowest point may be from it, mm (default 0.01)'),
      min_area: expr.optional().describe('Contact area on the plane (material within 0.05 mm above it) at least this, mm²: a part that prints without falling over, a foot that stands'),
      note: z.string().optional(),
    }),
  ])
  .describe('A requirement the design must keep meeting')
