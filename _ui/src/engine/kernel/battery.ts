// Solids of batteries and battery holders in their natural frames
// (batteries.ts): cylindrical cells with the positive button, coin cells,
// 9 V blocks, pouch cells and RC packs as rounded boxes with a lead stub,
// and open holders with a floor, end walls and a cradle per cell.

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import { CELLS, HOLDERS, PACKS, batteryKey, holderKey, packRound } from '../batteries'
import type { StdSpec } from '../stdparts'

const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => R.makeBox([x0, y0, z0], [x1, y1, z1]) as Shape3D
const cylZ = (r: number, z0: number, h: number, x = 0, y = 0) => R.makeCylinder(r, h, [x, y, z0], [0, 0, 1]) as Shape3D
const cylX = (r: number, x0: number, len: number, y: number, z: number) => R.makeCylinder(r, len, [x0, y, z], [1, 0, 0]) as Shape3D

export function batteryShape(spec: StdSpec): Shape3D {
  return spec.kind === 'battery_holder' ? holderShape(spec.size) : cellShape(spec.size)
}

function cellShape(size: string): Shape3D {
  const key = batteryKey(size)!
  const pk = PACKS[key]
  if (pk) {
    const [L, W, T] = pk.size
    const rr = packRound(pk)
    const body = (R.drawRoundedRectangle(L, W, rr).sketchOnPlane('XY') as R.Sketch).extrude(T) as Shape3D
    // Lead stub: the wires leave the +X end (pouch: a tab strip; RC: a heat-shrunk lead root).
    const stub = pk.kind === 'rc' ? cylX(Math.min(T * 0.25, 3), L / 2 - 0.5, 6.5, 0, T / 2) : box(L / 2 - 0.5, L / 2 + 3, -W / 6, W / 6, T / 2 - 0.4, T / 2 + 0.4)
    return body.fuse(stub)
  }
  const c = CELLS[key]
  if (c.box) {
    const [x, y, h] = c.box
    const b = (R.drawRoundedRectangle(x, y, 2).sketchOnPlane('XY') as R.Sketch).extrude(h - 2.5) as Shape3D
    return b.fuse(cylZ(3, h - 2.6, 2.6, -6.35)).fuse(cylZ(4, h - 2.6, 2.6, 6.35))
  }
  const d = c.d!
  if (c.format === 'CR2032') return cylZ(d / 2, 0, c.h - 0.5).fuse(cylZ(d / 2 - 2.2, c.h - 0.51, 0.51))
  // Cylinder with the positive button (the button share of the length is ≈ 1-1.5 mm).
  const btn = c.format === 'AA' || c.format === 'AAA' ? 1.2 : 1.0
  return cylZ(d / 2, 0, c.h - btn).fuse(cylZ(d * 0.28, c.h - btn - 0.01, btn + 0.01))
}

function holderShape(size: string): Shape3D {
  const h = HOLDERS[holderKey(size)!]
  const cell = CELLS[h.cell]
  const d = cell.d!
  if (h.cell === 'CR2032') {
    // A retainer: base plate, a spring arm arching over the seat toward the open side.
    const base = box(-h.L / 2, h.L / 2, -h.W / 2, h.W / 2, 0, h.floor)
    const walls = box(-h.L / 2, -h.L / 2 + 1.2, -h.W / 2, h.W / 2, 0, h.H).fuse(box(h.L / 2 - 1.2, h.L / 2, -h.W / 2, h.W / 2, 0, h.H))
    const arm = box(-h.L / 2, h.L / 2, -2.5, 2.5, h.H - 0.3, h.H)
    return base.fuse(walls).fuse(arm).cut(cylZ(d / 2 + 0.3, h.floor, cell.h + 0.1))
  }
  // Open tray: floor, end walls with the contacts, low side rails; each cell cradled.
  const wall = 1.5
  let s = box(-h.L / 2, h.L / 2, -h.W / 2, h.W / 2, 0, h.floor)
  s = s.fuse(box(-h.L / 2, -h.L / 2 + wall, -h.W / 2, h.W / 2, 0, h.H)).fuse(box(h.L / 2 - wall, h.L / 2, -h.W / 2, h.W / 2, 0, h.H))
  const rail = Math.min(h.H, h.floor + d * 0.55)
  s = s.fuse(box(-h.L / 2, h.L / 2, -h.W / 2, -h.W / 2 + 1, 0, rail)).fuse(box(-h.L / 2, h.L / 2, h.W / 2 - 1, h.W / 2, 0, rail))
  for (let i = 0; i < h.n; i++) {
    const y = (i - (h.n - 1) / 2) * h.pitch
    s = s.cut(cylX(d / 2 + 0.25, -h.L / 2 + wall, h.L - 2 * wall, y, h.floor + d / 2))
  }
  return s
}
