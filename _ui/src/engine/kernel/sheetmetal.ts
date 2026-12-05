// Building a sheet_metal feature (base plate, bend zones as partial
// cylinder shells, flanges as plates) and unfolding a built body into its
// flat pattern: every flat region of the folded part is cut at its
// mid-plane (so holes and cut-outs made later with boolean, hole, ... come
// along), mapped into the flat, and joined with the bend strips.

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import type { Feature } from '../doc'
import type { Kernel } from '../kernel'
import { difference, intersect, unionRegions } from '../pcb/poly'
import { type FlatRegion, type P2, type PlannedBend, type PlannedChain, type SheetPlan, cleanRings, flatRegions, planSheetMetal, rotationMatrix, plannedVolume, ringArea, stripRect } from '../sheetmetal'
import { manifoldLib, type MeshBody } from '../mesh-body'
import { num } from '../expr'
import { place, vec } from './placement'
import { volumeOf } from './shapes'
import type { V3 } from './types'

type F = Extract<Feature, { type: 'sheet_metal' }>

const toPts = (r: P2[]) => r.map(([x, y]) => ({ x, y }))
const fromPts = (r: { x: number; y: number }[]): P2[] => r.map((q) => [q.x, q.y])
const fromAll = (rs: { x: number; y: number }[][]): P2[][] => cleanRings(rs.map(fromPts))

/** The base region of the flat: the planned base without its relief slots. */
export function baseRings(plan: SheetPlan): P2[][] {
  if (!plan.reliefs.length) return plan.base
  return fromAll(difference(plan.base.map(toPts), plan.reliefs.map(toPts)))
}

function ringDrawing(r: P2[]): R.Drawing {
  let pen = R.draw(r[0])
  for (const q of r.slice(1)) pen = pen.lineTo(q)
  return pen.close()
}

/** One flanged edge as a solid: its cross-section extruded along the edge (bends are cylinder shells). */
function chainSolid(c: PlannedChain): Shape3D {
  const same = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-7
  let cur = c.start
  let pen = R.draw(cur)
  for (const op of c.ops) {
    if (same(op.to, cur)) continue
    pen = op.kind === 'arc' ? pen.threePointsArcTo(op.to, op.mid) : pen.lineTo(op.to)
    cur = op.to
  }
  const d = pen.close()
  // Section plane: x along the outward normal o (s), y up (z); its normal o × Z runs along ±e.
  const nrm: V3 = [c.o[1], -c.o[0], 0]
  const along = nrm[0] * c.e[0] + nrm[1] * c.e[1] > 0
  const t = along ? c.t0 : c.t1
  const origin: V3 = [c.a[0] + c.e[0] * t, c.a[1] + c.e[1] * t, 0]
  const sk = d.sketchOnPlane(new R.Plane(origin, [c.o[0], c.o[1], 0], nrm)) as R.Sketch
  return sk.extrude(c.t1 - c.t0) as Shape3D
}

export function makeSheetMetal(k: Kernel, f: F, warnings: string[]): Shape3D {
  const plan = planSheetMetal(f, k.parameters)
  warnings.push(...plan.warnings)
  const base = baseRings(plan)
  // Outer rings are solids; rings inside them (counter-wound) are holes.
  const solid = (r: P2[]) => ringDrawing(r).sketchOnPlane('XY', 0).extrude(plan.T) as Shape3D
  let shape: Shape3D | undefined
  for (const r of base.filter((x) => ringArea(x) > 0)) {
    const s = solid(r)
    shape = shape ? shape.fuse(s) : s
  }
  if (!shape) throw new Error('the base has no area left after the reliefs; make the reliefs smaller')
  for (const r of base.filter((x) => ringArea(x) < 0)) shape = shape.cut(solid(r))
  for (const c of plan.chains) {
    try {
      shape = shape.fuse(chainSolid(c))
    } catch (e) {
      throw new Error(`the flange on ${c.label} could not be built (${e instanceof Error ? e.message : String(e)}); check its lengths and angles`)
    }
  }
  for (const k of plan.corners) {
    try {
      shape = shape.fuse(ringDrawing(k.ring).sketchOnPlane('XY', k.z[0]).extrude(k.z[1] - k.z[0]) as Shape3D)
    } catch (e) {
      throw new Error(`a closed corner could not be built (${e instanceof Error ? e.message : String(e)}); use corner "open" or check the flange lengths`)
    }
  }
  const want = plannedVolume(plan, base)
  const got = volumeOf(shape)
  if (got < want * 0.999 - 1e-6) warnings.push(`flanges collide (the folded part is ${(want - got).toFixed(1)} mm³ smaller than its pieces): change angles, lengths or corner_gap so they clear each other`)
  for (const h of plan.cornerReliefs) shape = shape.cut(R.makeCylinder(h.r, h.z[1] - h.z[0] + 2, [h.at[0], h.at[1], h.z[0] - 1], [0, 0, 1]) as Shape3D)
  return place(shape, f, k.parameters, f.name)
}

/** A row-major 3×3 times a vector. */
const mv = (m: number[], v: V3): V3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]]

/** Rings oriented by nesting: material counter-clockwise, holes clockwise (Clipper's convention). */
function orient(rings: P2[][]): P2[][] {
  const inside = (p: P2, r: P2[]) => {
    let c = false
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      if (r[i][1] > p[1] !== r[j][1] > p[1] && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c
    }
    return c
  }
  return rings.map((r, i) => {
    const a = Math.abs(ringArea(r))
    const depth = rings.filter((o, j) => j !== i && Math.abs(ringArea(o)) > a && inside(r[0], o)).length
    return depth % 2 === 0 === ringArea(r) > 0 ? r : [...r].reverse()
  })
}

export interface FlatPattern {
  /** Outline and holes, oriented (outers CCW, holes CW). */
  rings: P2[][]
  /** Bend center lines in the flat, with what each bend does. */
  bendLines: { line: [P2, P2]; label: string }[]
  plan: SheetPlan
  /** Volume of the built body, to compare with flat area × T. */
  volume: number
}

/** Features that keep a body where its sheet_metal put it: the flat pattern follows them back. */
const KEEPS_PLACE = new Set(['boolean', 'hole', 'fillet', 'chamfer', 'shaft_feature', 'insert_boss'])

/** x → A·x + b (A row-major 3×3, a rotation or a reflection). */
interface Pose {
  A: number[]
  b: V3
}
const IDENT: Pose = { A: [1, 0, 0, 0, 1, 0, 0, 0, 1], b: [0, 0, 0] }
const mm = (P: number[], Q: number[]) => Array.from({ length: 9 }, (_, k) => P[Math.floor(k / 3) * 3] * Q[k % 3] + P[Math.floor(k / 3) * 3 + 1] * Q[3 + (k % 3)] + P[Math.floor(k / 3) * 3 + 2] * Q[6 + (k % 3)])
/** outer ∘ inner. */
const compose = (outer: Pose, inner: Pose): Pose => {
  const Ab = mv(outer.A, inner.b)
  return { A: mm(outer.A, inner.A), b: [Ab[0] + outer.b[0], Ab[1] + outer.b[1], Ab[2] + outer.b[2]] }
}
const axisRotation = (axis: V3, deg: number): number[] => {
  const [x, y, z] = axis
  const a = (deg * Math.PI) / 180
  const [c, s, C] = [Math.cos(a), Math.sin(a), 1 - Math.cos(a)]
  return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C]
}
const about = (A: number[], c: V3): Pose => {
  const Ac = mv(A, c)
  return { A, b: [c[0] - Ac[0], c[1] - Ac[1], c[2] - Ac[2]] }
}

export interface SheetSource {
  f: F
  /** Where the sheet_metal feature's frame sits in the body's frame, after transforms, mirrors and the chosen copy. */
  pose: Pose
  /** Multi-copy features on the way: the chosen copy's own solid (target body under pose), to cut the others away. */
  isolate: { target: string; pose: Pose }[]
}

/** The sheet_metal feature a body comes from (through cuts, holes, fillets, transforms, mirrors and patterns). */
export function sheetSource(k: Kernel, body: string, instance?: number): SheetSource {
  const doc = k.doc
  const p = k.parameters
  let f = doc?.features.find((x) => x.name === body)
  if (!f) throw new Error(`no feature "${body}"; features are: ${doc?.features.map((x) => x.name).join(', ') || '(none)'}`)
  const path: string[] = []
  let pose = IDENT
  const isolate: SheetSource['isolate'] = []
  let copies: string | undefined
  const n = (e: Parameters<typeof num>[0], what: string, fb?: number) => num(e, p, what, fb)
  const pick = (g: Feature, count: number, what: string): number => {
    if (count <= 1) return 0
    if (copies) throw new Error(`"${body}" holds copies of copies (${copies} and ${g.name}): unfold "${(g as { target: string }).target}" or an earlier body instead`)
    copies = g.name
    if (instance === undefined) throw new Error(`"${body}" holds ${count} copies of the sheet metal part (${what} "${g.name}"): give instance 0..${count - 1} (0 is the original) to unfold one; they share one flat pattern unless later cuts differ`)
    if (!Number.isInteger(instance) || instance < 0 || instance >= count) throw new Error(`instance ${instance}: "${g.name}" makes copies 0..${count - 1}`)
    return instance
  }
  for (let i = 0; i < 64 && f; i++) {
    if (f.type === 'sheet_metal') {
      if (instance !== undefined && !copies) throw new Error(`instance ${instance}: "${body}" holds one copy of the part (no pattern or mirror on the way); leave instance out`)
      return { f, pose, isolate }
    }
    path.push(`${f.name} (${f.type})`)
    const g: Feature = f
    let step: Pose | undefined
    if (KEEPS_PLACE.has(g.type)) step = IDENT
    else if (g.type === 'transform' && !g.mate) {
      const A = rotationMatrix(vec(g.rotate, p, `${g.name}.rotate`))
      let b = vec(g.translate, p, `${g.name}.translate`)
      if (g.align) {
        const m = k.meshOf(g.target).place(vec(g.rotate, p, `${g.name}.rotate`), [0, 0, 0])
        try {
          b = k.alignOffset(g, m.bbox())
        } finally {
          m.delete()
        }
      }
      step = { A, b }
    } else if (g.type === 'mirror') {
      const off = n(g.offset, `${g.name}.offset`, 0)
      const [x, y, z]: V3 = g.plane === 'XY' ? [0, 0, 1] : g.plane === 'XZ' ? [0, 1, 0] : [1, 0, 0]
      const image: Pose = { A: [1 - 2 * x * x, -2 * x * y, -2 * x * z, -2 * x * y, 1 - 2 * y * y, -2 * y * z, -2 * x * z, -2 * y * z, 1 - 2 * z * z], b: [2 * off * x, 2 * off * y, 2 * off * z] }
      step = g.keep === false ? image : pick(g, 2, 'mirror') === 1 ? image : IDENT
      if (g.keep !== false) isolate.push({ target: g.target, pose: compose(pose, step) })
    } else if (g.type === 'pattern') {
      if (g.kind === 'polar') {
        const count = Math.round(n(g.count, `${g.name}.count`))
        const total = n(g.angle, `${g.name}.angle`, 360)
        const st = total >= 360 ? 360 / count : count > 1 ? total / (count - 1) : 0
        const axis: V3 = g.axis === 'X' ? [1, 0, 0] : g.axis === 'Y' ? [0, 1, 0] : [0, 0, 1]
        step = about(axisRotation(axis, st * pick(g, count, 'polar pattern')), vec(g.center, p, `${g.name}.center`))
        if (count > 1) isolate.push({ target: g.target, pose: compose(pose, step) })
      } else if (g.kind === 'linear') {
        const count = Math.round(n(g.count, `${g.name}.count`))
        const sv = vec(g.step, p, `${g.name}.step`)
        const j = pick(g, count, 'pattern')
        step = { A: IDENT.A, b: [sv[0] * j, sv[1] * j, sv[2] * j] }
        if (count > 1) isolate.push({ target: g.target, pose: compose(pose, step) })
      } else {
        const cx = Math.round(n(g.count[0], `${g.name}.count[0]`))
        const cy = Math.round(n(g.count[1], `${g.name}.count[1]`))
        const j = pick(g, cx * cy, 'grid pattern (copy i·count[1] + j for column i, row j)')
        step = { A: IDENT.A, b: [n(g.step[0], `${g.name}.step[0]`) * Math.floor(j / cy), n(g.step[1], `${g.name}.step[1]`) * (j % cy), 0] }
        if (cx * cy > 1) isolate.push({ target: g.target, pose: compose(pose, step) })
      }
    }
    if (!step || !('target' in g)) break
    pose = compose(pose, step)
    const t: string = (g as { target: string }).target
    f = doc!.features.find((x) => x.name === t)
  }
  throw new Error(`"${body}" does not come from a sheet_metal feature through boolean, hole, fillet, chamfer, transform, mirror or pattern (followed ${path.join(' ← ')}); unfold the sheet_metal body or a body made from it by those`)
}

/**
 * The flat pattern of a built body that comes from a sheet_metal feature:
 * each flat region is cut at its mid-plane and mapped into the flat, then
 * joined with the bend strips.
 */
export function flatPattern(k: Kernel, body: string, instance?: number): FlatPattern {
  const source = sheetSource(k, body, instance)
  const plan = planSheetMetal(source.f, k.parameters)
  // The part's placement in the body: the sheet_metal's own, then what came after it.
  const own: Pose = { A: plan.rotation, b: plan.translation }
  const total = compose(source.pose, own)
  plan.rotation = total.A
  plan.translation = total.b
  const regions = flatRegions(plan, baseRings(plan))
  const pieces: P2[][] = []
  const bodyMesh = (): MeshBody => {
    let m = k.meshOf(body)
    // Keep only the chosen copy: what lies inside its own solid.
    for (const iso of source.isolate) m = m.boolean('intersect', [k.meshOf(iso.target).pose(iso.pose.A, iso.pose.b)])
    return m
  }
  const m = bodyMesh()
  let volume: number
  try {
    volume = m.volume()
    for (const g of regions) pieces.push(...regionCut(plan, g, m))
  } finally {
    m.delete()
  }
  // Bend strips: planned, less what cuts took out of the bend zone (unrolled at the neutral radius).
  const bendHoles: P2[][] = []
  const m2 = bodyMesh()
  try {
    for (const c of plan.chains) {
      for (const b of c.bends) {
        const strip = stripRect(c, b.flat_from, b.flat_to)
        pieces.push(strip)
        const material = unrollBend(plan, c, b, m2)
        bendHoles.push(...fromAll(difference([toPts(strip)], material.map(toPts))).filter((h) => !sliver(h)))
      }
    }
  } finally {
    m2.delete()
  }
  let rings = fromAll(unionRegions(cleanRings(pieces).map(toPts)))
  if (bendHoles.length) rings = fromAll(difference(rings.map(toPts), bendHoles.map(toPts)))
  const bendLines: FlatPattern['bendLines'] = []
  for (const c of plan.chains) {
    c.bends.forEach((b, i) => {
      const s = (b.flat_from + b.flat_to) / 2
      bendLines.push({
        line: [
          [c.a[0] + c.e[0] * c.t0 + c.o[0] * s, c.a[1] + c.e[1] * c.t0 + c.o[1] * s],
          [c.a[0] + c.e[0] * c.t1 + c.o[0] * s, c.a[1] + c.e[1] * c.t1 + c.o[1] * s],
        ],
        label: `${c.label}${c.bends.length > 1 ? ` #${i + 1}` : ''} ${b.direction.toUpperCase()} ${b.hem ? `HEM ${b.hem.toUpperCase()} ${r3(b.angle)}°` : `${b.angle}°`} R${r3(b.R)}`,
      })
    })
  }
  return { rings, bendLines, plan, volume }
}

const r3 = (v: number) => Math.round(v * 1000) / 1000

/** export_flat's answer: the flat outline, bend table and checks, plus the geometry for the DXF. */
export function flatReport(k: Kernel, body: string, instance?: number): Record<string, unknown> & { loops: P2[][]; bends: { line: [P2, P2]; label: string }[] } {
  const fp = flatPattern(k, body, instance)
  const { plan } = fp
  const outers = fp.rings.filter((r) => ringArea(r) > 0)
  const holes = fp.rings.filter((r) => ringArea(r) < 0)
  const area = fp.rings.reduce((s, r) => s + ringArea(r), 0)
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const r of fp.rings) for (const [x, y] of r) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)]
  const T = plan.T
  const warnings = [...plan.warnings]
  if (outers.length > 1) warnings.push(`the flat falls apart into ${outers.length} pieces: a cut goes all the way across; that is what the laser cuts, check it is meant`)
  // Holes close to a bend line distort when bent: keep them 2·T + R from the bend zone.
  for (const h of holes) {
    for (const c of plan.chains) {
      for (const b of c.bends) {
        const lim = 2 * T + b.R
        const across = h.map((q) => (q[0] - c.a[0]) * c.o[0] + (q[1] - c.a[1]) * c.o[1])
        const along = h.map((q) => (q[0] - c.a[0]) * c.e[0] + (q[1] - c.a[1]) * c.e[1])
        if (Math.max(...along) < c.t0 || Math.min(...along) > c.t1) continue
        const gap = Math.max(b.flat_from - Math.max(...across), Math.min(...across) - b.flat_to)
        if (gap < lim - 1e-6) {
          warnings.push(`a cut-out at [${r3(Math.min(...h.map((q) => q[0])))}, ${r3(Math.min(...h.map((q) => q[1])))}] in the flat is ${r3(Math.max(gap, 0))} mm from the bend on ${c.label} (keep ≥ 2·T + R = ${r3(lim)} mm, or it stretches when bent; or make it run through the bend as a relief)`)
          break
        }
      }
    }
  }
  const flatVolume = area * T
  return {
    ok: true,
    body,
    ...(instance !== undefined ? { instance } : {}),
    sheet_metal: plan.name,
    thickness: T,
    k_factor: plan.K,
    size: [r3(x1 - x0), r3(y1 - y0)],
    box: [[r3(x0), r3(y0)], [r3(x1), r3(y1)]],
    area: r3(area),
    loops: fp.rings,
    loop_count: { outlines: outers.length, holes: holes.length },
    bends: fp.bendLines,
    bend_table: plan.chains.flatMap((c) =>
      c.bends.map((b, i) => ({
        flange: c.label,
        ...(c.bends.length > 1 ? { bend: i + 1 } : {}),
        angle: r3(b.angle),
        direction: b.direction,
        ...(b.hem ? { hem: b.hem } : {}),
        ...(b.tip_gap !== undefined ? { tip_gap: b.tip_gap } : {}),
        inside_radius: b.R,
        bend_allowance: r3(b.BA),
        bend_deduction: r3(b.BD),
        outside_setback: r3(b.OSSB),
        zone_from: r3(b.flat_from),
        zone_to: r3(b.flat_to),
        width: r3(c.t1 - c.t0),
      })),
    ),
    strip_lengths: plan.chains.map((c) => ({ flange: c.label, from_edge: r3(c.s0), flat_length: r3(c.strip), outside_lengths: c.segments.map((s) => s.length) })),
    volume_check: { body_volume: r3(fp.volume), flat_area_times_T: r3(flatVolume), note: 'close to equal for K = 0.5; with K < 0.5 the flat is shorter than the mid-plane length by design' },
    ...(warnings.length ? { warnings } : {}),
    notes: [
      'Flat in the base plane (sheet_metal coordinates, before its translate/rotate and any later transform, mirror or pattern). zone_from/zone_to: the bend zone across the edge, measured outward from the base edge\'s outside mould line.',
      'Bend allowance BA = angle(rad) × (R + K·T); confirm K and R with the shop for their tooling (K 0.33 tight air bends .. 0.5 large radii).',
      'Cut-outs are unfolded from the built body: flat parts are cut at their mid-plane, bend zones are unrolled at the neutral radius R + K·T, so a slot across a bend comes out at its flat length.',
    ],
  }
}


/** A flat region's material: the body cut at the region's mid-plane, mapped into the flat and kept inside the region. */
function regionCut(plan: SheetPlan, g: FlatRegion, mesh: ReturnType<Kernel['meshOf']>): P2[][] {
  // Region frame (local): rows u, w, c = u × w, with u, w in the plane. The flat map is linear in (u, w).
  const o = g.origin
  const p0 = g.map(o)
  const pu = g.map(probe(g, 1, 0))
  const pw = g.map(probe(g, 0, 1))
  const U = axes(g)
  // World → local (the feature's placement), then local → region: x' = M Rᵀ (x − t) − M o.
  const Rm = plan.rotation
  const Rt = [Rm[0], Rm[3], Rm[6], Rm[1], Rm[4], Rm[7], Rm[2], Rm[5], Rm[8]]
  const M = [...U.u, ...U.w, ...U.c]
  const Q = Array.from({ length: 9 }, (_, i) => M[Math.floor(i / 3) * 3] * Rt[i % 3] + M[Math.floor(i / 3) * 3 + 1] * Rt[3 + (i % 3)] + M[Math.floor(i / 3) * 3 + 2] * Rt[6 + (i % 3)])
  const qt = mv(Q, plan.translation)
  const mo = mv(M, o)
  const t: V3 = [-qt[0] - mo[0], -qt[1] - mo[1], -qt[2] - mo[2]]
  // The A side is at c·0; the material lies against −normal: mid-plane at c · (−normal · T/2).
  const cn = U.c[0] * g.normal[0] + U.c[1] * g.normal[1] + U.c[2] * g.normal[2]
  const at = (-cn * plan.T) / 2
  const moved = mesh.clone().pose(Q, t)
  let cut: [number, number][][]
  try {
    cut = moved.section('Z', at).outlines
  } finally {
    moved.delete()
  }
  if (!cut.length) return []
  const du: P2 = [pu[0] - p0[0], pu[1] - p0[1]]
  const dw: P2 = [pw[0] - p0[0], pw[1] - p0[1]]
  const flat = orient(cleanRings(cut).map((r) => r.map(([u, w]) => [p0[0] + du[0] * u + dw[0] * w, p0[1] + du[1] * u + dw[1] * w] as P2)))
  return fromAll(intersect(flat.map(toPts), orient(g.rings).map(toPts)))
}

/** The region's in-plane axes (w along the edge, u across it) and c = u × w, normal to the region. */
function axes(g: FlatRegion): { u: V3; w: V3; c: V3 } {
  const n = g.normal
  const w = g.along
  const u: V3 = [w[1] * n[2] - w[2] * n[1], w[2] * n[0] - w[0] * n[2], w[0] * n[1] - w[1] * n[0]]
  const c: V3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
  return { u, w, c }
}

function probe(g: FlatRegion, du: number, dw: number): V3 {
  const a = axes(g)
  return [g.origin[0] + a.u[0] * du + a.w[0] * dw, g.origin[1] + a.u[1] * du + a.w[1] * dw, g.origin[2] + a.u[2] * du + a.w[2] * dw]
}

/** A ring too thin to be a cut (tessellation left-overs along a bend zone's ends). */
function sliver(r: P2[]): boolean {
  let per = 0
  for (let i = 0; i < r.length; i++) per += Math.hypot(r[i][0] - r[(i + 1) % r.length][0], r[i][1] - r[(i + 1) % r.length][1])
  return Math.abs(ringArea(r)) / Math.max(per, 1e-9) < 0.02
}

/**
 * The material of one bend zone in the flat: the body is moved into the
 * chain's cross-section frame (x across the edge, y up, z along it), cut to
 * the bend's sector, unrolled (angle → arc length at the neutral radius
 * R + K·T, radius kept) and sliced at the middle of the sheet.
 */
function unrollBend(plan: SheetPlan, c: PlannedChain, b: PlannedBend, mesh: MeshBody): P2[][] {
  const L = manifoldLib()
  const o = c.o
  const w: V3 = [o[1], -o[0], 0]
  const ts = c.e[0] * w[0] + c.e[1] * w[1]
  const M = [o[0], o[1], 0, 0, 0, 1, w[0], w[1], w[2]]
  const Rm = plan.rotation
  const Rt = [Rm[0], Rm[3], Rm[6], Rm[1], Rm[4], Rm[7], Rm[2], Rm[5], Rm[8]]
  const Q = Array.from({ length: 9 }, (_, i) => M[Math.floor(i / 3) * 3] * Rt[i % 3] + M[Math.floor(i / 3) * 3 + 1] * Rt[3 + (i % 3)] + M[Math.floor(i / 3) * 3 + 2] * Rt[6 + (i % 3)])
  const qt = mv(Q, plan.translation)
  const ma = mv(M, [c.a[0], c.a[1], 0])
  const moved = mesh.clone().pose(Q, [-qt[0] - ma[0], -qt[1] - ma[1], -qt[2] - ma[2]])
  const th = (b.angle * Math.PI) / 180
  const T = plan.T
  const rOut = b.R + T + 0.5
  const eps = Math.min(0.02, 0.05 / rOut)
  const a0 = Math.atan2(b.v0[1], b.v0[0])
  const steps = Math.max(8, Math.ceil(th / 0.05))
  const sector: [number, number][] = [[b.C[0], b.C[1]]]
  for (let i = 0; i <= steps; i++) {
    const a = a0 + b.sg * (-eps + ((th + 2 * eps) * i) / steps)
    sector.push([b.C[0] + rOut * Math.cos(a), b.C[1] + rOut * Math.sin(a)])
  }
  if (b.sg < 0) sector.reverse()
  const z0 = Math.min(ts * c.t0, ts * c.t1) - 1
  const z1 = Math.max(ts * c.t0, ts * c.t1) + 1
  const cs = L.CrossSection.ofPolygons([sector])
  const prism = L.Manifold.extrude(cs, z1 - z0).translate([0, 0, z0])
  cs.delete()
  const zone = moved.m.intersect(prism)
  prism.delete()
  moved.delete()
  const mid = a0 + (b.sg * th) / 2
  const [cm, sm] = [Math.cos(mid), Math.sin(mid)]
  const neutral = b.R + plan.K * T
  const flip = b.sg > 0 ? -1 : 1
  const flat = zone.warp((v) => {
    const x = v[0] - b.C[0]
    const y = v[1] - b.C[1]
    const phi = b.sg * Math.atan2(cm * y - sm * x, cm * x + sm * y) + th / 2
    v[0] = neutral * phi
    v[1] = Math.hypot(x, y)
    // (angle, radius) turns the solid inside out when the angle runs counter-clockwise: mirror z to keep it closed outward.
    v[2] *= flip
  })
  zone.delete()
  let polys: [number, number][][]
  try {
    // Slice across y = R + T/2 (the middle of the sheet): turn y onto z first.
    const turned = flat.transform([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1])
    const cut = turned.slice(b.R + T / 2)
    polys = cut.toPolygons().map((r) => r.map((p) => [p[0], -p[1]] as [number, number]))
    cut.delete()
    turned.delete()
  } finally {
    flat.delete()
  }
  const out = polys.map((r) => r.map(([u, t]) => [c.a[0] + o[0] * (b.flat_from + u) + c.e[0] * ts * flip * t, c.a[1] + o[1] * (b.flat_from + u) + c.e[1] * ts * flip * t] as P2))
  return orient(cleanRings(out))
}
