// Brick bodies: an LDraw part as a solid for checks and booleans (convex
// hulls of its pieces plus stud cylinders: closed and light, a little fuller
// than the real part where it is hollow underneath), and its real triangles
// with LDraw colors and edge lines for the viewport.

import { codeColor } from '../brick-colors'
import { type Placed, interfaceConnectors, mat } from '../bricks'
import type { Feature } from '../doc'
import { num } from '../expr'
import type { LDrawPart } from '../ldraw'
import { MeshBody, hullOf, meshCylinder, unionBodies } from '../mesh-body'
import type { Kernel } from '../kernel'
import type { Body } from './shapes'
import { isMesh } from './shapes'
import type { MeshData, V3 } from './types'

type V = [number, number, number]

const solids = new Map<string, MeshBody>()

/** The part's solid in its own frame, made once per part: hulls and studs, with room cut where studs, pins and axles go in. */
function partSolid(p: LDrawPart): MeshBody {
  let s = solids.get(p.part)
  if (!s) {
    const pieces: MeshBody[] = []
    for (const h of p.hulls) {
      const b = hullOf(shrink(h, 0.05))
      if (b) pieces.push(b)
    }
    for (const c of p.connectors) {
      if (c.kind !== 'stud') continue
      pieces.push(placeAlong(meshCylinder(2.35, c.length - 0.05), c.at, c.dir))
    }
    if (!pieces.length) throw new Error(`part ${p.part} has no solid pieces`)
    s = pieces.length === 1 ? pieces[0] : unionBodies(pieces)
    // Hulls close the hollow underside and the holes: open them again where other parts go in.
    const room: MeshBody[] = []
    for (const c of p.connectors) {
      const back: V = [-c.dir[0], -c.dir[1], -c.dir[2]]
      if (c.kind === 'antistud') {
        // A stud goes 1.6 mm up into the brick: the pocket from just below the bottom face.
        room.push(placeAlong(meshCylinder(2.5, 1.75, 24), [c.at[0] + c.dir[0] * 0.05, c.at[1] + c.dir[1] * 0.05, c.at[2] + c.dir[2] * 0.05], back))
      } else if (c.kind === 'pin_hole' || c.kind === 'axle_hole') {
        // Through the hole and a little past both faces, with the counterbores where a pin's collar sits.
        const h = c.length / 2
        const end = (s: number): V => [c.at[0] + c.dir[0] * s, c.at[1] + c.dir[1] * s, c.at[2] + c.dir[2] * s]
        room.push(placeAlong(meshCylinder(2.5, c.length + 0.2, 24), end(-h - 0.1), c.dir))
        if (c.kind === 'pin_hole') {
          room.push(placeAlong(meshCylinder(3.25, 0.9, 24), end(-h - 0.1), c.dir))
          room.push(placeAlong(meshCylinder(3.25, 0.9, 24), end(h + 0.1), back))
        }
      }
    }
    if (room.length) s = s.boolean('cut', room)
    solids.set(p.part, s)
  }
  return s.clone()
}

/**
 * Points pulled in by d on every side of their box: parts that touch face to
 * face (a brick on a plate) then do not overlap by rounding. Real bricks
 * have about 0.1 mm of play between them.
 */
function shrink(pts: Float32Array, d: number): Float32Array {
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < pts.length; i += 3)
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], pts[i + a])
      hi[a] = Math.max(hi[a], pts[i + a])
    }
  const out = new Float32Array(pts.length)
  for (let a = 0; a < 3; a++) {
    const c = (lo[a] + hi[a]) / 2
    const half = (hi[a] - lo[a]) / 2
    const k = half > 2 * d ? (half - d) / half : 1
    for (let i = a; i < pts.length; i += 3) out[i] = c + (pts[i] - c) * k
  }
  return out
}

/** A +Z body turned so +Z is dir, then moved to at; consumes it. */
function placeAlong(b: MeshBody, at: V, dir: V): MeshBody {
  const [x, y, z] = dir
  // Rotation taking +Z to dir.
  let r: number[]
  if (z > 1 - 1e-9) r = [1, 0, 0, 0, 1, 0, 0, 0, 1]
  else if (z < -1 + 1e-9) r = [1, 0, 0, 0, -1, 0, 0, 0, -1]
  else r = mat.axis([-y, x, 0], (Math.acos(z) * 180) / Math.PI)
  return b.pose(r, at)
}

export function makeBrick(placed: Placed | Error | undefined, name: string): Body {
  if (!placed) throw new Error(`${name} was not placed`)
  if (placed instanceof Error) throw placed
  if (!placed.part) throw new Error(`${name} is not a brick`)
  return partSolid(placed.part).pose(placed.pose.r, placed.pose.t)
}

/** The box of the real part where it is placed (the solid is 0.05 mm smaller on every side). */
export function brickBox(placed: Placed): [V3, V3] {
  const p = placed.part!
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.positions.length; i += 3) {
    const v = mat.apply(placed.pose.r, [p.positions[i], p.positions[i + 1], p.positions[i + 2]])
    for (let a = 0; a < 3; a++) {
      const x = v[a] + placed.pose.t[a]
      if (x < lo[a]) lo[a] = x
      if (x > hi[a]) hi[a] = x
    }
  }
  const r = (v: number) => Math.round(v * 1000) / 1000 || 0
  return [lo.map(r) as V3, hi.map(r) as V3]
}

/** Studs or hole tools for a brick_interface, and the target changed by them. */
export function makeBrickInterface(k: Kernel, f: Extract<Feature, { type: 'brick_interface' }>): Body {
  const p = k.parameters
  const conns = interfaceConnectors(f, p)
  if (!conns.length) throw new Error('at needs at least one position')
  const clearance = num(f.clearance, p, `${f.name}.clearance`, f.kind === 'studs' ? 0 : 0.2)
  const tools: MeshBody[] = []
  for (const c of conns) {
    if (c.kind === 'stud') tools.push(placeAlong(meshCylinder(2.4 + clearance / 2, 1.7, 32), c.at, c.dir))
    else if (c.kind === 'antistud') {
      // A pocket a stud presses into: 4.8 mm plus clearance, 1.8 mm deep, from the face inward (0.01 mm out of it for a clean cut).
      const into: V = [-c.dir[0], -c.dir[1], -c.dir[2]]
      const start: V = [c.at[0] + c.dir[0] * 0.01, c.at[1] + c.dir[1] * 0.01, c.at[2] + c.dir[2] * 0.01]
      tools.push(placeAlong(meshCylinder(2.4 + clearance / 2, 1.81, 32), start, into))
    } else {
      // A hole from the face into the part (and 0.5 mm out of it, so the cut is clean).
      const into: V = [-c.dir[0], -c.dir[1], -c.dir[2]]
      const face: V = [c.at[0] + (c.dir[0] * c.length) / 2, c.at[1] + (c.dir[1] * c.length) / 2, c.at[2] + (c.dir[2] * c.length) / 2]
      const top: V = [face[0] + c.dir[0] * 0.5, face[1] + c.dir[1] * 0.5, face[2] + c.dir[2] * 0.5]
      if (c.kind === 'pin_hole') tools.push(placeAlong(meshCylinder(2.4 + clearance / 2, c.length + 0.5, 32), top, into))
      else {
        // A cross: two bars 1.8 wide across 4.8 (plus clearance).
        const w = 1.8 + clearance
        const l = 4.8 + clearance
        const bar = (a: number, b: number) => meshBox(a, b, c.length + 0.5)
        const cross = unionBodies([bar(l, w), bar(w, l)])
        tools.push(placeAlong(cross, top, into))
      }
    }
  }
  const tool = tools.length === 1 ? tools[0] : unionBodies(tools)
  if (!f.target) return tool
  const target = k.meshOf(f.target)
  return target.boolean(f.kind === 'studs' ? 'union' : 'cut', [tool])
}

function meshBox(x: number, y: number, h: number): MeshBody {
  return MeshBody.box([x, y, h])
}

// ── Display ──────────────────────────────────────────────────────────────

const displays = new Map<string, Omit<MeshData, 'name' | 'key'>>()

/** The real part triangles for the viewport, in place; triangles with a fixed LDraw color (a black tyre) carry it, the rest take the body color. */
export function brickDisplay(placed: Placed, key: string): Omit<MeshData, 'name' | 'key'> {
  const hit = displays.get(key)
  if (hit) return hit
  const p = placed.part!
  const { r, t } = placed.pose
  const n = p.positions.length / 3
  const vertices = new Float32Array(p.positions.length)
  for (let i = 0; i < n; i++) {
    const v = mat.apply(r, [p.positions[i * 3], p.positions[i * 3 + 1], p.positions[i * 3 + 2]])
    vertices[i * 3] = v[0] + t[0]
    vertices[i * 3 + 1] = v[1] + t[1]
    vertices[i * 3 + 2] = v[2] + t[2]
  }
  // Flat normals per triangle (LDraw parts are faceted with edge lines drawn).
  const normals = new Float32Array(vertices.length)
  for (let tri = 0; tri < n / 3; tri++) {
    const o = tri * 9
    const ux = vertices[o + 3] - vertices[o], uy = vertices[o + 4] - vertices[o + 1], uz = vertices[o + 5] - vertices[o + 2]
    const vx = vertices[o + 6] - vertices[o], vy = vertices[o + 7] - vertices[o + 1], vz = vertices[o + 8] - vertices[o + 2]
    let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx
    const l = Math.hypot(x, y, z) || 1
    x /= l
    y /= l
    z /= l
    for (let c = 0; c < 3; c++) normals.set([x, y, z], o + c * 3)
  }
  const triangles = new Uint32Array(n)
  for (let i = 0; i < n; i++) triangles[i] = i
  // Fixed colors inside the part (a black tyre on a grey rim) per vertex; the rest takes the brick color (-1).
  let colors: Float32Array | undefined
  const own = (code: number) => code === 16 || code === 24
  if (p.colors.some((c) => !own(c))) {
    colors = new Float32Array(vertices.length).fill(-1)
    for (let tri = 0; tri < p.colors.length; tri++) {
      const code = p.colors[tri]
      if (own(code)) continue
      const hex = codeColor(code)?.hex
      if (!hex) continue
      const v = parseInt(hex.slice(1), 16)
      const rgb = [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]
      for (let c = 0; c < 3; c++) colors.set(rgb, tri * 9 + c * 3)
    }
  }
  const edges = new Float32Array(p.edges.length)
  for (let i = 0; i < p.edges.length; i += 3) {
    const v = mat.apply(r, [p.edges[i], p.edges[i + 1], p.edges[i + 2]])
    edges[i] = v[0] + t[0]
    edges[i + 1] = v[1] + t[1]
    edges[i + 2] = v[2] + t[2]
  }
  const out = { vertices, normals, triangles, edges, edgeGroups: new Uint32Array(0), faceGroups: new Uint32Array([0, n / 3]), ...(colors ? { colors } : {}) }
  if (displays.size > 400) displays.delete(displays.keys().next().value!)
  displays.set(key, out)
  return out
}

export type { V3 }
