// Dimensions on the model: get_dimensions lists a body's sizes with the
// expressions behind them, measure_element reads a picked face or edge, and
// set_dimension writes a change to the field or the parameter it names.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { type DimLine, dimLines, fromDocValue, toDocValue } from '../src/engine/dimensions'
import { Kernel } from '../src/engine/kernel'
import { dragDelta, dropOverlaps, faceCamera, fmtValue, layoutDims, scaleLine, snapValue } from '../src/lib/dim-draw'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown) => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
async function query(doc: Doc, cmd: string, args: unknown = {}): Promise<any> {
  const def = command(cmd)!
  const k = new Kernel()
  k.build(doc)
  return def.run!({ doc, kernel: localKernel(k, doc) }, parseArgs(def, args) as never)
}

function caseDoc(): Doc {
  let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'w', expr: 40 }, { name: 'wall', expr: 2 }] })
  doc = run(doc, 'box', { name: 'body', size: ['w', 20, 10] })
  doc = run(doc, 'cylinder', { name: 'bore', r: 3, h: 20, translate: [8, 0, -5] })
  doc = run(doc, 'boolean', { name: 'cut', op: 'cut', target: 'body', tools: ['bore'] })
  doc = run(doc, 'fillet', { name: 'round', target: 'cut', r: 1.5, edges: { where: '|Z' } })
  return doc
}

describe('dimensions', () => {
  it('lists the sizes of a body with their expressions, parameters and places', async () => {
    const r = await query(caseDoc(), 'get_dimensions', { name: 'round' })
    const b = r.bodies[0]
    expect(b.overall.map((o: any) => [o.axis, o.length])).toEqual([['X', 40], ['Y', 20], ['Z', 10]])
    const byId = new Map(b.dimensions.map((d: any) => [d.id, d]))
    const width = byId.get('body.size.0') as any
    expect(width).toMatchObject({ expr: 'w', value: 40, parameter: 'w', unit: 'mm' })
    // The box sits where it was built, so its width is drawn on the body's X edge, and the overall X size is that one line.
    expect(width.anchor).toMatchObject({ kind: 'linear', a: [-20, -10, 0], b: [20, -10, 0] })
    expect(b.overall[0].dimension).toBe('body.size.0')
    expect(byId.get('bore.r')).toMatchObject({ value: 3, anchor: { kind: 'radius' } })
    expect(byId.get('round.r')).toMatchObject({ value: 1.5 })
    expect(byId.get('bore.translate.0')).toMatchObject({ value: 8, label: 'position X' })
  }, 60_000)

  it('measures a picked face and edge', async () => {
    const doc = caseDoc()
    const k = new Kernel()
    k.build(doc)
    const faces = k.faces('round')
    const boreFace = faces.findIndex((f) => f.type === 'cylinder' && Math.abs(f.center[0] - 8) < 1e-6)
    const hole = await query(doc, 'measure_element', { name: 'round', face: boreFace })
    expect(hole).toMatchObject({ type: 'cylinder', diameter: 6, hole: true, length: 10 })
    const top = faces.findIndex((f) => f.type === 'plane' && f.center[2] === 10)
    const plate = await query(doc, 'measure_element', { name: 'round', face: top })
    expect(plate.opposite).toMatchObject({ across: 'material' })
    expect(plate.opposite.distance).toBeCloseTo(10)
    const edges = k.edges('round')
    const arc = edges.findIndex((e) => e.type === 'circle' && Math.abs(e.length - Math.PI * 1.5 / 2) < 1e-3)
    const fil = await query(doc, 'measure_element', { name: 'round', edge: arc })
    expect(fil).toMatchObject({ radius: 1.5, arc_angle: 90 })
    // Which feature made each face: the bore's cylinder, the box's top, the fillet's round.
    expect(hole.made_by).toBe('bore')
    expect(plate.made_by).toBe('body')
    const round = faces.findIndex((f) => f.type === 'cylinder' && Math.abs(f.center[0]) > 9)
    expect((await query(doc, 'measure_element', { name: 'round', face: round })).made_by).toBe('round')

    // Moved and mirrored: the face still names the feature that made it, not the move.
    let moved = run(doc, 'transform', { name: 'up', target: 'round', translate: [0, 0, 40], rotate: [0, 0, 90] })
    moved = run(moved, 'mirror', { name: 'm', target: 'up', plane: 'YZ', offset: 50, keep: false })
    const k2 = new Kernel()
    k2.build(moved)
    const f2 = k2.faces('m')
    const bore2 = f2.findIndex((f) => f.type === 'cylinder' && Math.abs(f.center[2] - 45) < 1e-6 && Math.hypot(f.center[0] - 100, f.center[1] - 8) < 1e-6)
    expect(bore2).toBeGreaterThanOrEqual(0)
    expect((await query(moved, 'measure_element', { name: 'm', face: bore2 })).made_by).toBe('bore')
    // An instance is a copy: its faces name the feature that made them in the source.
    const copy = run(doc, 'instance', { name: 'copy', of: 'round', translate: [0, 0, 30], rotate: [90, 0, 0] })
    const k3 = new Kernel()
    k3.build(copy)
    const top3 = k3.faces('copy').findIndex((f) => f.type === 'plane' && Math.abs(f.center[1] - -10) < 1e-6)
    expect(top3).toBeGreaterThanOrEqual(0)
    expect((await query(copy, 'measure_element', { name: 'copy', face: top3 })).made_by).toBe('body')
    await expect(query(doc, 'measure_element', { name: 'round', face: 999 })).rejects.toThrow(/does not exist/)
    await expect(query(doc, 'measure_element', { name: 'round' })).rejects.toThrow(/exactly one of face or edge/)
  }, 60_000)

  it('measures between two faces or edges', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'plate', size: [60, 20, 4] })
    doc = run(doc, 'cylinder', { name: 'h1', r: 2, h: 10, translate: [-20, 0, -3] })
    doc = run(doc, 'cylinder', { name: 'h2', r: 3, h: 10, translate: [15, 0, -3] })
    doc = run(doc, 'boolean', { name: 'p', op: 'cut', target: 'plate', tools: ['h1', 'h2'] })
    const k = new Kernel()
    k.build(doc)
    const faces = k.faces('p')
    const at = (x: number) => faces.findIndex((f) => f.type === 'cylinder' && Math.abs(f.center[0] - x) < 1e-6)
    const holes = await query(doc, 'measure_element', { name: 'p', face: at(-20), other: { name: 'p', face: at(15) } })
    // Hole to hole: centers 35 apart, 30 between the walls.
    expect(holes).toMatchObject({ axis_distance: 35, distance: 30, parallel: true, angle: 0, radii: [2, 3] })
    const side = faces.findIndex((f) => f.type === 'plane' && f.center[0] === -30)
    const edge = await query(doc, 'measure_element', { name: 'p', face: at(-20), other: { name: 'p', face: side } })
    // The small hole's axis is 10 from the left end; its wall 8.
    expect(edge).toMatchObject({ axis_to_plane: 10, distance: 8 })
    const top = faces.findIndex((f) => f.type === 'plane' && f.center[2] === 4)
    const bottom = faces.findIndex((f) => f.type === 'plane' && f.center[2] === 0)
    expect(await query(doc, 'measure_element', { name: 'p', face: top, other: { name: 'p', face: bottom } })).toMatchObject({ plane_gap: 4, parallel: true })
    expect((await query(doc, 'measure_element', { name: 'p', face: top, other: { name: 'p', face: side } })).angle).toBeCloseTo(90)
    await expect(query(doc, 'measure_element', { name: 'p', face: top, other: { name: 'p' } })).rejects.toThrow(/exactly one of face or edge/)
  }, 60_000)

  it('edits a dimension in the parameter it names, or in the field', async () => {
    let doc = caseDoc()
    doc = run(doc, 'set_dimension', { id: 'body.size.0', value: 50 })
    expect(doc.parameters.find((p) => p.name === 'w')!.expr).toBe(50)
    expect((doc.features[0] as any).size[0]).toBe('w')

    doc = run(doc, 'set_dimension', { id: 'body.size.2', value: 'wall * 6' })
    expect((doc.features[0] as any).size[2]).toBe('wall * 6')
    doc = run(doc, 'set_dimension', { id: 'round.r', value: 2 })
    expect((doc.features.find((f) => f.name === 'round') as any).r).toBe(2)
    doc = run(doc, 'set_dimension', { id: 'body.size.0', value: 30, to: 'field' })
    expect((doc.features[0] as any).size[0]).toBe(30)

    const k = new Kernel()
    const st = k.build(doc).features.find((f) => f.name === 'round')!
    expect(st.bbox).toEqual([[-15, -10, 0], [15, 10, 12]])

    expect(() => run(doc, 'set_dimension', { id: 'round.r', value: 'nope + 1' })).toThrow(/nope is not a parameter/)
    expect(() => run(doc, 'set_dimension', { id: 'round.edges', value: 1 })).toThrow(/not a dimension of feature "round"/)
    expect(() => run(doc, 'set_dimension', { id: 'ghost.r', value: 1 })).toThrow(/no feature "ghost"/)
    expect(() => run(doc, 'set_dimension', { id: 'body.size', value: 1 })).toThrow(/not a dimension/)
    // A parameter set from itself would be a cycle: refused, with the way to write it into the field instead.
    doc = run(doc, 'set_dimension', { id: 'body.size.1', value: 'w' })
    expect(() => run(doc, 'set_dimension', { id: 'body.size.1', value: 'w * 2' })).toThrow(/w cannot be set from itself.*to: "field"/)
    doc = run(doc, 'set_dimension', { id: 'body.size.1', value: 'w / 2', to: 'field' })
    expect((doc.features[0] as any).size[1]).toBe('w / 2')
    // An optional field inside an object that is not there yet.
    expect(() => run(doc, 'set_dimension', { id: 'body.translate.0', value: 5 })).toThrow(/not set on this feature.*update_feature/)
  }, 60_000)

  it('draws tool sizes only as radii, and checks the bodies render draws dimensions on', async () => {
    const r = await query(caseDoc(), 'get_dimensions', { name: 'round' })
    const bore = r.bodies[0].dimensions.filter((d: any) => d.feature === 'bore' && d.anchor)
    // The cut cylinder's height is not on the body; its radius is (the hole).
    expect(bore.map((d: any) => d.field)).toEqual(['r'])
    const def = command('render')!
    const doc = caseDoc()
    const k = new Kernel()
    k.build(doc)
    await expect(
      def.run!({ doc, kernel: localKernel(k, doc), render: async () => ({ images: [], views: [] }) } as never, parseArgs(def, { dimensions: ['nope'] }) as never),
    ).rejects.toThrow(/nope is not a body/)
  }, 60_000)

  it('places sketch dimensions on the model', async () => {
    let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'plate_w', expr: 40 }] })
    doc = run(doc, 'sketch', { name: 's', plane: 'XY' })
    doc = run(doc, 'add_to_sketch', { sketch: 's', shapes: [{ kind: 'rect', prefix: 'r', w: 'plate_w', h: 20 }, { kind: 'circle', prefix: 'h', r: 3, center: [10, 0] }] })
    doc = run(doc, 'extrude', { name: 'plate', sketch: 's', distance: 3 })
    const dims = (await query(doc, 'get_dimensions', { name: 'plate' })).bodies[0].dimensions
    const w = dims.find((d: any) => d.sketch === 's' && d.parameter === 'plate_w')
    // The width runs along X on the plate's plane, its line off the outline (not across it).
    expect(w.anchor.kind).toBe('linear')
    expect(Math.abs(w.anchor.b[0] - w.anchor.a[0])).toBeCloseTo(40)
    expect(w.anchor.a[2]).toBeCloseTo(0)
    expect(Math.abs(w.anchor.dir[1])).toBeCloseTo(1)
    const r = dims.find((d: any) => d.sketch === 's' && d.unit === 'mm' && d.value === 3)
    expect(r.anchor).toMatchObject({ kind: 'radius', a: [10, 0, 0] })
    expect(Math.hypot(r.anchor.b[0] - 10, r.anchor.b[1])).toBeCloseTo(3)

    // Moved by its own translate: the sketch's dimensions move with it.
    doc = run(doc, 'update_feature', { name: 'plate', set: { translate: [0, 0, 10] } })
    const moved = (await query(doc, 'get_dimensions', { name: 'plate' })).bodies[0].dimensions
    expect(moved.find((d: any) => d.id === w.id).anchor.a[2]).toBeCloseTo(10)
  }, 60_000)

  it('follows rotate, transform, instance, mirror and mate to the body', async () => {
    let doc = run(emptyDoc(), 'box', { name: 'b', size: [30, 10, 4], rotate: [0, 0, 90], translate: [5, 0, 0] })
    let dims = (await query(doc, 'get_dimensions', { name: 'b' })).bodies[0]
    // A box turned 90° about Z: its 30 mm width now runs along Y, from y -15 to 15 at x 5 ± 5.
    const w = dims.dimensions.find((d: any) => d.id === 'b.size.0')
    expect(Math.abs(w.anchor.b[1] - w.anchor.a[1])).toBeCloseTo(30)
    expect(Math.abs(w.anchor.b[0] - w.anchor.a[0])).toBeCloseTo(0)
    // The body's own Y size is that width.
    expect(dims.overall.find((o: any) => o.axis === 'Y').length).toBe(30)

    doc = run(emptyDoc(), 'box', { name: 'b', size: [20, 10, 4] })
    doc = run(doc, 'transform', { name: 'up', target: 'b', translate: [0, 0, 50] })
    doc = run(doc, 'instance', { name: 'copy', of: 'up', translate: [100, 0, 0] })
    doc = run(doc, 'mirror', { name: 'm', target: 'copy', plane: 'YZ', offset: 0, keep: false })
    dims = (await query(doc, 'get_dimensions', { name: 'm' })).bodies[0]
    const mw = dims.dimensions.find((d: any) => d.id === 'b.size.0')
    // Up 50, over 100, then mirrored to x = -100: the width spans -110..-90 at z 50.
    expect([mw.anchor.a[0], mw.anchor.b[0]].sort((x, y) => x - y)).toEqual([-110, -90])
    expect(mw.anchor.a[2]).toBeCloseTo(50)
    expect(dims.overall.find((o: any) => o.axis === 'X').dimension).toBe('b.size.0')

    // A mate: the plate set on the base's top face.
    doc = run(emptyDoc(), 'box', { name: 'base', size: [40, 40, 10] })
    doc = run(doc, 'box', { name: 'plate', size: [10, 6, 2] })
    doc = run(doc, 'transform', { name: 'on', target: 'plate', mate: { to: 'base', to_connector: { face: { where: '>Z' } }, connector: { face: { where: '<Z' } }, kind: 'fastened' } })
    dims = (await query(doc, 'get_dimensions', { name: 'on' })).bodies[0]
    const pw = dims.dimensions.find((d: any) => d.id === 'plate.size.0')
    expect(pw.anchor).toBeTruthy()
    expect(Math.min(pw.anchor.a[2], pw.anchor.b[2])).toBeGreaterThanOrEqual(10 - 1e-6)
    expect(Math.hypot(pw.anchor.b[0] - pw.anchor.a[0], pw.anchor.b[1] - pw.anchor.a[1])).toBeCloseTo(10)
  }, 60_000)

  it('previews a change: who uses the parameter and which checks would fail', async () => {
    let doc = caseDoc()
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'half', expr: 'w / 2' }] })
    doc = run(doc, 'box', { name: 'tab', size: ['half', 5, 'wall'], translate: [0, 30, 0] })
    doc = run(doc, 'set_checks', { checks: [{ name: 'narrow', kind: 'expr', expr: 'w <= 45' }, { name: 'thin', kind: 'expr', expr: 'wall >= 1' }] })
    const def = command('preview_dimension')!
    const k = new Kernel()
    const ctx = { doc, kernel: localKernel(k, doc), kernelFor: (d: Doc) => localKernel(new Kernel(), d) }
    const r: any = await def.run!(ctx as never, parseArgs(def, { id: 'body.size.0', value: 50 }) as never)
    expect(r).toMatchObject({ parameter: 'w', feature: 'body', field: 'size.0', now: 'w', built: true, ok: false })
    // half derives from w, tab uses half: both are named.
    expect(r.used_by).toMatchObject({ parameters: ['half'], features: ['body', 'tab'], checks: ['narrow'] })
    expect(r.checks_failing.map((c: any) => c.name)).toEqual(['narrow'])
    // Nothing was saved.
    expect(doc.parameters.find((p) => p.name === 'w')!.expr).toBe(40)
    const ok: any = await def.run!(ctx as never, parseArgs(def, { id: 'round.r', value: 2 }) as never)
    expect(ok).toMatchObject({ feature: 'round', ok: true, checks_failing: [], failed_features: [] })
    expect(ok.parameter).toBeUndefined()
    // A fillet too large to build is caught before it is saved.
    const bad: any = await def.run!(ctx as never, parseArgs(def, { id: 'round.r', value: 30 }) as never)
    expect(bad.ok).toBe(false)
    expect(bad.failed_features.map((f: any) => f.name)).toContain('round')
  }, 60_000)

  it('marks the dimensions a failing check is about', async () => {
    let doc = caseDoc()
    doc = run(doc, 'set_parameters', { parameters: [{ name: 'half', expr: 'w / 2' }] })
    doc = run(doc, 'box', { name: 'other', size: [5, 5, 5], translate: [100, 0, 0] })
    doc = run(doc, 'set_checks', { checks: [{ name: 'narrow', kind: 'expr', expr: 'half <= 15' }, { name: 'apart', kind: 'min_distance', a: 'round', b: 'other', min: 200 }, { name: 'fine', kind: 'expr', expr: 'wall >= 1' }] })
    const r = await query(doc, 'get_dimensions', { name: 'round' })
    const b = r.bodies[0]
    // half <= 15 fails and half comes from w: the width (w) can fix it.
    expect(b.dimensions.find((d: any) => d.id === 'body.size.0').failing).toEqual(['narrow'])
    expect(b.dimensions.find((d: any) => d.id === 'round.r').failing).toBeUndefined()
    // A check on the body itself marks its overall sizes.
    expect(b.overall.every((o: any) => o.failing?.includes('apart'))).toBe(true)
    const lines = dimLines(b)
    expect(lines.find((l) => l.key === 'round#X')!.failing).toEqual(['apart', 'narrow'])
  }, 60_000)

  it('edits a circle by its radius constraint, not by the r that is only a guess', async () => {
    let doc = run(emptyDoc(), 'sketch', { name: 's', plane: 'XY' })
    doc = run(doc, 'add_to_sketch', { sketch: 's', shapes: [{ kind: 'circle', prefix: 'c', r: 5 }] })
    doc = run(doc, 'extrude', { name: 'e', sketch: 's', distance: 3 })
    const dims = (await query(doc, 'get_dimensions', { name: 'e' })).bodies[0].dimensions.filter((d: any) => d.sketch)
    expect(dims.map((d: any) => d.field)).toEqual(['constraints.0.value'])
    expect(() => run(doc, 'set_dimension', { id: 'sketch:s.entities.0.r', value: 8 })).toThrow(/not a dimension of sketch "s"/)
  }, 60_000)

  it('edits a sketch constraint and a configuration value', async () => {
    let doc = run(emptyDoc(), 'set_parameters', { parameters: [{ name: 'plate_w', expr: 40 }] })
    doc = run(doc, 'sketch', { name: 's', plane: 'XY' })
    doc = run(doc, 'add_to_sketch', { sketch: 's', shapes: [{ kind: 'rect', prefix: 'r', w: 'plate_w', h: 20 }] })
    doc = run(doc, 'extrude', { name: 'plate', sketch: 's', distance: 3 })
    const r = await query(doc, 'get_dimensions', { name: 'plate' })
    const dims = r.bodies[0].dimensions
    const w = dims.find((d: any) => d.sketch === 's' && d.parameter === 'plate_w')
    expect(w).toBeTruthy()
    doc = run(doc, 'set_configuration', { name: 'big', values: { plate_w: 60 } })
    doc = run(doc, 'use_configuration', { name: 'big' })
    doc = run(doc, 'set_dimension', { id: w.id, value: 70 })
    expect(doc.configurations![0].values.plate_w).toBe(70)
    expect(doc.parameters[0].expr).toBe(40)
    const h = dims.find((d: any) => d.sketch === 's' && d.expr === 20)
    doc = run(doc, 'set_dimension', { id: h.id, value: 25 })
    const k = new Kernel()
    expect(k.build(doc).features[0].bbox).toEqual([[-35, -12.5, 0], [35, 12.5, 3]])
  }, 60_000)
})

describe('dimension drawing', () => {
  const line = (over: Partial<DimLine> = {}): DimLine => ({ key: 'b#X', body: 'b', kind: 'linear', a: [-10, -5, 0], b: [10, -5, 0], dir: [0, -1, 0], text: '20', level: 1, box: [[-10, -5, 0], [10, 5, 4]], axis: 'X', ...over })
  // A plain top-down projection: x → x, y → -y, 10 px per mm around (200, 200).
  const top = (p: [number, number, number]) => ({ x: 200 + p[0] * 10, y: 200 - p[1] * 10 })

  it('puts lines on the box edges facing the camera', () => {
    expect(faceCamera(line(), [0, 100, 50])).toMatchObject({ a: [-10, 5, 0], b: [10, 5, 0], dir: [0, 1, 0] })
    expect(faceCamera(line(), [0, -100, 50])).toMatchObject({ a: [-10, -5, 0], dir: [0, -1, 0] })
    expect(faceCamera(line({ axis: 'Y' }), [-100, 0, 50])).toMatchObject({ a: [-10, -5, 0], b: [-10, 5, 0], dir: [-1, 0, 0] })
    // Without a box (a radius) the line stays.
    const r = line({ kind: 'radius', box: undefined, axis: undefined })
    expect(faceCamera(r, [0, 100, 0])).toBe(r)
  })

  it('lays out a dimension with extension lines, arrows and the label in the middle', () => {
    const [s] = layoutDims([line()], top, () => 2)
    expect(s.segs).toHaveLength(3)
    expect(s.arrows).toHaveLength(2)
    // The line sits 2 mm off the edge, the label halfway along it.
    expect(s.label).toEqual({ x: 200, y: 270 })
    // Behind the camera or too short to read: left out.
    expect(layoutDims([line()], () => undefined, () => 2)).toEqual([])
    expect(layoutDims([line({ a: [0, -5, 0], b: [1, -5, 0] })], top, () => 2)).toEqual([])
  })

  it('drops labels that would cover one already placed', () => {
    const shapes = layoutDims([line(), line({ key: 'b#X2' }), line({ key: 'far', a: [-10, 20, 0], b: [10, 20, 0], dir: [0, 1, 0] })], top, () => 2)
    expect(dropOverlaps(shapes).map((s) => s.key)).toEqual(['b#X', 'far'])
  })

  it('formats values without trailing zeros', () => {
    expect([fmtValue(20), fmtValue(2.5), fmtValue(0.125), fmtValue(123.456), fmtValue(90, '°'), fmtValue(undefined)]).toEqual(['20', '2.5', '0.13', '123.5', '90°', '?'])
  })

  it('turns a drag along the line into a new value', () => {
    const [s] = layoutDims([line()], top, () => 2)
    // 20 mm drawn 200 px long: 50 px toward the arrow end is +5 mm, across the line nothing.
    expect(dragDelta(s, 50, 0, 20)).toBeCloseTo(5)
    expect(dragDelta(s, -50, 0, 20)).toBeCloseTo(-5)
    expect(dragDelta(s, 0, 80, 20)).toBeCloseTo(0)
    expect(snapValue(20 + 5.2)).toBe(25)
    expect(snapValue(20 + 5.23, 0.1)).toBe(25.2)
    // Never to zero or below.
    expect(snapValue(-3)).toBe(0.5)
    const grown = scaleLine(line(), 25, 20)
    expect(grown).toMatchObject({ a: [-10, -5, 0], b: [15, -5, 0], text: '25' })
    expect(grown.box).toBeUndefined()
    expect(scaleLine(line({ kind: 'radius' }), 3, 2).text).toBe('R3')
  })
})

describe('display units', () => {
  const inch = { unit: 'in' as const }
  it('shows lengths in the display unit and keeps the document in mm', () => {
    expect(fmtValue(25.4, 'mm', inch)).toBe('1"')
    expect(fmtValue(12.7, 'mm', inch)).toBe('0.5"')
    expect(fmtValue(10, 'mm', inch)).toBe('0.394"')
    expect(fmtValue(10, 'mm', { unit: 'in', decimals: 4 })).toBe('0.3937"')
    expect(fmtValue(12.345, 'mm', { decimals: 1 })).toBe('12.3')
    // Angles and counts are not lengths.
    expect(fmtValue(90, '°', inch)).toBe('90°')
    expect(fmtValue(6, '', inch)).toBe('6')
    expect(toDocValue('1.5', inch)).toBe(38.1)
    expect(toDocValue('1.5"', inch)).toBe(38.1)
    expect(toDocValue('wall * 2', inch)).toBe('wall * 2')
    expect(toDocValue('12')).toBe(12)
    expect(fromDocValue(38.1, inch)).toBe('1.5')
    expect(fromDocValue('w + 1', inch)).toBe('w + 1')
  })

  it('stores the setting and draws dimension lines in it', async () => {
    let doc = run(caseDoc(), 'set_display_units', { unit: 'in', decimals: 2 })
    expect(doc.meta.display).toEqual({ unit: 'in', decimals: 2 })
    const b = (await query(doc, 'get_dimensions', { name: 'round' })).bodies[0]
    expect(dimLines(b, doc.meta.display).find((l) => l.key === 'round#X')!.text).toBe('1.57"')
    doc = run(doc, 'set_display_units', { unit: 'mm' })
    expect(doc.meta.display).toEqual({ decimals: 2 })
  }, 60_000)
})
