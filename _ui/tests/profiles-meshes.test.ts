// SVG and DXF drawings as profiles, OBJ / PLY imports, decimate, the section
// and grounded checks, and where a boolean went wrong.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, parseArgs, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { readVector } from '../src/engine/vector-files'
import { parseOBJ, parsePLY } from '../src/engine/model-files'
import { booleanWhere } from '../src/engine/kernel/boolean-where'
import './setup'

const run = (doc: Doc, cmd: string, args: unknown): Doc => applyOp(doc, { cmd, args: parseArgs(command(cmd)!, args) }).doc
const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer

// A 40 × 20 mm plate (mm units by width/viewBox) with a round hole, a square hole holding an island, and a curved notch.
const SVG = `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="20mm" viewBox="0 0 40 20">
  <g id="part" transform="translate(0,0)">
    <path d="M0,0 H40 V20 h-40 Z M30 10 a3 3 0 1 0 -6 0 a3 3 0 1 0 6 0 z" />
    <rect x="4" y="4" width="12" height="12" />
    <circle cx="10" cy="10" r="2" />
  </g>
  <rect id="other" x="100" y="100" width="5" height="5" />
  <!-- <rect x="0" y="0" width="999" height="999"/> -->
</svg>`

// A DXF in inches: a 2 × 1 in outline from LINEs on layer CUT, a circle hole, and a slot as an LWPOLYLINE with bulges.
const dxf = (entities: string[], insunits = 1) =>
  ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', String(insunits), '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...entities, '0', 'ENDSEC', '0', 'EOF'].join('\n')
const line = (x1: number, y1: number, x2: number, y2: number, layer = 'CUT') => ['0', 'LINE', '8', layer, '10', String(x1), '20', String(y1), '11', String(x2), '21', String(y2)]
const DXF = dxf([
  ...line(0, 0, 2, 0),
  ...line(2, 1, 2, 0), // reversed: chaining flips it
  ...line(2, 1, 0, 1),
  ...line(0, 1, 0, 0),
  ...['0', 'CIRCLE', '8', 'CUT', '10', '0.5', '20', '0.5', '40', '0.2'],
  // Slot 0.8 long, 0.3 wide: two straight sides and two half circles (bulge 1).
  ...['0', 'LWPOLYLINE', '8', 'CUT', '90', '4', '70', '1', '10', '1.2', '20', '0.35', '10', '1.7', '20', '0.35', '42', '1', '10', '1.7', '20', '0.65', '10', '1.2', '20', '0.65', '42', '1'],
  ...line(5, 5, 6, 6, 'NOTES'),
])

describe('vector profiles', () => {
  it('reads SVG paths, rects, circles and arcs into nested loops, in mm, Y up', () => {
    const r = readVector(SVG, 'svg', { id: 'part' })
    expect(r.loops.map((l) => l.depth).sort()).toEqual([0, 1, 1, 2])
    // The plate: 40 × 20 mm, its bottom-left corner at 0, 0 (Y flipped).
    expect(r.box[0][0]).toBeCloseTo(0, 6)
    expect(r.box[1][0]).toBeCloseTo(40, 6)
    expect(r.box[1][1]).toBeCloseTo(20, 6)
    const outer = r.loops.find((l) => l.depth === 0)!
    expect(outer.area).toBeCloseTo(800, 3)
    // The arc hole (r 3) at (27, 20 - 10).
    const arc = r.loops.find((l) => l.depth === 1 && Math.abs(l.area - Math.PI * 9) < 0.5)!
    expect((arc.box[0][0] + arc.box[1][0]) / 2).toBeCloseTo(27, 1)
    // px without width: 96 dpi.
    const px = readVector('<svg xmlns="http://www.w3.org/2000/svg"><rect width="96" height="48"/></svg>', 'svg')
    expect(px.box[1][0] - px.box[0][0]).toBeCloseTo(25.4, 6)
    // fit sets the width, center places it.
    const fit = readVector(SVG, 'svg', { id: 'part', fit: 80, center: [0, 0] })
    expect(fit.box[1][0] - fit.box[0][0]).toBeCloseTo(80, 6)
    expect(fit.box[0][1]).toBeCloseTo(-20, 6)
    expect(() => readVector(SVG, 'svg', { id: 'nope' })).toThrow(/no element with id "nope"/)
  })

  it('chains DXF lines into loops, honours $INSUNITS and bulges, and says what is open', () => {
    const r = readVector(DXF, 'dxf', { layer: 'CUT' })
    expect(r.units).toBe('inches')
    expect(r.loops).toHaveLength(3)
    expect(r.box[1][0]).toBeCloseTo(50.8, 4)
    const slot = r.loops.find((l) => l.depth === 1 && l.loop.kind === 'path')!
    // 0.5 × 0.3 in rectangle plus a 0.15 in radius circle.
    expect(slot.area).toBeCloseTo((0.5 * 0.3 + Math.PI * 0.15 ** 2) * 25.4 ** 2, 0)
    // Every layer: the NOTES line is open and left out with a warning.
    const all = readVector(DXF, 'dxf')
    expect(all.warnings.join(' ')).toMatch(/1 open segment/)
    expect(() => readVector(dxf([...line(0, 0, 10, 0), ...line(10, 0, 10, 10), ...line(10, 10, 0, 9)], 4), 'dxf')).toThrow(/3 open segments.*Join them/)
    expect(() => readVector(DXF, 'dxf', { layer: 'X' })).toThrow(/layers CUT, NOTES/)
  })

  it('reads mirrored-OCS entities, full-circle arcs and a BOM in a DXF', () => {
    // LINEs are in world coordinates even with extrusion 0, 0, -1; the CIRCLE is in the mirrored OCS (x -5 → world 5).
    const mirrored = (e: string[]) => [...e, '210', '0', '220', '0', '230', '-1']
    const r = readVector(
      '\ufeff' +
        dxf(
          [
            ...mirrored(line(0, 0, 10, 0)),
            ...mirrored(line(10, 0, 10, 10)),
            ...mirrored(line(10, 10, 0, 10)),
            ...mirrored(line(0, 10, 0, 0)),
            ...mirrored(['0', 'CIRCLE', '8', 'CUT', '10', '-5', '20', '5', '40', '2']),
            // An ARC from 0° to 360° is a whole circle.
            ...['0', 'ARC', '8', 'CUT', '10', '30', '20', '5', '40', '3', '50', '0', '51', '360'],
          ],
          4,
        ),
      'dxf',
    )
    expect(r.box[0][0]).toBeCloseTo(0, 6)
    const hole = r.loops.find((l) => l.loop.kind === 'circle' && l.loop.r === 2)!
    expect(hole.depth).toBe(1)
    expect(r.loops.some((l) => l.loop.kind === 'circle' && l.loop.r === 3 && l.depth === 0)).toBe(true)
    expect(r.warnings.join(' ')).not.toMatch(/open segment/)
  })

  it('extrudes an SVG and a DXF with holes, and loads a drawing URL before the build', async () => {
    let doc = run(emptyDoc(), 'extrude', { name: 'plate', plane: 'XY', profile: { kind: 'svg', text: SVG, id: 'part' }, distance: 2 })
    const k = new Kernel()
    let r = k.build(doc)
    expect(r.features[0].error).toBeUndefined()
    // 800 - 36 (square hole) + 4π (island) - 9π (round hole), times 2 mm.
    expect(r.features[0].volume!).toBeCloseTo((800 - 144 + Math.PI * 4 - Math.PI * 9) * 2, 0)

    const url = 'ket:asset/abc/gasket.dxf'
    doc = run(doc, 'extrude', { name: 'gasket', plane: 'XY', offset: 10, profile: { kind: 'dxf', url, layer: 'CUT', center: [0, 0] }, distance: 1 })
    expect(k.missingImports(doc)).toEqual([url])
    expect(k.build(doc).features[1].error).toMatch(/not loaded yet/)
    await k.loadImport(url, buf(DXF))
    r = k.build(doc)
    const g = r.features[1]
    expect(g.ok).toBe(true)
    expect(g.bbox![1][0] - g.bbox![0][0]).toBeCloseTo(50.8, 3)
    expect((g.bbox![0][0] + g.bbox![1][0]) / 2).toBeCloseTo(0, 3)
    const area = 2 * 25.4 * 25.4 - Math.PI * (0.2 * 25.4) ** 2 - (0.5 * 0.3 + Math.PI * 0.15 ** 2) * 25.4 ** 2
    expect(g.volume!).toBeCloseTo(area, 0)
    // Verify with a section check: one outside, two holes.
    doc = run(doc, 'set_checks', { checks: [{ name: 'gasket_holes', kind: 'section', target: 'gasket', axis: 'Z', at: 10.5, loops: 3, holes: 2 }] })
    k.build(doc)
    const c = k.checks(doc)[0]
    expect(c.ok, c.detail).toBe(true)
    expect(c.detail).toMatch(/3 loops \(1 material, 2 holes\)/)

    // Revolve takes a drawing too (half section on XZ).
    const half = '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"><rect x="5" y="0" width="5" height="10"/></svg>'
    doc = run(doc, 'revolve', { name: 'ring', plane: 'XZ', profile: { kind: 'svg', text: half }, axis: 'Z' })
    const ring = k.build(doc).features[2]
    expect(ring.ok, ring.error).toBe(true)
    expect(ring.volume!).toBeCloseTo(Math.PI * (100 - 25) * 10, 0)
  }, 60_000)
})

describe('OBJ and PLY import', () => {
  const OBJ = `# a 10 mm cube with quads and negative indices
o cube
v 0 0 0
v 10 0 0
v 10 10 0
v 0 10 0
v 0 0 10
v 10 0 10
v 10 10 10
v 0 10 10
g sides
f 1 4 3 2
f 5 6 7 8
f 1 2 6 5
f 2/1 3/1 7/1 6/1
f -5 -1 -2 -6
f 4 1 5 8
`
  it('parses OBJ and PLY (ascii, binary both endians) into the same mesh', () => {
    const o = parseOBJ(OBJ)
    expect(o.positions.length).toBe(24)
    expect(o.triangles.length).toBe(36)
    expect(() => parseOBJ('v 0 0 0\nf 1 2 3')).toThrow(/refers to no vertex/)
    // Trailing comments and \ line continuations.
    const tail = parseOBJ('v 0 0 0 # origin\nv 1 0 0\nv 0 1 0\nf 1 2 \\\n 3 # one triangle\n')
    expect(Array.from(tail.triangles)).toEqual([0, 1, 2])

    const verts = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]]
    const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [3, 7, 6, 2], [3, 0, 4, 7]]
    const ascii = `ply\nformat ascii 1.0\nelement vertex 8\nproperty float x\nproperty float y\nproperty float z\nelement face 6\nproperty list uchar int vertex_indices\nend_header\n${verts.map((v) => v.join(' ')).join('\n')}\n${faces.map((f) => `4 ${f.join(' ')}`).join('\n')}\n`
    const a = parsePLY(buf(ascii))
    expect(a.triangles.length).toBe(36)
    for (const le of [true, false]) {
      const head = `ply\nformat binary_${le ? 'little' : 'big'}_endian 1.0\nelement vertex 8\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nelement face 6\nproperty list uchar int vertex_indices\nend_header\n`
      const h = new TextEncoder().encode(head)
      const body = new DataView(new ArrayBuffer(8 * 13 + 6 * 17))
      let o = 0
      for (const v of verts) {
        for (const x of v) {
          body.setFloat32(o, x, le)
          o += 4
        }
        body.setUint8(o++, 255)
      }
      for (const f of faces) {
        body.setUint8(o++, 4)
        for (const i of f) {
          body.setInt32(o, i, le)
          o += 4
        }
      }
      const all = new Uint8Array(h.length + body.byteLength)
      all.set(h)
      all.set(new Uint8Array(body.buffer), h.length)
      const b = parsePLY(all.buffer)
      expect(Array.from(b.positions)).toEqual(Array.from(a.positions))
      expect(Array.from(b.triangles)).toEqual(Array.from(a.triangles))
    }
    expect(() => parsePLY(buf('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n'))).toThrow(/point cloud/)
  })

  it('imports an OBJ as a mesh body and cuts it', async () => {
    const url = 'ket:asset/a1/cube.obj'
    let doc = run(emptyDoc(), 'import', { name: 'cube', url })
    doc = run(doc, 'box', { name: 'notch', size: [4, 4, 20], center: true, translate: [5, 5, 5] })
    doc = run(doc, 'boolean', { name: 'cut', op: 'cut', target: 'cube', tools: ['notch'] })
    const k = new Kernel()
    await k.loadImport(url, buf(OBJ))
    const r = k.build(doc)
    expect(r.features[0].triangles).toBe(12)
    expect(r.features[2].volume!).toBeCloseTo(1000 - 160, 3)
  }, 60_000)
})

describe('decimate', () => {
  it('simplifies a mesh to a budget, reports it and keeps the shape', () => {
    let doc = run(emptyDoc(), 'blob', { name: 'ball', parts: [{ shape: 'sphere', at: [0, 0, 20], r: 20 }], resolution: 0.8 })
    doc = run(doc, 'decimate', { name: 'ball_light', target: 'ball', max_triangles: 2000 })
    const k = new Kernel()
    const r = k.build(doc)
    const [full, light] = r.features
    expect(full.triangles!).toBeGreaterThan(5000)
    expect(light.ok, light.error).toBe(true)
    expect(light.triangles!).toBeLessThanOrEqual(2000)
    expect(light.info).toMatch(/→ \d+ triangles at tolerance [\d.]+ mm, volume change/)
    expect(Math.abs(light.volume! - full.volume!) / full.volume!).toBeLessThan(0.05)
    expect(r.bodies).toEqual(['ball_light'])
    // A B-rep body is tessellated first; a tolerance that would destroy it is refused.
    doc = run(doc, 'cylinder', { name: 'rod', r: 5, h: 30 })
    doc = run(doc, 'decimate', { name: 'rod_mesh', target: 'rod', tolerance: 0.05 })
    doc = run(doc, 'decimate', { name: 'bad', target: 'rod_mesh', tolerance: 100 })
    const r2 = k.build(doc)
    expect(r2.features.find((f) => f.name === 'rod_mesh')!.ok).toBe(true)
    expect(r2.features.find((f) => f.name === 'bad')!.error).toMatch(/loses the shape/)
    expect(() => run(doc, 'decimate', { name: 'x', target: 'ball_light' })).not.toThrow()
    const r3 = k.build(run(doc, 'decimate', { name: 'x', target: 'ball_light' }))
    expect(r3.features.find((f) => f.name === 'x')!.error).toMatch(/max_triangles .* or tolerance/)
  }, 60_000)
})

describe('section and grounded checks', () => {
  it('counts the loops of a cut and says whether a body stands on the plate', () => {
    let doc = run(emptyDoc(), 'box', { name: 'outer', size: [30, 30, 20] })
    doc = run(doc, 'box', { name: 'inner', size: [26, 26, 30], translate: [0, 0, 2] })
    doc = run(doc, 'boolean', { name: 'cup', op: 'cut', target: 'outer', tools: ['inner'] })
    doc = run(doc, 'box', { name: 'stick', size: [2, 2, 30], translate: [40, 0, 0], rotate: [0, 30, 0] })
    doc = run(doc, 'box', { name: 'floating', size: [5, 5, 5], translate: [0, 50, 3] })
    doc = run(doc, 'set_checks', {
      checks: [
        { name: 'wall_ring', kind: 'section', target: 'cup', axis: 'Z', at: 10, loops: 2, holes: 1, min_area: 200 },
        { name: 'floor', kind: 'section', target: 'cup', axis: 'Z', at: 1, loops: 1, max_area: 900 },
        { name: 'too_many', kind: 'section', target: 'cup', axis: 'Z', at: 10, loops: 1 },
        { name: 'cup_stands', kind: 'grounded', target: 'cup', min_area: 800 },
        { name: 'stick_stands', kind: 'grounded', target: 'stick' },
        { name: 'float_stands', kind: 'grounded', target: 'floating' },
      ],
    })
    const k = new Kernel()
    expect(k.build(doc).ok).toBe(true)
    const c = Object.fromEntries(k.checks(doc).map((x) => [x.name, x]))
    expect(c.wall_ring.ok, c.wall_ring.detail).toBe(true)
    expect(c.wall_ring.detail).toMatch(/area 224\.00 mm²/)
    expect(c.floor.ok, c.floor.detail).toBe(true)
    expect(c.too_many.ok).toBe(false)
    expect(c.too_many.detail).toMatch(/2 loops.*expected 1 loops/)
    expect(c.cup_stands.ok, c.cup_stands.detail).toBe(true)
    expect(c.cup_stands.detail).toMatch(/contact area 900\.00 mm²/)
    // A leaning stick touches with a corner: its weight is beside the footprint.
    expect(c.stick_stands.ok).toBe(false)
    expect(c.stick_stands.detail).toMatch(/outside the footprint|below/)
    expect(c.float_stands.ok).toBe(false)
    expect(c.float_stands.detail).toMatch(/3\.000 mm above z = 0. Move it by -3\.000 mm/)
  })
})

describe('boolean location', () => {
  it('says where a missed tool is and how far to move it', () => {
    const s = booleanWhere('cut', 'usb_hole', [[20.3, -2, 1], [25, 2, 4]], 'case', [[-20, -15, 0], [20, 15, 10]])
    expect(s).toMatch(/0\.3 mm apart along X/)
    expect(s).toMatch(/move "usb_hole" 0\.8 mm along -X so it overlaps "case" by 0\.5 mm/)
    const flush = booleanWhere('cut', 'slot', [[-5, -5, 0], [5, 5, 10]], 'plate', [[-20, -20, 0], [20, 20, 10]])
    expect(flush).toMatch(/\+Z face is coplanar with the \+Z face of "plate" at z = 10/)
    expect(flush).toMatch(/1 mm longer past z = 10/)
  })

  it('puts the location into the build warning of a cut that removes nothing', () => {
    let doc = run(emptyDoc(), 'box', { name: 'case', size: [40, 30, 10] })
    doc = run(doc, 'box', { name: 'usb_hole', size: [5, 4, 3], translate: [22.8, 0, 3] })
    doc = run(doc, 'boolean', { name: 'case_cut', op: 'cut', target: 'case', tools: ['usb_hole'] })
    const r = new Kernel().build(doc)
    const w = r.features[2].warnings!.join(' ')
    expect(w).toMatch(/removed no material/)
    expect(w).toMatch(/move "usb_hole" 0\.8 mm along -X so it overlaps "case" by 0\.5 mm/)
  })
})
