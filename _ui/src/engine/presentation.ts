// Presentation (display only): callouts that name a body with a leader and
// live numbers, and a tour of shots the viewport plays by itself. The tour's
// timing is a pure function of time, so the live view, the review sheet and
// a recorded video show the same frame for the same t.

import type { Callout, Doc, Expr, Presentation, TourStep, TourView } from './doc'
import { evaluate, num } from './expr'

/** Seconds a camera move between steps takes. */
export const TOUR_MOVE = 1.2
/** Default hold of a step after the camera arrives. */
export const TOUR_HOLD = 3

/** Seconds a caption needs to be read: 1 s for three words, 0.25 s for each word beyond. */
export function readTime(caption: string | undefined): number {
  if (!caption) return 0
  const words = caption.trim().split(/\s+/).filter(Boolean).length
  return 1 + Math.max(0, words - 3) * 0.25
}

export interface TourSlot {
  index: number
  /** When the camera starts moving to this step. */
  start: number
  /** When it arrives (the step's state is fully on). */
  arrive: number
  /** When the next step starts. */
  end: number
}

export function tourSlots(steps: TourStep[]): { slots: TourSlot[]; duration: number } {
  const slots: TourSlot[] = []
  let t = 0
  steps.forEach((s, index) => {
    const move = index === 0 ? 0 : TOUR_MOVE
    const hold = s.hold ?? TOUR_HOLD
    slots.push({ index, start: t, arrive: t + move, end: t + move + hold })
    t += move + hold
  })
  return { slots, duration: t }
}

/** Where the tour is at time t (looped): the step, the one before it and how far the move between them is (0..1, eased). */
export function tourAt(steps: TourStep[], t: number): { index: number; prev: number; k: number; since: number; slot: TourSlot } | undefined {
  const { slots, duration } = tourSlots(steps)
  if (!slots.length || duration <= 0) return undefined
  const u = ((t % duration) + duration) % duration
  const slot = slots.find((s) => u >= s.start && u < s.end) ?? slots[slots.length - 1]
  const move = slot.arrive - slot.start
  const raw = move > 0 ? Math.min(1, (u - slot.start) / move) : 1
  // State to state: ease in and out (cubic-bezier(0.65, 0, 0.35, 1) ≈ smootherstep).
  const k = raw * raw * raw * (raw * (raw * 6 - 15) + 10)
  return { index: slot.index, prev: slot.index === 0 ? slots.length - 1 : slot.index - 1, k, since: u - slot.arrive, slot }
}

/** Replaces each {expr} in text by its value; a bad expression shows as {?expr}. */
export function calloutText(c: Pick<Callout, 'text' | 'decimals'>, params: Map<string, number>): string {
  return c.text.replace(/\{([^{}]+)\}/g, (_, src: string) => {
    try {
      const v = evaluate(src, (n) => params.get(n))
      return Number.isFinite(v) ? v.toFixed(c.decimals ?? 1) : `{?${src}}`
    } catch {
      return `{?${src}}`
    }
  })
}

export interface ResolvedCallout {
  name: string
  body: string
  at?: [number, number, number]
  text: string
  /** The raw text, to evaluate again with live values (the driven parameter while playing). */
  template: string
  decimals?: number
}

export function resolveCallouts(p: Presentation | undefined, params: Map<string, number>): ResolvedCallout[] {
  return (p?.callouts ?? []).map((c) => {
    let at: [number, number, number] | undefined
    if (c.at) {
      try {
        at = [0, 1, 2].map((i) => num(c.at![i], params, `callout ${c.name}.at[${i}]`)) as [number, number, number]
      } catch {
        at = undefined
      }
    }
    return { name: c.name, body: c.body, ...(at ? { at } : {}), text: calloutText(c, params), template: c.text, ...(c.decimals !== undefined ? { decimals: c.decimals } : {}) }
  })
}

/** The driven parameter after t seconds of Play from its base value (loop and bounce in the range, like the player). */
export function playValue(plan: { base: number; speed: number; mode: 'forever' | 'loop' | 'bounce'; range?: [number, number] }, t: number): number {
  const v = plan.base + plan.speed * t
  if (!plan.range || plan.mode === 'forever') return v
  const [lo, hi] = plan.range
  const span = hi - lo
  if (span <= 0) return lo
  if (plan.mode === 'loop') {
    if (v <= hi) return v
    return lo + ((((v - lo) % span) + span) % span)
  }
  // Bounce: up to hi, back down to lo, and so on.
  if (v <= hi && v >= lo) return v
  const u = (((v - lo) % (2 * span)) + 2 * span) % (2 * span)
  return u <= span ? lo + u : hi - (u - span)
}

/**
 * Which side a tour's section keeps, as sectionPlane's flip: the half
 * between the camera and the plane is cut away (like render), and the step's
 * flip keeps the other half instead.
 */
export function sectionFlipFor(dir: [number, number, number], axis: 'X' | 'Y' | 'Z', flip?: boolean): boolean {
  const along = dir[{ X: 0, Y: 1, Z: 2 }[axis]]
  return along <= 1e-6 ? !flip : !!flip
}

export const TOUR_VIEWS: TourView[] = ['iso', 'iso_back', 'top', 'bottom', 'front', 'back', 'left', 'right']

/** Camera directions of the named views (from the target toward the camera, Z up); the same as render's. */
export const VIEW_DIR: Record<TourView, [number, number, number]> = {
  iso: [1, -1, 0.8],
  iso_back: [-1, 1, 0.8],
  top: [0, -0.0001, 1],
  bottom: [0, 0.0001, -1],
  front: [0, -1, 0.0001],
  back: [0, 1, 0.0001],
  left: [-1, 0, 0.0001],
  right: [1, 0, 0.0001],
}

const norm = (v: [number, number, number]): [number, number, number] => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}

/** A view's direction turned deg about Z. */
export function viewDir(view: TourView | undefined, deg = 0): [number, number, number] {
  const [x, y, z] = norm(VIEW_DIR[view ?? 'iso'])
  const a = (deg * Math.PI) / 180
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z]
}

/** What one moment of the tour shows: which step, the camera direction (blended between steps), and the step's state. */
export interface TourFrame {
  step: number
  /** The step whose state (isolate, section, focus) is on: the previous one during the first half of a move. */
  state: TourStep
  dir: [number, number, number]
  explode: number
  /** Seconds since the step's camera arrived (negative while moving). */
  since: number
  caption?: string
}

export function tourFrame(steps: TourStep[], t: number): TourFrame | undefined {
  const at = tourAt(steps, t)
  if (!at) return undefined
  const cur = steps[at.index]
  const prev = steps[at.prev]
  const hold = at.slot.end - at.slot.arrive
  const orbitNow = (cur.orbit ?? 0) * Math.max(0, Math.min(1, at.since / (hold || 1)))
  const b = viewDir(cur.view as TourView, orbitNow)
  let dir = b
  if (at.index > 0 && at.k < 1) {
    const a = viewDir(prev.view as TourView, prev.orbit ?? 0)
    dir = norm([a[0] + (b[0] - a[0]) * at.k, a[1] + (b[1] - a[1]) * at.k, a[2] + (b[2] - a[2]) * at.k])
  }
  const ex = (s: TourStep) => s.explode ?? 0
  return {
    step: at.index,
    state: at.index > 0 && at.k < 0.5 ? prev : cur,
    dir,
    explode: at.index === 0 ? ex(cur) : ex(prev) + (ex(cur) - ex(prev)) * at.k,
    since: at.since,
    caption: at.k >= 0.5 || at.index === 0 ? cur.caption : prev.caption,
  }
}

/** The driven parameter at time t when the step there runs it over a range (drive), else undefined. While the camera moves in, it waits at the start. */
export function tourDrive(steps: TourStep[], t: number, value: (e: Expr) => number): number | undefined {
  const at = tourAt(steps, t)
  const range = at && steps[at.index].drive
  if (!at || !range) return undefined
  const hold = at.slot.end - at.slot.arrive
  const [a, b] = [value(range[0]), value(range[1])]
  return a + (b - a) * Math.max(0, Math.min(1, at.since / (hold || 1)))
}

/** Problems in a presentation against the built bodies: unknown names, steps that need an exploded view, captions too short to read. */
export function presentationProblems(doc: Doc, bodies: string[], params: Map<string, number>): string[] {
  const out: string[] = []
  const p = doc.presentation
  if (!p) return out
  const known = new Set(bodies)
  const callouts = new Set((p.callouts ?? []).map((c) => c.name))
  const traces = new Set((p.traces ?? []).map((t) => t.name))
  for (const t of p.traces ?? []) {
    if (!known.has(t.body)) out.push(`trace ${t.name}: body "${t.body}" is not a visible body now`)
    try {
      for (let i = 0; i < 3; i++) num(t.at[i], params, `trace ${t.name}.at[${i}]`)
      if (t.range) for (let i = 0; i < 2; i++) num(t.range[i], params, `trace ${t.name}.range[${i}]`)
    } catch (e) {
      out.push((e as Error).message)
    }
  }
  for (const c of p.callouts ?? []) {
    if (!known.has(c.body)) out.push(`callout ${c.name}: body "${c.body}" is not a visible body now; bodies are ${bodies.slice(0, 30).join(', ')}`)
    const text = calloutText(c, params)
    if (text.includes('{?')) out.push(`callout ${c.name}: "${c.text}" has an expression that does not evaluate (${text}); use parameter names inside {}`)
  }
  ;(p.tour ?? []).forEach((s, i) => {
    const where = `tour step ${i + 1}`
    for (const n of [...(s.focus ?? []), ...(s.isolate ?? [])]) if (!known.has(n)) out.push(`${where}: "${n}" is not a visible body now`)
    for (const n of s.callouts ?? []) if (!callouts.has(n)) out.push(`${where}: no callout "${n}"; callouts are ${[...callouts].join(', ') || '(none; add them with set_callouts)'}`)
    for (const n of s.traces ?? []) if (!traces.has(n)) out.push(`${where}: no trace "${n}"; traces are ${[...traces].join(', ') || '(none; add them with set_traces)'}`)
    if (s.explode && !doc.explode?.steps.length) out.push(`${where}: explode needs an exploded view; define one with set_explode`)
    if (s.drive) {
      try {
        s.drive.forEach((e, k) => num(e, params, `${where}.drive[${k}]`))
      } catch (e) {
        out.push((e as Error).message)
      }
    }
    const need = readTime(s.caption)
    if (need > (s.hold ?? TOUR_HOLD)) out.push(`${where}: the caption needs about ${need.toFixed(1)} s to read but the step holds ${s.hold ?? TOUR_HOLD} s; raise hold or shorten it`)
    if (s.section) {
      try {
        num(s.section.at, params, `${where}.section.at`)
      } catch (e) {
        out.push((e as Error).message)
      }
    }
  })
  return out
}
