/*! The Gerber and Excellon readers are adapted from VisualGerber, https://github.com/WeSpeakEnglish/VisualGerber
 *  Copyright (c) 2026 Aleksei Tertychnyi, MIT License (see THIRD_PARTY_LICENSES.md). */
// Reads fabrication files back: Gerber RS-274X / X2 and Excellon drill, from
// Ket or any other tool. Every object becomes polygons in mm, so a layer can
// be compared, drawn and checked with the same booleans as the design.

import type { P } from '../doc'
import { type Ring, area, circle, difference, stroke, union, unionRegions } from './poly'

/** What an object says it is (X2 object attributes). */
export interface ObjectAttrs {
  net?: string
  /** Component pin as REF.PIN. */
  pin?: string
  ref?: string
}

export interface GerberObject extends ObjectAttrs {
  /** Outers counter-clockwise, holes clockwise. */
  rings: Ring[]
  /** false: clears what was drawn before it. */
  dark: boolean
}

export interface GerberFile {
  /** X2 FileFunction, e.g. "Copper,L1,Top". */
  func?: string
  objects: GerberObject[]
  warnings: string[]
}

export interface DrillHit {
  from: P
  /** Same as from for a round hole. */
  to: P
  d: number
  plated: boolean
  /** Layer numbers (1 = top) of a blind or buried hole. */
  span?: [number, number]
}

export interface ExcellonFile {
  hits: DrillHit[]
  warnings: string[]
}

const TAU = Math.PI * 2

/** A round aperture as a polygon: more corners for larger ones, so its edge stays within a few µm. */
export function disk(c: P, d: number): Ring {
  return circle(c, d / 2, Math.min(96, Math.max(24, Math.ceil(24 * Math.sqrt(d)))))
}

const ccw = (r: Ring): Ring => (area(r) < 0 ? r.slice().reverse() : r)
const cw = (r: Ring): Ring => (area(r) > 0 ? r.slice().reverse() : r)

function turn(p: P, deg: number): P {
  if (!deg) return p
  const a = (deg * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c }
}

function hull(pts: P[]): Ring {
  const s = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y)
  const half = (list: P[]) => {
    const h: P[] = []
    for (const p of list) {
      while (h.length > 1) {
        const a = h[h.length - 2]
        const b = h[h.length - 1]
        if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break
        h.pop()
      }
      h.push(p)
    }
    h.pop()
    return h
  }
  return [...half(s), ...half(s.reverse())]
}

// ── Aperture macros ───────────────────────────────────────────────────

/** Arithmetic of aperture macros: numbers, $n, + - x / and brackets. */
export function macroExpr(text: string, vars: Record<number, number>): number {
  const s = text.replace(/\s+/g, '')
  let i = 0
  const fail = () => new Error(`cannot read the aperture macro expression "${text}"`)
  const atom = (): number => {
    if (s[i] === '-') return i++, -atom()
    if (s[i] === '+') return i++, atom()
    if (s[i] === '(') {
      i++
      const v = sum()
      if (s[i++] !== ')') throw fail()
      return v
    }
    const m = /^(?:\$(\d+)|(\d+\.?\d*|\.\d+))/.exec(s.slice(i))
    if (!m) throw fail()
    i += m[0].length
    return m[1] ? (vars[Number(m[1])] ?? 0) : Number(m[2])
  }
  const product = (): number => {
    let v = atom()
    while (s[i] === 'x' || s[i] === 'X' || s[i] === '/') v = s[i++] === '/' ? v / atom() : v * atom()
    return v
  }
  const sum = (): number => {
    let v = product()
    while (s[i] === '+' || s[i] === '-') v = s[i++] === '-' ? v - product() : v + product()
    return v
  }
  const v = sum()
  if (i < s.length || !Number.isFinite(v)) throw fail()
  return v
}

/** A macro with its parameters filled in, as polygons in file units. */
function macroShape(stmts: string[], params: number[]): Ring[] {
  const vars: Record<number, number> = {}
  params.forEach((p, i) => (vars[i + 1] = p))
  let shape: Ring[] = []
  const add = (exposure: number, ring: Ring, rot: number) => {
    const r = [ccw(ring.map((p) => turn(p, rot)))]
    shape = exposure ? unionRegions([...shape, ...r]) : difference(shape, r)
  }
  const box = (cx: number, cy: number, w: number, h: number): Ring => [
    { x: cx - w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy + h / 2 }, { x: cx - w / 2, y: cy + h / 2 },
  ]
  for (const st of stmts) {
    if (!st || /^0(\s|$)/.test(st)) continue
    const set = /^\$(\d+)=(.+)$/.exec(st)
    if (set) {
      vars[Number(set[1])] = macroExpr(set[2], vars)
      continue
    }
    const [code, ...rest] = st.split(',')
    const a = rest.map((x) => macroExpr(x, vars))
    switch (Number(code)) {
      case 1:
        add(a[0], disk({ x: a[2], y: a[3] }, a[1]), a[4] ?? 0)
        break
      case 2:
      case 20: {
        const [e, w, x1, y1, x2, y2, rot = 0] = a
        const l = Math.hypot(x2 - x1, y2 - y1) || 1
        const nx = ((y1 - y2) / l) * (w / 2)
        const ny = ((x2 - x1) / l) * (w / 2)
        add(e, [{ x: x1 + nx, y: y1 + ny }, { x: x2 + nx, y: y2 + ny }, { x: x2 - nx, y: y2 - ny }, { x: x1 - nx, y: y1 - ny }], rot)
        break
      }
      case 21:
        add(a[0], box(a[3], a[4], a[1], a[2]), a[5] ?? 0)
        break
      case 22:
        add(a[0], box(a[3] + a[1] / 2, a[4] + a[2] / 2, a[1], a[2]), a[5] ?? 0)
        break
      case 4: {
        const n = a[1]
        add(a[0], Array.from({ length: n }, (_, i) => ({ x: a[2 + i * 2], y: a[3 + i * 2] })), a[4 + n * 2] ?? 0)
        break
      }
      case 5: {
        const [e, n, cx, cy, d, rot = 0] = a
        add(e, Array.from({ length: n }, (_, i) => ({ x: cx + (Math.cos((i / n) * TAU) * d) / 2, y: cy + (Math.sin((i / n) * TAU) * d) / 2 })), rot)
        break
      }
      case 6: {
        const [cx, cy, od, th, gap, n, cwid, clen, rot = 0] = a
        let d = od
        for (let i = 0; i < n && d > 0; i++, d -= 2 * (th + gap)) {
          const ring = [disk({ x: cx, y: cy }, d).map((p) => turn(p, rot))]
          const inner = d - 2 * th
          shape = unionRegions([...shape, ...(inner > 0 ? difference(ring, [disk({ x: cx, y: cy }, inner).map((p) => turn(p, rot))]) : ring)])
        }
        add(1, box(cx, cy, clen, cwid), rot)
        add(1, box(cx, cy, cwid, clen), rot)
        break
      }
      case 7: {
        const [cx, cy, od, id, gap, rot = 0] = a
        const cut = [disk({ x: cx, y: cy }, id), ...union([box(cx, cy, od * 2, gap), box(cx, cy, gap, od * 2)])]
        const t = difference([disk({ x: cx, y: cy }, od)], cut)
        shape = unionRegions([...shape, ...t.map((r) => r.map((p) => turn(p, rot)))])
        break
      }
      default:
        throw new Error(`aperture macro primitive ${code} is not known`)
    }
  }
  return shape
}

// ── Gerber ────────────────────────────────────────────────────────────

/** An aperture: a round pen, a shape to flash (and sweep), or a block of objects. */
type Aperture = { d?: number; shape: Ring[]; block?: GerberObject[] }

interface Transform { mirrorX: boolean; mirrorY: boolean; rot: number; scale: number }

/** Undoes the \uXXXX escapes of X2 attribute values. */
const unescapeX2 = (s: string) => s.replace(/\\u([0-9A-Fa-f]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))

export function readGerber(text: string): GerberFile {
  const warnings = new Set<string>()
  const apertures = new Map<number, Aperture>()
  const macros = new Map<string, string[]>()
  const file: GerberFile = { objects: [], warnings: [] }
  let objects = file.objects
  let unit = 1
  let zeros = 'L'
  let fx: [number, number] = [4, 6]
  let fy: [number, number] = [4, 6]
  let at: P = { x: 0, y: 0 }
  let current: number | undefined
  let mode = 1
  let singleQuadrant = false
  let dark = true
  let lastD = 1
  let attrs: ObjectAttrs = {}
  let tf: Transform = { mirrorX: false, mirrorY: false, rot: 0, scale: 1 }
  let region: { done: Ring[]; ring?: Ring } | undefined
  let repeat: { nx: number; ny: number; dx: number; dy: number; start: number } | undefined
  const blocks: { code: number; objects: GerberObject[]; dark: boolean; repeat: typeof repeat }[] = []
  /** Connected draws of one round pen, written as one object. */
  let path: { ap: Aperture; points: P[]; dark: boolean; attrs: ObjectAttrs; width: number } | undefined

  const flush = () => {
    if (path) objects.push({ rings: stroke(path.points, path.width), dark: path.dark, ...path.attrs })
    path = undefined
  }
  const put = (rings: Ring[]) => {
    flush()
    if (rings.length) objects.push({ rings, dark, ...attrs })
  }
  const place = (rings: Ring[], c: P): Ring[] => {
    const flip = tf.mirrorX !== tf.mirrorY
    return rings.map((r) => {
      const out = r.map((p) => {
        const q = turn({ x: p.x * (tf.mirrorX ? -1 : 1) * tf.scale, y: p.y * (tf.mirrorY ? -1 : 1) * tf.scale }, tf.rot)
        return { x: q.x + c.x, y: q.y + c.y }
      })
      return flip ? out.reverse() : out
    })
  }
  const endRepeat = () => {
    flush()
    const r = repeat
    repeat = undefined
    if (!r) return
    const block = objects.slice(r.start)
    for (let i = 0; i < r.nx; i++) {
      for (let j = 0; j < r.ny; j++) {
        if (i || j) for (const o of block) objects.push({ ...o, rings: o.rings.map((g) => g.map((p) => ({ x: p.x + i * r.dx, y: p.y + j * r.dy }))) })
      }
    }
  }
  const coord = (s: string, f: [number, number]): number => {
    if (s.includes('.')) return Number(s) * unit
    const neg = s.startsWith('-')
    let digits = s.replace(/^[+-]/, '')
    if (zeros === 'T') digits = digits.padEnd(f[0] + f[1], '0')
    return ((neg ? -1 : 1) * Number(digits) * unit) / 10 ** f[1]
  }

  const define = (s: string) => {
    const m = /^ADD(\d+)([^,]+)(?:,(.*))?$/.exec(s)
    if (!m) return
    const p = m[3] ? m[3].split('X').map(Number) : []
    const o = { x: 0, y: 0 }
    const hole = (outer: Ring, d?: number): Ring[] => (d ? [ccw(outer), cw(disk(o, d * unit))] : [ccw(outer)])
    let ap: Aperture
    if (m[2] === 'C') {
      const d = p[0] * unit
      ap = { d, shape: d > 0 ? hole(disk(o, d), p[1]) : [] }
    } else if (m[2] === 'R') {
      const [w, h] = [(p[0] * unit) / 2, (p[1] * unit) / 2]
      ap = { shape: hole([{ x: -w, y: -h }, { x: w, y: -h }, { x: w, y: h }, { x: -w, y: h }], p[2]) }
    } else if (m[2] === 'O') {
      const [w, h] = [p[0] * unit, p[1] * unit]
      const d = Math.min(w, h)
      const [ex, ey] = [(w - d) / 2, (h - d) / 2]
      ap = { shape: hole(hull([...disk({ x: -ex, y: -ey }, d), ...disk({ x: ex, y: ey }, d)]), p[2]) }
    } else if (m[2] === 'P') {
      const n = p[1]
      ap = { shape: hole(Array.from({ length: n }, (_, i) => turn({ x: (Math.cos((i / n) * TAU) * p[0] * unit) / 2, y: (Math.sin((i / n) * TAU) * p[0] * unit) / 2 }, p[2] ?? 0)), p[3]) }
    } else {
      const body = macros.get(m[2])
      if (!body) {
        warnings.add(`aperture D${m[1]} uses the unknown shape "${m[2]}"; what it draws is missing here`)
        return
      }
      ap = { shape: macroShape(body, p).map((r) => r.map((q) => ({ x: q.x * unit, y: q.y * unit }))) }
    }
    apertures.set(Number(m[1]), ap)
  }

  const extended = (block: string) => {
    const stmts = block.split('*').map((s) => s.replace(/[\r\n]/g, '').trim()).filter(Boolean)
    if (stmts[0]?.startsWith('AM')) {
      macros.set(stmts[0].slice(2), stmts.slice(1))
      return
    }
    for (const s of stmts) {
      const rest = s.slice(2)
      const num = (k: string) => Number(new RegExp(`${k}([-\\d.]+)`).exec(rest)?.[1] ?? 0)
      switch (s.slice(0, 2)) {
        case 'FS': {
          const m = /^FS([LT])?([AI])?.*?X(\d)(\d)Y(\d)(\d)/.exec(s)
          if (!m) break
          if (m[2] === 'I') warnings.add('incremental coordinates are not supported; the layer is drawn wrong')
          zeros = m[1] ?? 'L'
          fx = [Number(m[3]), Number(m[4])]
          fy = [Number(m[5]), Number(m[6])]
          break
        }
        case 'MO':
          unit = rest.startsWith('IN') ? 25.4 : 1
          break
        case 'AD':
          define(s)
          break
        case 'LP':
          dark = rest[0] !== 'C'
          break
        case 'LM':
          tf = { ...tf, mirrorX: rest.includes('X'), mirrorY: rest.includes('Y') }
          break
        case 'LR':
          tf = { ...tf, rot: Number(rest) || 0 }
          break
        case 'LS':
          tf = { ...tf, scale: Number(rest) || 1 }
          break
        case 'SR':
          endRepeat()
          if (rest) repeat = { nx: num('X') || 1, ny: num('Y') || 1, dx: num('I') * unit, dy: num('J') * unit, start: objects.length }
          break
        case 'AB':
          flush()
          if (rest.startsWith('D')) {
            blocks.push({ code: Number(rest.slice(1)), objects, dark, repeat })
            objects = []
            dark = true
            repeat = undefined
          } else {
            endRepeat()
            const b = blocks.pop()
            if (!b) break
            apertures.set(b.code, { shape: [], block: objects })
            ;({ objects, dark, repeat } = b)
          }
          break
        case 'TF': {
          const m = /^TF\.FileFunction,(.*)$/.exec(s)
          if (m) file.func = m[1]
          break
        }
        case 'TO': {
          const [key, ...values] = rest.split(',')
          const v = values.map(unescapeX2)
          if (key === '.N') attrs = { ...attrs, net: v[0] || undefined }
          else if (key === '.P') attrs = { ...attrs, pin: `${v[0]}.${v[1]}` }
          else if (key === '.C') attrs = { ...attrs, ref: v[0] }
          break
        }
        case 'TD':
          if (!rest) attrs = {}
          else if (rest === '.N') attrs = { ...attrs, net: undefined }
          else if (rest === '.P') attrs = { ...attrs, pin: undefined }
          else if (rest === '.C') attrs = { ...attrs, ref: undefined }
      }
    }
  }

  /** Points of an arc after its start, ending on its end. */
  const arc = (from: P, to: P, i: number, j: number, left: boolean): P[] => {
    const sweep = (c: P) => {
      const a0 = Math.atan2(from.y - c.y, from.x - c.x)
      let a1 = Math.atan2(to.y - c.y, to.x - c.x)
      if (left) while (a1 <= a0 + 1e-9) a1 += TAU
      else while (a1 >= a0 - 1e-9) a1 -= TAU
      return [a0, a1]
    }
    let c = { x: from.x + i, y: from.y + j }
    if (singleQuadrant) {
      if (Math.hypot(to.x - from.x, to.y - from.y) < 1e-9) return [to]
      let best = Infinity
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          const q = { x: from.x + sx * Math.abs(i), y: from.y + sy * Math.abs(j) }
          const [a0, a1] = sweep(q)
          const err = Math.abs(Math.hypot(i, j) - Math.hypot(to.x - q.x, to.y - q.y))
          if (Math.abs(a1 - a0) <= Math.PI / 2 + 1e-3 && err < best) [best, c] = [err, q]
        }
      }
    }
    const r = Math.hypot(from.x - c.x, from.y - c.y)
    if (r < 1e-9) return [to]
    const [a0, a1] = sweep(c)
    // Chords stay within 2 µm of the arc.
    const step = 2 * Math.acos(Math.max(0.5, 1 - 0.002 / r))
    const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / step))
    const out = Array.from({ length: n - 1 }, (_, k) => {
      const a = a0 + ((a1 - a0) * (k + 1)) / n
      return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) }
    })
    return [...out, to]
  }

  const draw = (to: P, i: number, j: number) => {
    const points = mode === 1 ? [to] : arc(at, to, i, j, mode === 3)
    if (region) {
      region.ring ??= [at]
      region.ring.push(...points)
      return
    }
    const ap = current === undefined ? undefined : apertures.get(current)
    if (!ap) return
    if (ap.d !== undefined) {
      if (ap.d <= 0) return
      const last = path?.points[path.points.length - 1]
      if (path && last && path.ap === ap && path.dark === dark && path.attrs === attrs && path.width === ap.d * tf.scale && last.x === at.x && last.y === at.y) path.points.push(...points)
      else {
        flush()
        path = { ap, points: [at, ...points], dark, attrs, width: ap.d * tf.scale }
      }
      return
    }
    // A square or odd pen sweeps its outline along the line.
    let from = at
    const parts: Ring[] = []
    for (const p of points) {
      parts.push(hull([...place(ap.shape, from), ...place(ap.shape, p)].flat()))
      from = p
    }
    put(union(parts.filter((r) => r.length > 2)))
  }

  const flash = (p: P) => {
    const ap = current === undefined ? undefined : apertures.get(current)
    if (!ap) return
    if (!ap.block) return put(place(ap.shape, p))
    flush()
    // A block flashed clear inverts its own polarities.
    for (const o of ap.block) objects.push({ ...o, dark: o.dark === dark, rings: place(o.rings, p) })
  }

  const word = (w: string) => {
    if (/^G0?4/.test(w) || /^M/.test(w)) return
    let x: number | undefined
    let y: number | undefined
    let i = 0
    let j = 0
    let d: number | undefined
    for (const [, letter, v] of w.matchAll(/([A-Z])([+-]?[\d.]*)/g)) {
      if (letter === 'X') x = coord(v, fx)
      else if (letter === 'Y') y = coord(v, fy)
      else if (letter === 'I') i = coord(v, fx)
      else if (letter === 'J') j = coord(v, fy)
      else if (letter === 'D') d = Number(v)
      else if (letter === 'G') {
        const g = Number(v)
        if (g >= 1 && g <= 3) mode = g
        else if (g === 36) {
          flush()
          region = { done: [] }
        } else if (g === 37 && region) {
          if (region.ring) region.done.push(region.ring)
          const done = region.done.filter((r) => r.length > 2).map(ccw)
          region = undefined
          put(done)
        } else if (g === 74) singleQuadrant = true
        else if (g === 75) singleQuadrant = false
        else if (g === 70) unit = 25.4
        else if (g === 71) unit = 1
      }
    }
    if (d !== undefined && d >= 10) {
      current = d
      return
    }
    if (d === undefined) {
      if (x === undefined && y === undefined) return
      d = lastD
    }
    // Older tools leave D03 on when a region starts: it is a move there.
    if (d === 3 && region) d = 2
    lastD = d
    const to = { x: x ?? at.x, y: y ?? at.y }
    if (d === 1) draw(to, i, j)
    else if (d === 3) flash(to)
    else if (region?.ring) {
      region.done.push(region.ring)
      region.ring = undefined
    }
    at = to
  }

  for (let i = 0; i < text.length; ) {
    const c = text[i]
    if (c === '%') {
      const end = text.indexOf('%', i + 1)
      if (end < 0) break
      extended(text.slice(i + 1, end))
      i = end + 1
    } else if (c <= ' ') i++
    else {
      const end = text.indexOf('*', i)
      if (end < 0) break
      word(text.slice(i, end).replace(/\s+/g, ''))
      i = end + 1
    }
  }
  endRepeat()
  if (!/M0?[02]\*\s*$/.test(text)) warnings.add('the file has no end mark (M02); it may be cut off')
  file.warnings = [...warnings]
  return file
}

interface Box { x0: number; y0: number; x1: number; y1: number }

export function boxOf(rings: Ring[]): Box {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }
  for (const r of rings) {
    for (const p of r) {
      b.x0 = Math.min(b.x0, p.x)
      b.y0 = Math.min(b.y0, p.y)
      b.x1 = Math.max(b.x1, p.x)
      b.y1 = Math.max(b.y1, p.y)
    }
  }
  return b
}

export const boxesTouch = (a: Box, b: Box) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1

/** The finished picture of a layer: objects in order, clear ones cutting what lies under them. */
export function gerberImage(objects: GerberObject[]): Ring[] {
  // Dark objects are only collected and clear ones cut the few they touch, so
  // a pour of many regions does not rebuild the whole layer at every step.
  let layers: { rings: Ring[]; box: Box }[] = []
  for (const o of objects) {
    const box = boxOf(o.rings)
    if (o.dark) layers.push({ rings: o.rings, box })
    else {
      layers = layers.flatMap((l) => {
        if (!boxesTouch(l.box, box)) return [l]
        const rings = difference(l.rings, o.rings)
        return rings.length ? [{ rings, box: boxOf(rings) }] : []
      })
    }
  }
  return layers.length ? unionRegions(layers.flatMap((l) => l.rings)) : []
}

// ── Excellon ──────────────────────────────────────────────────────────

export function readExcellon(text: string, name = ''): ExcellonFile {
  const warnings = new Set<string>()
  const hits: DrillHit[] = []
  const tools = new Map<number, { d: number; plated: boolean }>()
  let plated = !/npth|non.?plated|unplated/i.test(name)
  let span: [number, number] | undefined
  let unit = 25.4
  let zeros = 'LZ'
  let digits: [number, number] = [2, 4]
  let formatGiven = false
  let header = false
  let tool: number | undefined
  let at: P = { x: 0, y: 0 }
  let routing = false
  let down = false

  // Coordinates without a decimal point and no word on which zeros are left out: guess from the numbers.
  if (!/^\s*(INCH|METRIC|M71|M72)[^\n]*(LZ|TZ)/im.test(text) && !/FILE_FORMAT/i.test(text)) {
    const ints = [...text.matchAll(/[XY][+-]?(\d+)(?=[XY\s]|$)/gm)].map((m) => m[1])
    if (ints.some((t) => t.length > 1 && t.endsWith('0'))) zeros = 'TZ'
    if (ints.length) warnings.add('the drill file does not give its number format; check that the holes sit on their pads')
  }
  const coord = (s: string): number => {
    if (s.includes('.')) return Number(s) * unit
    let v = s.replace(/^[+-]/, '')
    if (zeros === 'LZ') v = v.padEnd(digits[0] + digits[1], '0')
    return ((s.startsWith('-') ? -1 : 1) * Number(v) * unit) / 10 ** digits[1]
  }
  const point = (s: string): P => {
    const x = /X([+-]?[\d.]+)/.exec(s)
    const y = /Y([+-]?[\d.]+)/.exec(s)
    return { x: x ? coord(x[1]) : at.x, y: y ? coord(y[1]) : at.y }
  }
  const hit = (from: P, to: P) => {
    const t = tool === undefined ? undefined : tools.get(tool)
    if (!t) return void warnings.add('some holes use a tool whose size the file does not give; they are left out')
    hits.push({ from, to, d: t.d, plated: t.plated, ...(span ? { span } : {}) })
  }

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().toUpperCase()
    if (!line) continue
    if (line.startsWith(';')) {
      const fn = /TF\.FILEFUNCTION,(PLATED|NONPLATED),(\d+),(\d+)(?:,(\w+))?/.exec(line)
      const format = /FILE_FORMAT\s*=\s*(\d+):(\d+)/.exec(line)
      if (fn) {
        plated = fn[1] === 'PLATED'
        if (fn[4] === 'BLIND' || fn[4] === 'BURIED') span = [Number(fn[2]), Number(fn[3])]
      } else if (format) {
        digits = [Number(format[1]), Number(format[2])]
        formatGiven = true
      } else if (/TYPE=NON_PLATED|\bNPTH\b/.test(line)) plated = false
      else if (/TYPE=PLATED|\bPTH\b/.test(line)) plated = true
      continue
    }
    if (/^(METRIC|INCH|M71|M72)/.test(line)) {
      const metric = /^(METRIC|M71)/.test(line)
      unit = metric ? 1 : 25.4
      if (!formatGiven) digits = metric ? [3, 3] : [2, 4]
      const f = /(0+)\.(0+)/.exec(line)
      if (f) {
        digits = [f[1].length, f[2].length]
        formatGiven = true
      }
      if (line.includes('TZ')) zeros = 'TZ'
      else if (line.includes('LZ')) zeros = 'LZ'
      continue
    }
    const def = /^T(\d+)(?:[FSBHZ][\d.]*)*C([\d.]+)/.exec(line)
    if (def) {
      tools.set(Number(def[1]), { d: Number(def[2]) * unit, plated })
      if (!header) tool = Number(def[1])
      continue
    }
    const select = /^T(\d+)$/.exec(line)
    if (select) {
      tool = Number(select[1]) || undefined
      continue
    }
    if (line.startsWith('M48')) header = true
    else if (line.startsWith('%') || line.startsWith('M95')) header = false
    else if (line.startsWith('G05')) routing = false
    else if (/^M1[67]/.test(line)) down = false
    else if (/^M15/.test(line)) down = true
    else if (line.includes('G85')) {
      const [a, b] = line.split('G85')
      const from = point(a)
      at = from
      at = point(b)
      hit(from, at)
    } else if (line.startsWith('G00')) {
      routing = true
      down = false
      at = point(line)
    } else if (/[XY][+-]?[\d.]/.test(line)) {
      const from = at
      at = point(line)
      if (!routing) hit(at, at)
      else if (down) {
        if (/^G0[23]/.test(line)) warnings.add('curved milling in the drill file is drawn as straight lines')
        hit(from, at)
      }
    }
  }
  return { hits, warnings: [...warnings] }
}
