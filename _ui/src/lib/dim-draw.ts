// Dimension lines as a drafter draws them, for the viewport overlay and
// rendered images: extension lines off the body, a dimension line with
// arrows between them, and the value in the middle. Radii are a line from
// the center out with "R". Geometry is world mm; the drawing is in screen px.

import { type DimLine, fmtValue } from '../engine/dimensions'

export { type DimLine, fmtValue }

type V3 = [number, number, number]

export interface DimShape {
  key: string
  line: DimLine
  /** Extension and dimension segments [x1, y1, x2, y2]. */
  segs: [number, number, number, number][]
  arrows: { x: number; y: number; angle: number }[]
  label: { x: number; y: number }
}

/**
 * Lays out lines on screen. toScreen gives CSS px (undefined when behind the
 * camera); gap is the offset step in world mm (scaled per body by the caller).
 */
export function layoutDims(lines: DimLine[], toScreen: (p: V3) => { x: number; y: number } | undefined, gapOf: (l: DimLine) => number): DimShape[] {
  const out: DimShape[] = []
  for (const l of lines) {
    if (l.kind === 'radius') {
      const a = toScreen(l.a)
      const b = toScreen(l.b)
      if (!a || !b) continue
      const angle = Math.atan2(b.y - a.y, b.x - a.x)
      out.push({ key: l.key, line: l, segs: [[a.x, a.y, b.x, b.y]], arrows: [{ x: b.x, y: b.y, angle }], label: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } })
      continue
    }
    const g = gapOf(l) * l.level
    const off = (p: V3, k: number): V3 => [p[0] + l.dir[0] * k, p[1] + l.dir[1] * k, p[2] + l.dir[2] * k]
    const a0 = toScreen(off(l.a, g * 0.15))
    const b0 = toScreen(off(l.b, g * 0.15))
    const a1 = toScreen(off(l.a, g))
    const b1 = toScreen(off(l.b, g))
    const a2 = toScreen(off(l.a, g * 1.12))
    const b2 = toScreen(off(l.b, g * 1.12))
    if (!a0 || !b0 || !a1 || !b1 || !a2 || !b2) continue
    // Too short on screen to read: leave it out (zoom in to see it).
    if (Math.hypot(b1.x - a1.x, b1.y - a1.y) < 14) continue
    const angle = Math.atan2(b1.y - a1.y, b1.x - a1.x)
    out.push({
      key: l.key,
      line: l,
      segs: [
        [a0.x, a0.y, a2.x, a2.y],
        [b0.x, b0.y, b2.x, b2.y],
        [a1.x, a1.y, b1.x, b1.y],
      ],
      arrows: [
        { x: a1.x, y: a1.y, angle: angle + Math.PI },
        { x: b1.x, y: b1.y, angle },
      ],
      label: { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 },
    })
  }
  return out
}

/** Leaves out dimensions whose label would cover one already placed (zoom in to see them). */
export function dropOverlaps(shapes: DimShape[], charW = 7, rowH = 17): DimShape[] {
  const placed: { x: number; y: number; w: number }[] = []
  return shapes.filter((sh) => {
    const w = sh.line.text.length * charW + 10
    if (placed.some((p) => Math.abs(p.x - sh.label.x) < (p.w + w) / 2 && Math.abs(p.y - sh.label.y) < rowH)) return false
    placed.push({ x: sh.label.x, y: sh.label.y, w })
    return true
  })
}

/** An arrow head at (x, y) pointing along angle, as an SVG path or canvas points. */
export function arrowPoints(x: number, y: number, angle: number, size = 7): [number, number][] {
  const s = 0.38
  return [
    [x, y],
    [x - size * Math.cos(angle - s), y - size * Math.sin(angle - s)],
    [x - size * Math.cos(angle + s), y - size * Math.sin(angle + s)],
  ]
}

const DIM = '#1d4ed8'
/** A dimension a failing check is about. */
const FAILING = '#c4372f'

/** Draws laid-out dimensions onto a 2D canvas (rendered images); those of failing checks in red. */
export function drawDims(ctx: CanvasRenderingContext2D, shapes: DimShape[], scale = 1) {
  const font = Math.max(11, Math.round(12 * scale))
  ctx.save()
  ctx.lineWidth = Math.max(1, scale)
  for (const s of shapes) {
    const color = s.line.failing?.length ? FAILING : DIM
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.beginPath()
    for (const [x1, y1, x2, y2] of s.segs) {
      ctx.moveTo(x1, y1)
      ctx.lineTo(x2, y2)
    }
    ctx.stroke()
    for (const a of s.arrows) {
      const p = arrowPoints(a.x, a.y, a.angle, 7 * scale)
      ctx.beginPath()
      ctx.moveTo(...p[0])
      ctx.lineTo(...p[1])
      ctx.lineTo(...p[2])
      ctx.closePath()
      ctx.fill()
    }
  }
  ctx.font = `600 ${font}px ui-monospace, monospace`
  for (const s of shapes) {
    const color = s.line.failing?.length ? FAILING : DIM
    const w = ctx.measureText(s.line.text).width + 8
    const h = font + 4
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)'
    ctx.fillRect(s.label.x - w / 2, s.label.y - h / 2, w, h)
    ctx.strokeStyle = color
    ctx.strokeRect(s.label.x - w / 2, s.label.y - h / 2, w, h)
    ctx.fillStyle = color
    ctx.fillText(s.line.text, s.label.x - w / 2 + 4, s.label.y + font / 2 - 2)
  }
  ctx.restore()
}

/** Overall sizes on the box edges that face the camera (X and Y along the bottom, Z up the side silhouette). */
export function faceCamera(l: DimLine, cam: V3): DimLine {
  if (!l.box || !l.axis) return l
  const [lo, hi] = l.box
  const sx = cam[0] >= (lo[0] + hi[0]) / 2 ? 1 : -1
  const sy = cam[1] >= (lo[1] + hi[1]) / 2 ? 1 : -1
  const nearX = sx > 0 ? hi[0] : lo[0]
  const nearY = sy > 0 ? hi[1] : lo[1]
  const farY = sy > 0 ? lo[1] : hi[1]
  if (l.axis === 'X') return { ...l, a: [lo[0], nearY, lo[2]], b: [hi[0], nearY, lo[2]], dir: [0, sy, 0] }
  if (l.axis === 'Y') return { ...l, a: [nearX, lo[1], lo[2]], b: [nearX, hi[1], lo[2]], dir: [sx, 0, 0] }
  return { ...l, a: [nearX, farY, lo[2]], b: [nearX, farY, hi[2]], dir: [sx, 0, 0] }
}

/**
 * Dragging a dimension: the pointer's move (px) along the dimension line on
 * screen, turned into mm with the line's scale (its world length over its
 * screen length). Moving toward the arrow end makes it longer.
 */
export function dragDelta(s: DimShape, dx: number, dy: number, worldLength: number): number {
  const [x1, y1, x2, y2] = s.line.kind === 'radius' ? s.segs[0] : s.segs[s.segs.length - 1]
  const sx = x2 - x1
  const sy = y2 - y1
  const screen = Math.hypot(sx, sy)
  if (screen < 1e-6) return 0
  const along = (dx * sx + dy * sy) / screen
  return (along * worldLength) / screen
}

/** A dragged value rounded to step (default: 0.5 mm, fine: 0.1 mm), never below min. */
export function snapValue(v: number, step = 0.5, min = step): number {
  const r = Math.round(v / step) * step
  return Math.max(min, Math.round(r * 1e6) / 1e6)
}

/** The line drawn at a new value while it is dragged: the same start, the end moved to the new length. */
export function scaleLine(l: DimLine, value: number, old: number): DimLine {
  if (!(old > 0)) return l
  const k = value / old
  const b: V3 = [l.a[0] + (l.b[0] - l.a[0]) * k, l.a[1] + (l.b[1] - l.a[1]) * k, l.a[2] + (l.b[2] - l.a[2]) * k]
  const { box: _box, axis: _axis, ...rest } = l
  return { ...rest, b, text: l.kind === 'radius' ? `R${fmtValue(value)}` : fmtValue(value) }
}
