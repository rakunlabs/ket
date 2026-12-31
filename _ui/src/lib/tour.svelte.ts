// The tour in the viewport: plays the document's tour steps by itself and
// gives control back on any input. What each moment shows is a function of
// the tour clock only (tourAt), so the same step looks the same every loop.
// It starts with a glide from wherever the user's camera is, after the
// shaders it needs are compiled, so starting does not jump or stall.

import type { Expr, TourStep, TourView } from '../engine/doc'
import { sectionFlipFor, tourAt, tourDrive, viewDir } from '../engine/presentation'
import type { Scene3D, Shading } from './scene'

type Shot = ReturnType<Scene3D['shotOf']>

/** Seconds of the glide from the user's camera into the first step. */
const INTRO = 1.1

export class Tour {
  playing = $state(false)
  /** The step on screen (0-based) and its caption. */
  step = $state(0)
  caption = $state<string>()
  callouts = $state<string[] | undefined>()
  traces = $state<string[] | undefined>()
  charts = $state<string[] | undefined>()
  /** The step wants the motion running. */
  wantsPlay = $state(false)
  shading = $state<Shading>('realistic')
  /** The driven parameter, while the step runs it over a range. */
  value = $state<number>()

  private t = 0
  private raf = 0
  private last = 0
  private from: Shot | undefined
  private intro = 0
  private run = 0

  constructor(
    private scene: () => Scene3D | undefined,
    private steps: () => TourStep[],
    private sectionAt: (s: NonNullable<TourStep['section']>) => number,
    private valueOf: (e: Expr) => number,
    /** Poses the bodies at a value of the driven parameter (undefined: as built). */
    private pose: (v: number | undefined) => void,
  ) {}

  async start(from = 0) {
    this.stop()
    const sc = this.scene()
    if (!this.steps().length || !sc) return
    const run = ++this.run
    this.playing = true
    this.t = from
    this.from = sc.cameraShot()
    this.intro = 0
    // The studio and the tour's materials compile now, not on the first frame that needs them.
    sc.setShading('realistic')
    await sc.warm()
    if (run !== this.run || !this.playing) return
    this.last = performance.now()
    const tick = (now: number) => {
      if (!this.playing || run !== this.run) return
      const dt = Math.min(0.05, (now - this.last) / 1000)
      this.last = now
      if (this.intro < INTRO) this.intro += dt
      else this.t += dt
      this.apply(this.t)
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
  }

  stop() {
    this.run++
    this.playing = false
    cancelAnimationFrame(this.raf)
    this.caption = undefined
    this.callouts = undefined
    this.traces = undefined
    this.charts = undefined
    this.wantsPlay = false
    this.value = undefined
  }

  /** Shows the state of the tour at time t. */
  apply(t: number) {
    const sc = this.scene()
    const steps = this.steps()
    const at = tourAt(steps, t)
    if (!sc || !at) return
    const cur = steps[at.index]
    const prev = steps[at.prev]
    const first = at.index === 0
    this.step = at.index
    this.caption = this.intro < INTRO ? undefined : cur.caption
    this.callouts = cur.callouts
    this.traces = cur.traces
    this.charts = cur.charts
    this.wantsPlay = !!cur.play && at.k >= 1 && this.intro >= INTRO
    const value = tourDrive(steps, t, this.valueOf)
    // Before the camera: it frames the bodies where they are now.
    if (value !== undefined || this.value !== undefined) this.pose(value)
    this.value = value
    this.shading = cur.shading ?? 'realistic'
    sc.setShading(this.shading)
    // Isolate fades by itself (the scene eases ghosts); switch at the start of the move so it fades along.
    sc.setIsolate(cur.isolate ?? [])
    const state = at.k < 0.5 && !first ? prev : cur
    const section = state.section
    const look = viewDir(state.view as TourView, 0)
    sc.setSection(section ? { axis: section.axis, at: this.sectionAt(section), flip: sectionFlipFor(look, section.axis, section.flip) } : undefined)
    const ex = (s: TourStep) => s.explode ?? 0
    sc.setExplode(first ? ex(cur) : ex(prev) + (ex(cur) - ex(prev)) * at.k)
    // The orbit turns while the step holds; the next step starts from where it ended.
    const hold = at.slot.end - at.slot.arrive
    const orbitNow = (cur.orbit ?? 0) * Math.max(0, Math.min(1, at.since / (hold || 1)))
    const b = sc.shotOf(cur.view, cur.focus, orbitNow)
    if (this.intro < INTRO && this.from) {
      // Glide in from the user's camera, eased in and out.
      const u = Math.min(1, this.intro / INTRO)
      sc.setShot(this.from, b, u * u * u * (u * (u * 6 - 15) + 10))
      return
    }
    const a = first ? b : sc.shotOf(prev.view, prev.focus, prev.orbit ?? 0)
    sc.setShot(a, b, first ? 1 : at.k)
  }
}
