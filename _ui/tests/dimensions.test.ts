// Dimensions on the model: get_dimensions lists a body's sizes with the
// expressions behind them, measure_element reads a picked face or edge, and
// set_dimension writes a change to the field or the parameter it names.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, localKernel, parseArgs, type Doc } from '../src/engine'
import { type DimLine } from '../src/engine/dimensions'
import { Kernel } from '../src/engine/kernel'
import { dropOverlaps, faceCamera, fmtValue, layoutDims } from '../src/lib/dim-draw'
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
    await expect(query(doc, 'measure_element', { name: 'round', face: 999 })).rejects.toThrow(/does not exist/)
    await expect(query(doc, 'measure_element', { name: 'round' })).rejects.toThrow(/exactly one of face or edge/)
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
})
