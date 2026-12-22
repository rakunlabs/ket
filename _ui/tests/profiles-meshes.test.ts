// SVG and DXF drawings as profiles, OBJ / PLY imports, decimate, the section
// and grounded checks, and where a boolean went wrong.
import { describe, expect, it } from 'vitest'

import { applyOp, command, emptyDoc, parseArgs, type Doc } from '../src/engine'
import { Kernel } from '../src/engine/kernel'
import { lettering } from '../src/engine/fonts'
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

const svg = (attrs: string, body: string) => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`
const poly = (pts: number[][], layer = '0', extra: (string | number)[] = []) => ['0', 'LWPOLYLINE', '8', layer, ...extra.map(String), '90', String(pts.length), '70', '1', ...pts.flatMap(([x, y]) => ['10', String(x), '20', String(y)])]
const square = (x: number, y: number, w: number, layer = '0', extra: (string | number)[] = []) => poly([[x, y], [x + w, y], [x + w, y + w], [x, y + w]], layer, extra)
const withBlocks = (blocks: string[], entities: string[]) => ['0', 'SECTION', '2', 'BLOCKS', ...blocks, '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...entities, '0', 'ENDSEC', '0', 'EOF'].join('\n')
const block = (name: string, base: number[], entities: string[], flags = 0) => ['0', 'BLOCK', '8', '0', '2', name, '70', String(flags), '10', String(base[0]), '20', String(base[1]), ...entities, '0', 'ENDBLK', '8', '0']
const insert = (name: string, g: Record<number, number>, layer = '0') => ['0', 'INSERT', '8', layer, '2', name, ...Object.entries(g).flatMap(([c, v]) => [c, String(v)])]
const circle = (x: number, y: number, r: number) => ['0', 'CIRCLE', '8', '0', '10', String(x), '20', String(y), '40', String(r)]
const boxOf = (b: [number, number][], want: number[], digits = 4) => b.flat().forEach((v, i) => expect(v, `box[${i}] of ${JSON.stringify(b)}`).toBeCloseTo(want[i], digits))

describe('SVG page and styles', () => {
  it('scales a viewBox evenly and places it by preserveAspectRatio', () => {
    const at = (par: string) => readVector(svg(`width="100mm" height="50mm" viewBox="0 0 10 10" ${par}`, '<rect width="10" height="10"/>'), 'svg').box
    boxOf(at(''), [25, 0, 75, 50])
    boxOf(at('preserveAspectRatio="xMinYMid"'), [0, 0, 50, 50])
    boxOf(at('preserveAspectRatio="xMaxYMax meet"'), [50, 0, 100, 50])
    boxOf(at('preserveAspectRatio="none"'), [0, 0, 100, 50])
    boxOf(at('preserveAspectRatio="xMidYMin slice"'), [0, -50, 100, 50])
  })

  it('reads units on shapes, a page without height, class styles and > in attributes', () => {
    const mm = readVector(svg('width="40mm" height="20mm"', '<rect width="40mm" height="20mm"/><circle cx="10mm" cy="10mm" r="2mm"/>'), 'svg')
    boxOf(mm.box, [0, 0, 40, 20])
    expect(mm.loops.map((l) => l.depth)).toEqual([0, 1])
    boxOf(readVector(svg('', '<rect y="10" width="96" height="96"/>'), 'svg').box, [0, 0, 25.4, 25.4])
    const styled = readVector(svg('width="10mm" height="10mm" viewBox="0 0 10 10"', '<style>.a{fill:red} .b, .c{display:none}</style><rect aria-label="a > b" class="a" width="10" height="10"/><rect class="b" x="2" y="2" width="3" height="3"/>'), 'svg')
    expect(styled.loops).toHaveLength(1)
  })
})

describe('outline nesting', () => {
  it('leaves out copies and paper space, and nests holes that touch the edge', () => {
    const twice = readVector(dxf([...square(0, 0, 10), ...square(0, 0, 10), ...circle(5, 5, 2), ...circle(5, 5, 2)], 4), 'dxf')
    expect(twice.loops.map((l) => l.depth)).toEqual([0, 1])
    expect(twice.warnings.join(' ')).toMatch(/2 outlines are drawn twice/)
    const paper = readVector(dxf([...square(0, 0, 10), ...square(-50, -50, 200, '0', [67, 1])], 4), 'dxf')
    boxOf(paper.box, [0, 0, 10, 10])
    expect(paper.warnings.join(' ')).toMatch(/1 paper space entity/)
    const touching = readVector(dxf([...square(0, 0, 10), ...poly([[10, 5], [7, 7], [7, 3]])], 4), 'dxf')
    expect(touching.loops.map((l) => l.depth)).toEqual([0, 1])
    const bar = readVector(dxf([...square(0, 0, 10), ...poly([[-5, 4], [15, 4], [15, 6], [-5, 6]])], 4), 'dxf')
    expect(bar.loops.map((l) => l.depth)).toEqual([0, 0])
    expect(bar.warnings.join(' ')).toMatch(/cross each other/)
  })

  it('reads a circle saved as a rational spline', () => {
    const w = Math.SQRT1_2
    const c = [[5, 0, 1], [5, 5, w], [0, 5, 1], [-5, 5, w], [-5, 0, 1], [-5, -5, w], [0, -5, 1], [5, -5, w], [5, 0, 1]]
    const spline = ['0', 'SPLINE', '8', '0', '70', '5', '71', '2', ...[0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4].flatMap((k) => ['40', String(k)]), ...c.flatMap((p) => ['41', String(p[2])]), ...c.flatMap((p) => ['10', String(p[0]), '20', String(p[1])])]
    const r = readVector(dxf(spline, 4), 'dxf')
    expect(Math.abs(r.loops[0].area - Math.PI * 25)).toBeLessThan(0.2)
  })
})

describe('DXF blocks', () => {
  it('places inserts: base point, scale, rotation, arrays, mirroring and nesting', () => {
    const blocks = [...block('PLATE', [5, 5], [...square(0, 0, 10), ...circle(5, 5, 2)]), ...block('PAIR', [0, 0], [...insert('plate', { 10: 0, 20: 0 }), ...insert('PLATE', { 10: 20, 20: 0 })])]
    boxOf(readVector(withBlocks(blocks, insert('Plate', { 10: 100, 20: 0, 41: 2, 42: 2 })), 'dxf').box, [90, -10, 110, 10])
    const rot = readVector(withBlocks(blocks, insert('PAIR', { 10: 0, 20: 0, 50: 90 })), 'dxf')
    boxOf(rot.box, [-5, -5, 5, 25])
    expect(rot.loops.map((l) => l.depth).sort()).toEqual([0, 0, 1, 1])
    // 3 columns 15 apart, 2 rows 20 apart.
    const grid = readVector(withBlocks(blocks, insert('PLATE', { 10: 5, 20: 5, 70: 3, 71: 2, 44: 15, 45: 20 })), 'dxf')
    expect(grid.loops).toHaveLength(12)
    boxOf(grid.box, [0, 0, 40, 30])
    // Extrusion -Z: the insertion point is mirrored too.
    boxOf(readVector(withBlocks(blocks, insert('PLATE', { 10: 20, 20: 0, 230: -1 })), 'dxf').box, [-25, -5, -15, 5])
    // A circle scaled unevenly is an ellipse.
    const oval = readVector(withBlocks(block('C', [0, 0], circle(0, 0, 5)), insert('C', { 10: 0, 20: 0, 41: 2, 42: 1 })), 'dxf')
    boxOf(oval.box, [-10, -5, 10, 5], 1)
    // The area is of the sampled outline, a little inside the curve.
    expect(Math.abs(oval.loops[0].area - Math.PI * 50)).toBeLessThan(1.5)
  })

  it('joins block shapes with others, follows layers, and survives missing or recursive blocks', () => {
    const half = block('HALF', [0, 0], [...line(0, 0, 10, 0, '0'), ...line(10, 0, 10, 10, '0'), ...line(3, 3, 4, 4, 'NOTES')])
    const r = readVector(withBlocks(half, [...insert('HALF', { 10: 0, 20: 0 }, 'CUT'), ...line(10, 10, 0, 0)]), 'dxf', { layer: 'CUT' })
    expect(r.loops[0].area).toBeCloseTo(50, 6)
    const loop = block('SELF', [0, 0], [...square(0, 0, 4), ...insert('SELF', { 10: 1, 20: 1 })])
    expect(readVector(withBlocks(loop, insert('SELF', { 10: 0, 20: 0 })), 'dxf').loops).toHaveLength(1)
    expect(readVector(withBlocks([], [...square(0, 0, 4), ...insert('GONE', { 10: 0, 20: 0 })]), 'dxf').warnings.join(' ')).toMatch(/block "GONE" not in the file/)
    const bomb = [...block('A0', [0, 0], square(0, 0, 1)), ...[1, 2, 3].flatMap((n) => block(`A${n}`, [0, 0], insert(`A${n - 1}`, { 10: 0, 20: 0, 70: 100, 44: 2 })))]
    expect(() => readVector(withBlocks(bomb, insert('A3', { 10: 0, 20: 0 })), 'dxf')).toThrow(/more than 20000 blocks/)
  })
})

describe('text in drawings', () => {
  const page = (t: string) => svg('width="100mm" height="50mm" viewBox="0 0 100 50"', t)
  it('leaves text out with a warning, or draws it with letters', () => {
    const t = page('<rect width="100" height="50"/><text x="50" y="30" font-size="10" text-anchor="middle">H&#72;<tspan dy="12" x="50">I</tspan></text>')
    const off = readVector(t, 'svg')
    expect(off.loops).toHaveLength(1)
    expect(off.warnings.join(' ')).toMatch(/1 text left out: letters: true/)
    const on = readVector(t, 'svg', { lettering })
    const letters = on.loops.filter((l) => l.depth === 1)
    expect(letters).toHaveLength(3)
    const xs = letters.slice(0, 2).flatMap((l) => [l.box[0][0], l.box[1][0]])
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(50, 1)
    // Baseline at y 30 of 50 from the top; the tspan 12 lower.
    expect(letters[0].box[0][1]).toBeCloseTo(20, 3)
    expect(letters[2].box[0][1]).toBeCloseTo(8, 3)
    expect(readVector(page('<rect width="9" height="9"/><text y="20">A漢</text>'), 'svg', { lettering }).warnings.join(' ')).toMatch(/no "漢"/)
  })

  it('places DXF TEXT by height and alignment, and strips MTEXT formatting', () => {
    const text = (g: (string | number)[]) => ['0', 'TEXT', '8', '0', ...g.map(String)]
    const left = readVector(dxf(text([10, 5, 20, 7, 40, 10, 1, 'H']), 4), 'dxf', { lettering })
    expect(left.box[0][1]).toBeCloseTo(7, 3)
    expect(left.box[1][1] - left.box[0][1]).toBeCloseTo(10, 1)
    const mid = readVector(dxf(text([10, 0, 20, 0, 40, 10, 72, 1, 73, 2, 11, 50, 21, 20, 50, 90, 1, 'H']), 4), 'dxf', { lettering })
    expect((mid.box[0][0] + mid.box[1][0]) / 2).toBeCloseTo(50, 1)
    expect((mid.box[0][1] + mid.box[1][1]) / 2).toBeCloseTo(20, 1)
    const m = readVector(dxf(['0', 'MTEXT', '8', '0', '10', '0', '20', '0', '40', '3', '71', '1', '1', '{\\fArial|b0;\\H2x;HI}\\PH'], 4), 'dxf', { lettering })
    expect(m.loops).toHaveLength(3)
    expect(m.box[1][1]).toBeCloseTo(0, 1)
    expect(m.box[0][1]).toBeCloseTo(-8, 1)
  })

  it('builds a plate with the letters cut out', () => {
    const doc = run(emptyDoc(), 'extrude', { name: 'sign', plane: 'XY', profile: { kind: 'svg', text: page('<rect width="100" height="50"/><text x="10" y="35" font-size="30">OK8</text>'), letters: true }, distance: 2 })
    const f = new Kernel().build(doc).features[0]
    expect(f.ok, f.error).toBe(true)
    expect(f.volume!).toBeLessThan(9900)
    expect(f.volume!).toBeGreaterThan(8000)
    // O leaves one island in its hole, 8 two.
    expect(f.solids).toBe(4)
  })
})

describe('decimate', () => {
  it('takes the finer of tolerance and budget, and says what the budget would need', () => {
    const base = run(emptyDoc(), 'blob', { name: 'ball', parts: [{ shape: 'sphere', at: [0, 0, 20], r: 20 }], resolution: 0.8 })
    const k = new Kernel()
    const light = (args: object) => k.build(run(base, 'decimate', { name: 'light', target: 'ball', ...args })).features[1]
    const used = (f: { info?: string }) => Number(/tolerance ([\d.]+)/.exec(f.info!)![1])
    const budget = light({ max_triangles: 2000 })
    const both = light({ max_triangles: 2000, tolerance: 2 })
    expect(both.triangles).toBe(budget.triangles)
    expect(used(both)).toBeLessThan(2)
    expect(both.warnings ?? []).toEqual([])
    const tight = light({ max_triangles: 2000, tolerance: 0.001 })
    expect(tight.triangles!).toBeGreaterThan(2000)
    expect(tight.warnings!.join(' ')).toMatch(/the budget needs tolerance [\d.]+ mm/)
  }, 60_000)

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
