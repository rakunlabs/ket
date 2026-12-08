<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte'

  import { Box, CircuitBoard, RulerDimensionLine, Pencil, ChartLine, Clapperboard, Crosshair, Spline, MessageSquareText, Eye, Focus, LoaderCircle, Move3d, Pause, Play, RotateCcw, Ruler, Scan, Slice, Sparkles, Square, X } from '@lucide/svelte'

  import { projectAccess } from '../lib/access.svelte'
  import { boardModels } from '../lib/models'
  import { Player } from '../lib/player.svelte'
  import { Tour } from '../lib/tour.svelte'
  // The offline viewer's script, bundled by Vite into one file with three.js (export_viewer inlines it).
  import viewerRuntimeUrl from '../viewer/runtime.ts?worker&url'
  import { calloutText } from '../engine/presentation'
  import { resolveTraces } from '../engine/traces'
  import { type ChartData, sampleCharts } from '../engine/charts'
  import { effectiveParameters } from '../engine/doc'
  import ChartPanel from './ChartPanel.svelte'
  import type { MotionPlan } from '../engine/motion'
  import { num } from '../engine/expr'
  import { theme } from '../lib/theme.svelte'
  import { type Pick, type Shading, type SnapKind, Scene3D } from '../lib/scene'
  import type { Session } from '../lib/session.svelte'
  import { toasts } from '../lib/toasts'
  import { type DimShape, arrowPoints, dropOverlaps, faceCamera, fmtValue, layoutDims } from '../lib/dim-draw'
  import { type BodyDimensions, type DimLine, type Dimension, dimLines } from '../engine/dimensions'

  let { session, active = true }: { session: Session; active?: boolean } = $props()
  const access = projectAccess()

  const SHADING_KEY = 'ket.shading'
  const SHADINGS: { id: Shading; label: string; title: string; icon: typeof Box }[] = [
    { id: 'normal', label: 'Normal', title: 'CAD view: plain colors and edges (Alt+1)', icon: Box },
    { id: 'realistic', label: 'Realistic', title: 'Materials, decals and reflections as the product looks (Alt+2)', icon: Sparkles },
    { id: 'wireframe', label: 'Wire', title: 'Edges only (Alt+3)', icon: Scan },
    { id: 'xray', label: 'X-ray', title: 'See-through bodies, to look inside (Alt+4)', icon: Eye },
  ]
  function savedShading(): Shading {
    try {
      const v = localStorage.getItem(SHADING_KEY)
      if (v && SHADINGS.some((s) => s.id === v)) return v as Shading
    } catch {
      // Storage blocked.
    }
    return 'normal'
  }
  let shading = $state<Shading>(savedShading())
  function setShading(s: Shading) {
    shading = s
    try {
      localStorage.setItem(SHADING_KEY, s)
    } catch {
      // Storage blocked: the choice lasts for this page.
    }
  }
  $effect(() => {
    if (!tour.playing) scene?.setShading(shading)
  })

  /** Realistic view quality: auto adapts to the GPU; saved per browser. */
  const QUALITY_KEY = 'ket.quality'
  type QualityPref = 'auto' | 'high' | 'medium' | 'low'
  function savedQuality(): QualityPref {
    try {
      const v = localStorage.getItem(QUALITY_KEY)
      if (v === 'auto' || v === 'high' || v === 'medium' || v === 'low') return v
    } catch {
      // Storage blocked.
    }
    return 'auto'
  }
  let quality = $state<QualityPref>(savedQuality())
  /** The tier auto picked (shown next to "auto"). */
  let qualityNow = $state<'high' | 'medium' | 'low'>('high')
  $effect(() => {
    scene?.setQuality(quality)
    try {
      localStorage.setItem(QUALITY_KEY, quality)
    } catch {
      // The choice lasts for this page.
    }
  })

  /** PCB-only: hide the enclosure and every other body to look at the board and its parts (display only). */
  let boardOnly = $state(false)
  const hasBoard = $derived(!!session.doc.pcb)
  $effect(() => {
    scene?.setBoardOnly(boardOnly && hasBoard)
  })

  // Playback (display only): poses meshes; the document changes only on "keep".
  const player = new Player((p) => scene?.setPoses(p))
  const SPEEDS = [0.25, 0.5, 1, 2, 4]
  async function play() {
    if (player.paused) return player.resume()
    try {
      const plan = (await session.run('get_motion', {})) as import('../engine/motion').MotionPlan
      await player.start(plan, session.meshes)
    } catch (e) {
      player.error = (e as Error).message
    }
  }
  async function keep() {
    const name = player.param
    const v = Math.round(player.value * 1000) / 1000
    player.reset()
    if (name && access.canEdit) await session.run('set_parameters', { parameters: [{ name, expr: v }] })
  }
  // A rebuild invalidates the poses: stop.
  $effect(() => {
    void session.meshes
    player.reset()
  })
  onDestroy(() => player.reset())

  let canvas: HTMLCanvasElement
  let host: HTMLDivElement
  let scene = $state<Scene3D>()
  $effect(() => { if (session.focusTarget?.view === '3d') scene?.frame(undefined, session.focusTarget.objects) })
  let hover = $state<Pick>()
  let ro: ResizeObserver | undefined

  /** Ruler: two picked points (snapped to vertices, edge midpoints, arc
   *  centers and edges; Alt picks a free surface point), and the answer. */
  let ruler = $state(false)
  let points = $state<[number, number, number][]>([])
  let snapAt = $state<{ x: number; y: number; kind: SnapKind }>()
  const SNAP_LABEL: Record<SnapKind, string> = { vertex: 'vertex', midpoint: 'midpoint', center: 'center', edge: 'on edge' }
  let label = $state<{ x: number; y: number; text: string }>()
  /** Facts about the selected body. */
  let info = $state<Record<string, unknown>>()

  $effect(() => {
    const name = session.selected
    info = undefined
    if (!name) return
    // A part drawn from its EasyEDA model has no kernel body: show what it is with its footprint size.
    if (!session.meshes.some((m) => m.name === name)) {
      const ref = name.startsWith('part_') ? name.slice(5) : undefined
      const c = ref ? session.board?.board?.components.find((x) => x.ref === ref) : undefined
      if (c) {
        const xs = c.courtyard.map((p) => p.x)
        const ys = c.courtyard.map((p) => p.y)
        info = { name, size: [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), c.height].map((v) => Math.round(v * 100) / 100) }
      }
      return
    }
    let stale = false
    session
      .run('measure', { name })
      .then((r) => {
        if (!stale) info = r as Record<string, unknown>
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  })

  function clearRuler() {
    points = []
    label = undefined
    snapAt = undefined
    scene?.setMeasure([])
    scene?.showSnap(undefined)
  }

  function toggleRuler() {
    ruler = !ruler
    clearRuler()
  }

  /** Inspect: pull the assembly apart (explode slider) and drag bodies
   *  around to look at them. Display only: the document never changes. */
  let inspecting = $state(false)
  let explode = $state(0)
  let movedCount = $state(0)
  const hasExplode = $derived(!!session.doc.explode?.steps.length)
  function toggleInspect() {
    inspecting = !inspecting
    if (inspecting) {
      ruler = false
      clearRuler()
      if (hasExplode && explode === 0) explode = 1
    } else {
      // Leaving inspect puts the assembly back together.
      resetInspect()
    }
  }
  function resetInspect() {
    scene?.resetMoved()
    movedCount = 0
    explode = 0
  }
  $effect(() => {
    if (!tour.playing) scene?.setExplode(explode)
  })

  /** Section: cut the view at a plane to look inside; the cut faces are filled (display only). */
  let sectionOn = $state(false)
  let sectionAxis = $state<'X' | 'Y' | 'Z'>('X')
  let sectionFlip = $state(false)
  let sectionT = $state(0.5)
  const sectionRange = $derived.by(() => {
    void session.meshes
    const b = scene?.bounds()
    const i = { X: 0, Y: 1, Z: 2 }[sectionAxis]
    return b ? [b.min[i], b.max[i]] : [-50, 50]
  })
  const sectionAt = $derived(Math.round((sectionRange[0] + (sectionRange[1] - sectionRange[0]) * sectionT) * 10) / 10)
  $effect(() => {
    if (!tour.playing) scene?.setSection(sectionOn ? { axis: sectionAxis, at: sectionAt, flip: sectionFlip } : undefined)
  })

  /** Isolate: the selected body solid, every other one a ghost (display only). */
  let isolated = $state<string[]>([])
  function toggleIsolate() {
    isolated = isolated.length ? [] : session.selected ? [session.selected] : []
  }
  $effect(() => {
    if (!tour.playing) scene?.setIsolate(isolated)
  })

  // ── Presentation: callouts with live numbers, and the guided tour ──────
  let showCallouts = $state(true)
  const presentation = $derived(session.doc.presentation)
  const hasCallouts = $derived(!!presentation?.callouts?.length)
  const hasTour = $derived(!!presentation?.tour?.length)
  const params = $derived(new Map(Object.entries(session.build?.parameters ?? {})))
  /** Callouts on screen this frame: position and text (live while playing). */
  let calloutsNow = $state<{ name: string; x: number; y: number; text: string }[]>([])
  function updateCallouts() {
    const list = presentation?.callouts
    if (!scene || !list?.length || !showCallouts) {
      if (calloutsNow.length) calloutsNow = []
      return
    }
    const only = tour.playing ? tour.callouts : undefined
    const live = player.param && (player.playing || player.paused) ? new Map([...params, [player.param, player.value]]) : params
    const next: typeof calloutsNow = []
    for (const c of list) {
      if (only && !only.includes(c.name)) continue
      let at: [number, number, number] | undefined
      if (c.at) {
        try {
          at = [0, 1, 2].map((i) => num(c.at![i], live, 'at')) as [number, number, number]
        } catch {
          at = undefined
        }
      }
      const p = scene.anchorOnScreen(c.body, at)
      if (p) next.push({ name: c.name, ...p, text: calloutText(c, live) })
    }
    calloutsNow = next
  }

  // Motion traces: sampled from the motion plan after each build; shown while the toggle is on.
  let showTraces = $state(true)
  const hasTraces = $derived(!!presentation?.traces?.length)

  // Charts: sampled after each build; the panel shows them with a cursor at the driven value (live in Play).
  let showCharts = $state(true)
  const hasCharts = $derived(!!presentation?.charts?.length)
  let chartData = $state<ChartData[]>([])
  $effect(() => {
    const p = presentation
    void session.meshes
    if (!p?.charts?.length) return void (chartData = [])
    let stale = false
    void session
      .run('get_motion', {})
      .then((plan) => {
        if (stale) return
        chartData = sampleCharts(p, plan as MotionPlan, params, effectiveParameters(session.doc)).filter((d): d is ChartData => !('error' in d))
      })
      .catch(() => (chartData = []))
    return () => {
      stale = true
    }
  })
  $effect(() => {
    const p = presentation
    void session.meshes
    const on = showTraces
    const only = tour.playing ? tour.traces : undefined
    if (!scene) return
    if (!p?.traces?.length || !on) return scene.setTraces([])
    let stale = false
    void session
      .run('get_motion', {})
      .then((plan) => {
        if (stale) return
        const paths = resolveTraces(p, plan as MotionPlan, params)
        scene?.setTraces(
          paths
            .filter((t) => !only || only.includes(t.name))
            .map((t) => {
              const src = p.traces!.find((x) => x.name === t.name)!
              return { ...t, at: [0, 1, 2].map((i) => num(src.at[i], params, 'at')) as [number, number, number] }
            }),
        )
      })
      .catch(() => scene?.setTraces([]))
    return () => {
      stale = true
    }
  })

  const tour = new Tour(
    () => scene,
    () => presentation?.tour ?? [],
    (s) => num(s.at, params, 'section.at', 0),
  )
  const chartsShown = $derived(tour.playing ? chartData.filter((c) => tour.charts?.includes(c.name)) : showCharts ? chartData : [])
  const chartCursor = $derived(player.param && (player.playing || player.paused) ? player.value : params.get(chartData[0]?.param ?? ''))
  // ── Dimensions: lines with values on the model, click one to change it ──
  const DIMS_KEY = 'ket.dims'
  type DimsMode = 'off' | 'selected' | 'all'
  function savedDims(): DimsMode {
    try {
      const v = localStorage.getItem(DIMS_KEY)
      if (v === 'off' || v === 'selected' || v === 'all') return v
    } catch {
      // Storage blocked.
    }
    return 'selected'
  }
  let dimsMode = $state<DimsMode>(savedDims())
  function setDims(m: DimsMode) {
    dimsMode = m
    try {
      localStorage.setItem(DIMS_KEY, m)
    } catch {
      // The choice lasts for this page.
    }
  }
  /** Dimensions of the shown bodies after the last build (get_dimensions). */
  let bodyDims = $state<BodyDimensions[]>([])
  $effect(() => {
    void session.build
    const want = dimsMode
    // Every body in "all"; else the selected one (the panel lists its dimensions even with the lines off).
    const sel = want === 'all' ? undefined : session.selected
    if (want !== 'all' && (!sel || !untrack(() => session.doc.features.some((f) => f.name === sel)))) return void (bodyDims = [])
    let stale = false
    session
      .run('get_dimensions', want === 'all' ? {} : { name: sel })
      .then((r) => {
        if (!stale) bodyDims = (r as { bodies: BodyDimensions[] }).bodies
      })
      .catch(() => {
        if (!stale) bodyDims = []
      })
    return () => {
      stale = true
    }
  })
  const selectedDims = $derived(bodyDims.find((d) => d.name === session.selected))
  /** Lines to draw: the selected body (or every body), as built. */
  const dimSource = $derived.by((): DimLine[] => {
    if (dimsMode === 'off') return []
    const list = dimsMode === 'all' ? bodyDims : bodyDims.filter((d) => d.name === session.selected)
    return list.flatMap((d) => dimLines(d))
  })
  let dimShapes = $state<DimShape[]>([])
  /** Dimensions follow the model as built: hidden while bodies are moved for viewing (play, explode, inspect, tour). */
  const dimsHidden = $derived(tour.playing || player.playing || player.paused || inspecting || explode > 0)
  let dimsFrame: { lines: DimLine[]; view: string } | undefined
  function updateDims() {
    if (!scene || !dimSource.length || dimsHidden) {
      dimsFrame = undefined
      if (dimShapes.length) dimShapes = []
      return
    }
    const s = scene
    // Laid out again only when the lines or the view changed, not on every frame.
    const view = s.viewKey()
    if (dimsFrame?.lines === dimSource && dimsFrame.view === view) return
    dimsFrame = { lines: dimSource, view }
    const cam = s.camera.position
    const size = new Map(bodyDims.map((d) => [d.name, d.bbox ? Math.hypot(d.bbox[1][0] - d.bbox[0][0], d.bbox[1][1] - d.bbox[0][1], d.bbox[1][2] - d.bbox[0][2]) : 20]))
    const shapes = layoutDims(
      dimSource.map((l) => faceCamera(l, [cam.x, cam.y, cam.z])),
      (p) => s.projectVisible(p),
      // About 22 px off the body at any zoom, never more than a third of the body.
      (l) => Math.min(s.worldPerPixel(l.a, 22), (size.get(l.body) ?? 20) / 3),
    )
    dimShapes = dropOverlaps(shapes)
  }

  /** The dimension being edited in place (from a label on the model or the list). */
  let dimEdit = $state<{ id: string; label: string; expr: string; parameter?: string; x?: number; y?: number }>()
  let dimValue = $state('')
  let dimTo = $state<'auto' | 'field'>('auto')
  let dimError = $state('')
  function editDim(d: { id?: string; label?: string; expr?: string | number; parameter?: string }, at?: { x: number; y: number }) {
    if (!d.id || !access.canEdit) return
    // Below the label, kept inside the viewport (the editor is 256 × ~190 px).
    const pos = at ? { x: Math.max(8, Math.min(at.x - 128, host.clientWidth - 264)), y: Math.max(48, Math.min(at.y + 14, host.clientHeight - 200)) } : {}
    dimEdit = { id: d.id, label: d.label ?? d.id, expr: String(d.expr ?? ''), parameter: d.parameter, ...pos }
    dimValue = d.parameter ? String(effectiveParameters(session.doc).find((p) => p.name === d.parameter)?.expr ?? d.expr) : String(d.expr ?? '')
    dimTo = 'auto'
    dimError = ''
  }
  async function saveDim() {
    if (!dimEdit) return
    const v = dimValue.trim()
    if (!v) return
    const value = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v
    dimError = ''
    try {
      await session.run('set_dimension', { id: dimEdit.id, value, ...(dimTo === 'field' ? { to: 'field' } : {}) })
      dimEdit = undefined
    } catch (e) {
      dimError = (e as Error).message
    }
  }
  /** The selected body's dimensions by the feature (or sketch) they belong to. */
  const featureDims = $derived.by(() => {
    const groups = new Map<string, Dimension[]>()
    for (const d of selectedDims?.dimensions ?? []) {
      const k = d.feature ?? `sketch ${d.sketch}`
      if (!groups.has(k)) groups.set(k, [])
      groups.get(k)!.push(d)
    }
    return [...groups.entries()]
  })

  // ── Picked face or edge: its sizes, and the dimensions that may set them ──
  let element = $state<{ name: string; face?: number; edge?: number; point: [number, number, number]; facts?: Record<string, unknown>; error?: string }>()
  let elementAt = $state<{ x: number; y: number }>()
  $effect(() => {
    void session.build
    // A rebuild renumbers faces and edges: what was picked is gone.
    element = undefined
  })
  $effect(() => {
    if (untrack(() => element) && session.selected !== untrack(() => element?.name)) element = undefined
  })
  $effect(() => {
    scene?.highlightElement(element && !dimsHidden ? { name: element.name, face: element.face, edge: element.edge } : undefined)
  })
  async function measureElement(name: string, pick: { face?: number; edge?: number }, point: [number, number, number]) {
    // Triangle meshes (STL, 3MF) and board parts have no faces or edges to measure.
    const st = session.build?.features.find((f) => f.name === name)
    if (!st?.ok || st.triangles !== undefined) return void (element = undefined)
    const e = { name, ...pick, point }
    element = e
    try {
      const facts = (await session.run('measure_element', { name, ...pick })) as Record<string, unknown>
      if (element?.name === name && element.face === pick.face && element.edge === pick.edge && element.point === point) element = { ...e, facts }
    } catch (err) {
      if (element?.name === name && element.point === point) element = { ...e, error: (err as Error).message }
    }
  }
  /** The main number of a picked element, for the chip on the model. */
  function elementText(f: Record<string, unknown> | undefined): string {
    if (!f) return '…'
    const n = (k: string) => f[k] as number
    if (f.kind === 'edge') {
      if (f.radius !== undefined) return `R${fmtValue(n('radius'))} · Ø${fmtValue(n('diameter'))}${n('arc_angle') < 359.99 ? ` · ${fmtValue(n('arc_angle'), '°')}` : ''}`
      return `${fmtValue(n('length'))} mm`
    }
    if (f.type === 'cylinder') return `Ø${fmtValue(n('diameter'))} ${f.hole ? 'hole' : 'shaft'} · L ${fmtValue(n('length'))}`
    if (f.type === 'sphere') return `Ø${fmtValue(n('diameter'))} sphere`
    if (f.type === 'plane') {
      const size = (f.size as number[]).filter((v) => v > 1e-6).map((v) => fmtValue(v))
      const opp = f.opposite as { distance: number } | undefined
      return `${size.join(' × ')}${opp ? ` · ↔ ${fmtValue(opp.distance)}` : ''}`
    }
    return `${fmtValue(n('area'))} mm²`
  }
  /** Dimensions of the selected body whose value matches what was picked: what to change to change it. */
  const elementSources = $derived.by(() => {
    const f = element?.facts
    if (!f || !selectedDims) return []
    const want: number[] = []
    for (const k of ['radius', 'diameter', 'length']) if (typeof f[k] === 'number') want.push(f[k] as number)
    const opp = f.opposite as { distance: number } | undefined
    if (opp) want.push(opp.distance)
    if (f.type === 'plane') for (const v of f.size as number[]) if (v > 1e-6) want.push(v)
    const close = (a: number, b: number) => Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(a))
    // Sizes only: positions and offsets happen to match numbers too often to mean anything.
    const placement = /^(translate|rotate|mate|offset|profile\.center)\b/
    return selectedDims.dimensions.filter((d) => d.unit === 'mm' && d.value !== undefined && d.value > 0 && !placement.test(d.field) && want.some((w) => close(w, d.value!))).slice(0, 4)
  })
  function updateElementChip() {
    const at = element && scene && !dimsHidden ? scene.projectVisible(element.point) : undefined
    if (at?.x !== elementAt?.x || at?.y !== elementAt?.y) elementAt = at
  }

  function startTour() {
    if (!hasTour) return
    ruler = false
    clearRuler()
    if (inspecting) toggleInspect()
    tour.start()
  }
  /** Any input hands control to the user; the view goes back to what they had. */
  function stopTour() {
    if (!tour.playing) return
    tour.stop()
    player.reset()
    scene?.setShading(shading)
    scene?.setIsolate(isolated)
    scene?.setSection(sectionOn ? { axis: sectionAxis, at: sectionAt, flip: sectionFlip } : undefined)
    scene?.setExplode(explode)
  }
  // The step asks for the motion: run it while the step holds.
  $effect(() => {
    if (!tour.playing) return
    if (tour.wantsPlay && !player.playing) void play()
    else if (!tour.wantsPlay && (player.playing || player.paused)) player.reset()
  })
  // Auto play: after 25 s without input the tour starts by itself.
  const IDLE_MS = 25_000
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  function poke() {
    stopTour()
    clearTimeout(idleTimer)
    if (presentation?.auto_play && hasTour && active) idleTimer = setTimeout(() => active && session.visible && startTour(), IDLE_MS)
  }
  $effect(() => {
    void presentation?.auto_play
    // Untracked: poke reads tour.playing and the view state, and must not stop the tour the moment it starts.
    untrack(poke)
  })
  onDestroy(() => {
    clearTimeout(idleTimer)
    tour.stop()
  })

  function rulerPick(e: PointerEvent): Pick | undefined {
    return e.altKey ? scene?.pick(e.clientX, e.clientY) : scene?.pickSnap(e.clientX, e.clientY)
  }

  async function measurePoint(p: Pick) {
    points = points.length >= 2 ? [p.point] : [...points, p.point]
    scene?.setMeasure(points)
    label = undefined
    if (points.length < 2) return
    const [a, b] = points
    const r = (await session.run('measure_between', { a, b })) as { distance: number; delta: number[] }
    const mid: [number, number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
    const at = scene!.toScreen(mid)
    label = { ...at, text: `${r.distance} mm  (Δ ${r.delta.map((v) => Math.abs(v)).join(' × ')})` }
  }

  function onKey(e: KeyboardEvent) {
    if (!active || !session.visible || (e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return
    if (tour.playing) {
      poke()
      if (e.key === 'Escape' || e.key === 't') return
    } else poke()
    if (e.key === 't' && !e.ctrlKey && !e.metaKey && hasTour) return startTour()
    if (e.key === 'c' && !e.ctrlKey && !e.metaKey && hasCallouts) return void (showCallouts = !showCallouts)
    if (e.key === 'Escape' && dimEdit) return void (dimEdit = undefined)
    if (e.key === 'Escape' && element && !ruler && !inspecting) return void (element = undefined)
    if (e.key === 'Escape' && ruler) {
      if (points.length) clearRuler()
      else ruler = false
    } else if (e.key === 'Escape' && inspecting) toggleInspect()
    else if (e.key === 'm' && !e.ctrlKey && !e.metaKey) toggleRuler()
    else if (e.key === 'e' && !e.ctrlKey && !e.metaKey) toggleInspect()
    else if (e.key === 'f' && !e.ctrlKey && !e.metaKey) scene?.frame()
    else if (e.key === 'x' && !e.ctrlKey && !e.metaKey) sectionOn = !sectionOn
    else if (e.key === 'i' && !e.ctrlKey && !e.metaKey && (isolated.length || session.selected)) toggleIsolate()
    else if (e.key === 'b' && !e.ctrlKey && !e.metaKey && hasBoard) boardOnly = !boardOnly
    else if (e.key === 'd' && !e.ctrlKey && !e.metaKey) setDims(dimsMode === 'off' ? 'selected' : dimsMode === 'selected' ? 'all' : 'off')
    else if (e.key === ' ' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      if (player.playing) player.pause()
      else void play()
    }
    else if (e.altKey && /^Digit[1-4]$/.test(e.code)) {
      e.preventDefault()
      setShading(SHADINGS[+e.code.slice(5) - 1].id)
    }
  }

  onMount(() => {
    scene = new Scene3D(canvas)
    scene.setShading(shading)
    scene.onMoved = () => (movedCount = scene?.movedCount ?? 0)
    scene.onFrame = () => {
      updateCallouts()
      updateDims()
      updateElementChip()
    }
    scene.onQuality = (t) => (qualityNow = t)
    // In inspect, Ctrl+Z takes back the last drag; with none left it does nothing,
    // so the design is never undone by accident while looking around.
    session.undoView = () => {
      if (!inspecting) return false
      if (!scene?.undoMove()) toasts.show('Inspect: nothing left to put back. Leave inspect (E or Esc) to undo design changes.')
      return true
    }
    session.renderer = (opts) => scene!.renderViews(opts)
    session.scene3d = {
      renderSheet: (tiles, cols) => scene!.renderSheet(tiles, cols),
      recordVideo: (o) => scene!.recordVideo(o),
      viewerScene: async () => {
        const res = await fetch(viewerRuntimeUrl)
        if (!res.ok) throw new Error(`the viewer script did not load (${res.status}); reload the page and try again`)
        return { bodies: scene!.viewerBodies(), runtime: await res.text() }
      },
    }
    ro = new ResizeObserver(() => scene?.resize(host.clientWidth, host.clientHeight))
    ro.observe(host)
    scene.resize(host.clientWidth, host.clientHeight)
  })

  onDestroy(() => {
    ro?.disconnect()
    session.renderer = undefined
    session.scene3d = undefined
    session.undoView = undefined
    scene?.dispose()
  })

  $effect(() => {
    scene?.setMeshes(session.meshes)
  })

  $effect(() => {
    // The 3D view stays mounted behind the board and schematic views: it must not draw 60 frames a second there.
    if (scene) scene.paused = !session.visible || !active
  })

  $effect(() => {
    void theme.version
    scene?.applyTheme()
  })

  $effect(() => {
    scene?.setSketches(session.sketchLines)
  })

  // Every board change comes with a new board state: following the document too would extrude all the
  // copper twice per change (once against the stale state), and again for changes that leave the board alone.
  $effect(() => {
    const st = session.board
    scene?.setCopper(untrack(() => session.doc.pcb), st)
  })

  $effect(() => {
    const b = session.board?.board
    if (!scene) return
    if (!b) {
      scene.setParts([])
      return
    }
    let stale = false
    void boardModels(b).then((parts) => {
      if (!stale) scene?.setParts(parts)
    })
    return () => {
      stale = true
    }
  })

  $effect(() => {
    scene?.select(session.selected)
  })

  export function frame() {
    scene?.frame()
  }

  let down: { x: number; y: number } | undefined

  function onPointerDown(e: PointerEvent) {
    poke()
    down = { x: e.clientX, y: e.clientY }
  }

  function onPointerUp(e: PointerEvent) {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return
    if (ruler) {
      const p = rulerPick(e)
      if (p) void measurePoint(p)
      return
    }
    const hit = scene?.pick(e.clientX, e.clientY)
    const name = hit?.name
    if (inspecting) {
      scene?.inspect(name)
      return
    }
    session.selected = name
    dimEdit = undefined
    if (!hit) return void (element = undefined)
    // The edge under the cursor when there is one, else the face: its sizes show on the model and in the panel.
    const edge = scene?.pickEdge(e.clientX, e.clientY)
    if (edge && edge.name === hit.name) void measureElement(hit.name, { edge: edge.edge }, hit.point)
    else if (hit.face >= 0) void measureElement(hit.name, { face: hit.face }, hit.point)
    else element = undefined
  }

  function onMove(e: PointerEvent) {
    if (e.buttons) return
    if (ruler) {
      hover = rulerPick(e)
      scene?.showSnap(hover)
      const r = canvas.getBoundingClientRect()
      snapAt = hover?.snap ? { x: e.clientX - r.left, y: e.clientY - r.top, kind: hover.snap } : undefined
      return
    }
    hover = scene?.pick(e.clientX, e.clientY)
  }

  // Appearance of the selected body (set_appearance; display only).
  const feature = $derived(session.doc.features.find((f) => f.name === session.selected))
  /** The board part behind a part_<REF> body: what it is, so the user can name it. */
  function partOf(name: string | undefined) {
    if (!name?.startsWith('part_')) return undefined
    const ref = name.slice(5)
    return session.doc.pcb?.components.find((c) => c.ref === ref)
  }
  const part = $derived(partOf(session.selected))
  const hoverPart = $derived(partOf(hover?.name))
  const SWATCHES = ['#a9aaa2', '#3a3a36', '#f2f2ee', '#c4372f', '#d6a100', '#2f8a56', '#4a7fc9', '#7a4fc9']
  let appearanceError = $state('')

  async function appearance(args: { color?: string | null; opacity?: number | null }) {
    if (!feature) return
    appearanceError = ''
    try {
      await session.run('set_appearance', { names: [feature.name], ...args })
    } catch (e) {
      appearanceError = (e as Error).message
    }
  }

  let opacityTimer: ReturnType<typeof setTimeout> | undefined
  let opacityDraft = $state<number>()
  const commitOpacity = (v: number) => void appearance({ opacity: v >= 1 ? null : v }).then(() => (opacityDraft = undefined))
  function onOpacity(v: number) {
    opacityDraft = v
    clearTimeout(opacityTimer)
    // One op per gesture, not one per slider step.
    opacityTimer = setTimeout(() => commitOpacity(v), 250)
  }
  // Not after the viewport is gone: the selection it would apply to may be too.
  onDestroy(() => clearTimeout(opacityTimer))

  const empty = $derived(session.doc.features.length === 0 && (session.doc.sketches?.length ?? 0) === 0 && !session.doc.pcb)
</script>

<svelte:window onkeydown={onKey} />

<div bind:this={host} class="absolute inset-0">
  <canvas
    bind:this={canvas}
    class="block size-full"
    onpointerdown={onPointerDown}
    onwheel={poke}
    onpointerup={onPointerUp}
    onpointermove={onMove}
    onpointerleave={() => {
      hover = undefined
      snapAt = undefined
      scene?.showSnap(undefined)
    }}
  ></canvas>

  {#if !session.ready}
    <div class="absolute inset-0 grid place-items-center bg-bg/70" role="status" aria-live="polite">
      <div class="pop corners flex items-center gap-2.5 px-4 py-3 text-ink-2">
        <LoaderCircle size={16} class="shrink-0 animate-spin motion-reduce:animate-none" />
        <div>
          <div class="font-medium text-ink">{session.building ? 'Building the model' : 'Loading the design'}</div>
          {#if session.building && session.doc.features.length}
            <div class="text-xs">{session.doc.features.length} features; imported parts take a few seconds the first time</div>
          {/if}
        </div>
      </div>
    </div>
  {:else if empty}
    <div class="pointer-events-none absolute inset-0 grid place-items-center">
      <div class="pop corners max-w-sm p-4 text-center text-ink-2">
        <div class="mb-1 font-medium text-ink">Empty design</div>
        Ask the assistant, e.g. <em>“Make an enclosure for a 50 × 26 mm board with a USB-C opening on the left.”</em>
      </div>
    </div>
  {/if}

  <div class="absolute top-2 left-2 flex gap-1 [&>*]:shrink-0">
    <div class="flex border border-line-strong bg-surface/90" role="radiogroup" aria-label="Shading">
      {#each SHADINGS as s (s.id)}
        {@const Icon = s.icon}
        <button
          role="radio"
          aria-checked={shading === s.id}
          class={['flex items-center gap-1 px-2 py-1 text-xs', shading === s.id ? 'bg-sel text-sel-ink' : 'text-ink-2 hover:bg-hover hover:text-ink']}
          title={s.title}
          onclick={() => setShading(s.id)}
        >
          <Icon size={13} /><span class="hidden lg:inline">{s.label}</span>
        </button>
      {/each}
    </div>
    <button class="btn px-2" onclick={() => scene?.frame()} title="Fit the model in view (F)">
      <Focus size={14} />
    </button>
    {#if shading === 'realistic'}
      <!-- w-auto: .input is width 100%, which in this toolbar row stretches the select and squeezes every button beside it. -->
      <select
        class="input w-auto shrink-0 px-1.5 py-1 text-xs"
        bind:value={quality}
        title="Realistic view quality: auto lowers ambient occlusion, antialiasing and shadow detail when the GPU is slow (laptops), and raises them again when it can"
        aria-label="Quality"
      >
        <option value="auto">auto ({qualityNow})</option>
        <option value="high">high</option>
        <option value="medium">medium</option>
        <option value="low">low</option>
      </select>
    {/if}
    {#if hasBoard}
      <button class={['btn px-2', boardOnly && 'on']} aria-pressed={boardOnly} onclick={() => (boardOnly = !boardOnly)} title="PCB only: show just the board and its parts, without the enclosure (B)">
        <CircuitBoard size={14} />
        {#if boardOnly}<span class="text-xs">PCB only</span>{/if}
      </button>
    {/if}
    <button class={['btn px-2', ruler && 'on']} aria-pressed={ruler} onclick={toggleRuler} title="Measure between two points (M)">
      <Ruler size={14} />
      {#if ruler}<span class="text-xs">{points.length === 1 ? 'click the second point' : 'click a point'}</span>{/if}
    </button>
    <div class="flex border border-line-strong bg-surface/90" role="radiogroup" aria-label="Dimensions">
      <span class="flex items-center px-1.5 text-ink-2" title="Dimensions on the model (D cycles off / selected / all); click a value to change it"><RulerDimensionLine size={14} /></span>
      {#each [['off', 'off', 'No dimension lines (D)'], ['selected', 'sel', 'Dimensions of the selected body (D)'], ['all', 'all', 'Dimensions of every body (D)']] as const as [id, label, title] (id)}
        <button role="radio" aria-checked={dimsMode === id} class={['px-1.5 py-1 text-[11px]', dimsMode === id ? 'bg-sel text-sel-ink' : 'text-ink-2 hover:bg-hover hover:text-ink']} {title} onclick={() => setDims(id)}>{label}</button>
      {/each}
    </div>
    {#if ruler}
      <span class="self-center border border-line bg-surface/90 px-2 py-0.5 text-[11px] text-ink-2">snaps to corners, midpoints, centers and edges · <kbd>Alt</kbd> free point · <kbd>Esc</kbd> clear</span>
    {/if}
    <button class={['btn px-2', inspecting && 'on']} aria-pressed={inspecting} onclick={toggleInspect} title="Inspect: pull the parts apart and drag them around to look; the design does not change (E)">
      <Move3d size={14} />
      {#if inspecting}<span class="text-xs">inspect</span>{/if}
    </button>
    <button class={['btn px-2', sectionOn && 'on']} aria-pressed={sectionOn} onclick={() => (sectionOn = !sectionOn)} title="Section: cut the view with a plane to look inside; cut faces are filled (X)">
      <Slice size={14} />
      {#if sectionOn}<span class="text-xs">section</span>{/if}
    </button>
    {#if session.selected || isolated.length}
      <button class={['btn px-2', isolated.length > 0 && 'on']} aria-pressed={isolated.length > 0} onclick={toggleIsolate} title="Isolate: show the selected body solid and the rest as ghosts (I)">
        <Crosshair size={14} />
        {#if isolated.length}<span class="max-w-32 truncate text-xs">{isolated.join(', ')}</span>{/if}
      </button>
    {/if}
    {#if hasCallouts}
      <button class={['btn px-2', showCallouts && 'on']} aria-pressed={showCallouts} onclick={() => (showCallouts = !showCallouts)} title="Callouts: labels with leader lines and live values (C)">
        <MessageSquareText size={14} />
      </button>
    {/if}
    {#if hasTraces}
      <button class={['btn px-2', showTraces && 'on']} aria-pressed={showTraces} onclick={() => (showTraces = !showTraces)} title="Traces: the paths moving points follow over the motion">
        <Spline size={14} />
      </button>
    {/if}
    {#if hasCharts}
      <button class={['btn px-2', showCharts && 'on']} aria-pressed={showCharts} onclick={() => (showCharts = !showCharts)} title="Charts: quantities over the motion, with a cursor that follows Play">
        <ChartLine size={14} />
      </button>
    {/if}
    {#if hasTour}
      <button class={['btn px-2', tour.playing && 'on']} aria-pressed={tour.playing} onclick={() => (tour.playing ? stopTour() : startTour())} title="Tour: play the guided tour; any click or key takes over (T)">
        <Clapperboard size={14} />
        {#if tour.playing}<span class="text-xs">tour {tour.step + 1}/{presentation?.tour?.length}</span>{/if}
      </button>
    {/if}
    {#if sectionOn}
      <div class="flex items-center gap-2 border border-line bg-surface/90 px-2 py-0.5 text-[11px] text-ink-2">
        <div class="flex border border-line" role="radiogroup" aria-label="Section axis">
          {#each ['X', 'Y', 'Z'] as const as ax (ax)}
            <button role="radio" aria-checked={sectionAxis === ax} class={['px-1.5 font-mono', sectionAxis === ax ? 'bg-sel text-sel-ink' : 'hover:bg-hover']} onclick={() => (sectionAxis = ax)}>{ax}</button>
          {/each}
        </div>
        <input type="range" min="0" max="1" step="0.002" bind:value={sectionT} class="h-1 w-32 accent-[var(--text)]" aria-label="Section position" />
        <span class="num w-16 font-mono">{sectionAxis} = {sectionAt}</span>
        <button class="btn btn-ghost px-1 py-0 text-[11px]" onclick={() => (sectionFlip = !sectionFlip)} title="Keep the other side">flip</button>
        <span class="text-ink-3">view only</span>
      </div>
    {/if}
    {#if inspecting || (hasExplode && explode > 0)}
      <div class="flex items-center gap-2 border border-line bg-surface/90 px-2 py-0.5 text-[11px] text-ink-2">
        {#if hasExplode}
          <label class="flex items-center gap-1.5">
            explode
            <input type="range" min="0" max="1" step="0.01" bind:value={explode} class="h-1 w-28 accent-[var(--text)]" aria-label="Explode" />
          </label>
        {/if}
        {#if inspecting}<span>click a part, drag the arrows</span>{/if}
        {#if movedCount || explode > 0}
          <button class="btn btn-ghost px-1 py-0 text-[11px]" onclick={resetInspect} title="Put everything back"><RotateCcw size={12} /> reset</button>
        {/if}
        <span class="text-ink-3">view only</span>
      </div>
    {/if}
  </div>

  {#if !empty}
    <div class="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 border border-line-strong bg-surface/95 px-1.5 py-1 text-xs shadow-[var(--shadow-pop)]">
      {#if player.playing}
        <button class="btn btn-ghost px-1.5" onclick={() => player.pause()} title="Pause (Space)"><Pause size={14} /></button>
      {:else}
        <button class="btn btn-ghost px-1.5" onclick={play} title="Play the motion (Space)"><Play size={14} /></button>
      {/if}
      <button class="btn btn-ghost px-1.5" disabled={!player.playing && !player.paused} onclick={() => player.reset()} title="Stop and put everything back"><Square size={13} /></button>
      <div class="mx-1 flex border border-line" role="radiogroup" aria-label="Speed">
        {#each SPEEDS as s (s)}
          <button role="radio" aria-checked={player.speed === s} class={['px-1.5 py-0.5 font-mono text-[11px]', player.speed === s ? 'bg-sel text-sel-ink' : 'text-ink-2 hover:bg-hover']} onclick={() => (player.speed = s)}>{s}×</button>
        {/each}
      </div>
      {#if player.param && (player.playing || player.paused)}
        <span class="num w-28 font-mono text-[11px] text-ink-2">{player.param} = {player.value.toFixed(1)}</span>
        {#if access.canEdit}<button class="btn btn-ghost px-1.5 text-[11px]" onclick={keep} title="Stop and set the parameter to this value">keep</button>{/if}
      {:else if player.time > 0 || player.playing}
        <span class="num font-mono text-[11px] text-ink-2">{player.time.toFixed(1)} s</span>
      {/if}
      {#if player.error}<span class="max-w-72 truncate text-[11px] text-warn" title={player.error}>{player.error}</span>{/if}
    </div>
  {/if}

  {#if calloutsNow.length}
    <svg class="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
      {#each calloutsNow as c (c.name)}
        <line x1={c.x} y1={c.y} x2={c.x + 18} y2={c.y - 26} stroke="var(--text)" stroke-opacity="0.75" stroke-width="1" />
        <circle cx={c.x} cy={c.y} r="2.5" fill="var(--text)" />
      {/each}
    </svg>
    {#each calloutsNow as c (c.name)}
      <div class="num pointer-events-none absolute -translate-y-full border border-line-strong bg-surface/95 px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap text-ink shadow-[var(--shadow-pop)]" style="left: {c.x + 18}px; top: {c.y - 26}px">
        {c.text}
      </div>
    {/each}
  {/if}

  {#if dimShapes.length}
    <svg class="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
      {#each dimShapes as s (s.key)}
        {#each s.segs as [x1, y1, x2, y2], i (i)}
          <line {x1} {y1} {x2} {y2} stroke="var(--view-dim)" stroke-width="1" />
        {/each}
        {#each s.arrows as a, i (i)}
          <polygon points={arrowPoints(a.x, a.y, a.angle).map((p) => p.join(',')).join(' ')} fill="var(--view-dim)" />
        {/each}
      {/each}
    </svg>
    {#each dimShapes as s (s.key)}
      {@const editable = !!s.line.id && access.canEdit}
      <button
        class={['dim-label num absolute -translate-x-1/2 -translate-y-1/2 px-1 font-mono text-[11px] leading-4 whitespace-nowrap', editable ? 'editable' : 'pointer-events-none']}
        style="left: {s.label.x}px; top: {s.label.y}px"
        title={s.line.id ? `${s.line.id} = ${s.line.expr}${s.line.parameter ? ` (parameter ${s.line.parameter})` : ''}${editable ? ' · click to change' : ''}` : 'overall size (measured)'}
        tabindex={editable ? 0 : -1}
        onpointerdown={(e) => e.stopPropagation()}
        onclick={() => editDim({ id: s.line.id, label: s.line.id, expr: s.line.expr, parameter: s.line.parameter }, s.label)}
      >
        {s.line.text}
      </button>
    {/each}
  {/if}

  {#if element && elementAt}
    <div class="dim-chip num pointer-events-none absolute translate-x-3 -translate-y-1/2 px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap shadow-[var(--shadow-pop)]" style="left: {elementAt.x}px; top: {elementAt.y}px">
      {element.error ? 'cannot measure' : elementText(element.facts)}
    </div>
  {/if}

  {#if dimEdit}
    <form
      class="pop corners absolute z-10 w-64 p-2 text-xs"
      style={dimEdit.x !== undefined ? `left: ${dimEdit.x}px; top: ${dimEdit.y}px` : 'left: 50%; top: 56px; transform: translateX(-50%)'}
      onpointerdown={(e) => e.stopPropagation()}
      onsubmit={(e) => {
        e.preventDefault()
        void saveDim()
      }}
    >
      <div class="mb-1 flex items-center gap-1">
        <Pencil size={12} class="shrink-0 text-ink-3" />
        <span class="truncate font-mono text-[11px]" title={dimEdit.id}>{dimEdit.label}</span>
        <button type="button" class="btn btn-ghost ml-auto px-1 py-0" onclick={() => (dimEdit = undefined)} aria-label="Close"><X size={12} /></button>
      </div>
      <!-- svelte-ignore a11y_autofocus -->
      <input class="input w-full px-1.5 py-1 font-mono text-xs" bind:value={dimValue} autofocus aria-label="Value or expression" onkeydown={(e) => e.key === 'Escape' && (dimEdit = undefined)} />
      {#if dimEdit.parameter}
        <div class="mt-1.5 flex flex-col gap-0.5 text-[11px] text-ink-2">
          <label class="flex items-center gap-1.5"><input type="radio" bind:group={dimTo} value="auto" /> parameter <b class="font-mono">{dimEdit.parameter}</b>: everything using it follows</label>
          <label class="flex items-center gap-1.5"><input type="radio" bind:group={dimTo} value="field" /> only here (replaces <span class="font-mono">{dimEdit.expr}</span>)</label>
        </div>
      {:else if dimEdit.expr && !/^-?[\d.]+$/.test(dimEdit.expr)}
        <p class="mt-1 text-[11px] text-ink-3">now <span class="font-mono">{dimEdit.expr}</span>; a number or an expression over parameters</p>
      {/if}
      {#if dimError}<p class="mt-1 text-danger">{dimError}</p>{/if}
      <div class="mt-1.5 flex justify-end gap-1">
        <button type="button" class="btn btn-ghost px-2 py-0.5 text-[11px]" onclick={() => (dimEdit = undefined)}>cancel</button>
        <button type="submit" class="btn px-2 py-0.5 text-[11px]">set</button>
      </div>
    </form>
  {/if}

  {#if chartsShown.length && !(info && !ruler)}
    <div class="pointer-events-none absolute right-2 bottom-14 flex flex-col gap-1.5">
      {#each chartsShown.slice(0, 3) as c (c.name)}
        <div class="border border-line-strong bg-surface/95 shadow-[var(--shadow-pop)]"><ChartPanel data={c} cursor={chartCursor} /></div>
      {/each}
    </div>
  {/if}

  {#if tour.playing}
    {#if tour.caption}
      {#key tour.step}
        <div class="tour-caption pointer-events-none absolute bottom-16 left-1/2 max-w-[70%] -translate-x-1/2 bg-[rgba(16,17,19,0.82)] px-4 py-2 text-center text-[15px] font-semibold text-white">
          {tour.caption}
        </div>
      {/key}
    {/if}
    <button class="absolute top-12 left-1/2 flex -translate-x-1/2 items-center gap-1.5 border border-line-strong bg-surface/95 px-2.5 py-0.5 text-[10px] font-semibold tracking-wider text-ink" onclick={stopTour}>
      <span class="size-1.5 animate-pulse rounded-full bg-danger motion-reduce:animate-none"></span>TOUR · CLICK TO TAKE OVER
    </button>
  {/if}

  {#if snapAt}
    <div class="pointer-events-none absolute translate-x-3 translate-y-3 border border-line-strong bg-surface px-1.5 py-px text-[11px] text-ink-2" style="left: {snapAt.x}px; top: {snapAt.y}px">
      {SNAP_LABEL[snapAt.kind]}
    </div>
  {/if}

  {#if label}
    <div class="pointer-events-none absolute -translate-x-1/2 -translate-y-full rounded-sm border border-cta-line bg-cta px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap text-cta-ink shadow-[var(--shadow-pop)]" style="left: {label.x}px; top: {label.y - 6}px">
      {label.text}
    </div>
  {/if}

  {#if info && !ruler}
    {@const size = info.size as number[]}
    <div class="pop corners absolute top-2 right-2 max-h-[calc(100%-4.5rem)] w-64 overflow-y-auto p-2.5 text-xs">
      <div class="mb-1 flex items-center">
        <b class="truncate">{part ? part.ref : info.name}</b>
        {#if part?.value}<span class="ml-1.5 truncate text-ink-2">{part.value}</span>{/if}
        <button class="btn btn-ghost ml-auto px-1 py-0" onclick={() => (session.selected = undefined)}><X size={12} /></button>
      </div>
      {#if part}
        <div class="mb-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[11px]">
          {#if part.mpn}<span class="text-ink-3">part</span><span class="truncate" title={part.mpn}>{part.mpn}</span>{/if}
          {#if part.lcsc}<span class="text-ink-3">LCSC</span><span class="font-mono">{part.lcsc}</span>{/if}
          {#if part.package}<span class="text-ink-3">package</span><span class="truncate" title={part.package}>{part.package}</span>{/if}
          <span class="text-ink-3">side</span><span>{part.side ?? 'top'}</span>
          {#if part.note}<span class="text-ink-3">note</span><span class="text-ink-2">{part.note}</span>{/if}
        </div>
      {/if}
      <div class="num grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-[11px] text-ink">
        <span class="text-ink-3">size</span><span>{size.join(' × ')} mm</span>
        {#if info.volume !== undefined}<span class="text-ink-3">volume</span><span>{info.volume} mm³</span>{/if}
        {#if info.area !== undefined}<span class="text-ink-3">area</span><span>{info.area} mm²</span>{/if}
        {#if info.center_of_mass}<span class="text-ink-3">center</span><span>[{(info.center_of_mass as number[]).join(', ')}]</span>{/if}
      </div>
      {#if element?.facts}
        {@const f = element.facts}
        <div class="mt-2.5 border-t border-line pt-2">
          <div class="mb-1 flex items-center gap-1 text-ink-3">
            <RulerDimensionLine size={12} /> {f.kind} {f.index} · {f.type}
            <button class="btn btn-ghost ml-auto px-1 py-0" onclick={() => (element = undefined)} aria-label="Clear the picked face or edge"><X size={12} /></button>
          </div>
          <div class="num grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-[11px]">
            {#if f.diameter !== undefined}<span class="text-ink-3">diameter</span><span>Ø{fmtValue(f.diameter as number)} (R{fmtValue(f.radius as number)})</span>{/if}
            {#if f.length !== undefined}<span class="text-ink-3">length</span><span>{fmtValue(f.length as number)} mm</span>{/if}
            {#if f.arc_angle !== undefined && (f.arc_angle as number) < 359.99}<span class="text-ink-3">arc</span><span>{fmtValue(f.arc_angle as number, '°')}</span>{/if}
            {#if f.hole !== undefined}<span class="text-ink-3">is</span><span>{f.hole ? 'a hole (bore)' : 'a shaft'}</span>{/if}
            {#if f.kind === 'face' && f.type === 'plane'}<span class="text-ink-3">size</span><span>{(f.size as number[]).filter((v) => v > 1e-6).map((v) => fmtValue(v)).join(' × ')} mm</span>{/if}
            {#if f.opposite}
              {@const opp = f.opposite as { face: number; distance: number; across: 'material' | 'gap' }}
              <span class="text-ink-3">{opp.across === 'material' ? 'wall' : 'gap'}</span><span title="to face {opp.face}, the nearest parallel face facing back">{fmtValue(opp.distance)} mm</span>
            {/if}
            {#if f.kind === 'face'}<span class="text-ink-3">area</span><span>{fmtValue(f.area as number)} mm²</span>{/if}
            {#if f.center}<span class="text-ink-3">center</span><span>[{(f.center as number[]).join(', ')}]</span>{/if}
          </div>
          {#if elementSources.length}
            <div class="mt-1.5 text-[11px] text-ink-3">set by</div>
            {#each elementSources as d (d.id)}
              <button class="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-[11px] hover:bg-hover" disabled={!access.canEdit} onclick={() => editDim({ ...d, label: `${d.feature ?? d.sketch} · ${d.label}` })}>
                <span class="truncate">{d.feature ?? d.sketch} · {d.label}</span>
                <span class="ml-auto shrink-0 font-mono">{d.parameter ?? fmtValue(d.value, d.unit)}</span>
              </button>
            {/each}
          {/if}
        </div>
      {:else if element?.error}
        <p class="mt-2 text-[11px] text-ink-3">{element.error}</p>
      {/if}
      {#if featureDims.length}
        <details class="mt-2.5 border-t border-line pt-2" open>
          <summary class="mb-1 flex cursor-pointer items-center gap-1 text-ink-3"><RulerDimensionLine size={12} /> Dimensions {#if access.canEdit}<span class="ml-auto text-[10px]">click to change</span>{/if}</summary>
          {#each featureDims as [owner, list] (owner)}
            <div class="mt-1 truncate text-[10px] font-semibold tracking-wide text-ink-3 uppercase" title={owner}>{owner}</div>
            {#each list as d (d.id)}
              <button
                class={['flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-[11px]', access.canEdit && 'hover:bg-hover', dimEdit?.id === d.id && 'bg-sel text-sel-ink']}
                disabled={!access.canEdit}
                title={`${d.id} = ${d.expr}`}
                onclick={() => editDim({ ...d, label: `${d.feature ?? d.sketch} · ${d.label}` })}
              >
                <span class="truncate text-ink-2">{d.label}</span>
                <span class="num ml-auto shrink-0 font-mono">{fmtValue(d.value, d.unit)}</span>
                {#if typeof d.expr === 'string'}<span class="max-w-20 shrink-0 truncate font-mono text-[10px] text-ink-3">{d.expr}</span>{/if}
              </button>
            {/each}
          {/each}
        </details>
      {/if}

      {#if feature && access.canEdit}
        {@const current = feature.color ?? ''}
        {@const op = opacityDraft ?? feature.opacity ?? 1}
        <div class="mt-2.5 border-t border-line pt-2">
          <div class="mb-1.5 flex items-center gap-1 text-ink-3"><Eye size={12} /> Appearance <span class="ml-auto text-[10px]">display only</span></div>
          <div class="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="Color">
            {#each SWATCHES as c (c)}
              <button
                role="radio"
                aria-checked={current === c}
                aria-label={c}
                title={c}
                class={['size-5 border', current === c ? 'border-ink ring-2 ring-cta-edge ring-offset-1 ring-offset-surface' : 'border-control']}
                style="background: {c}"
                onclick={() => appearance({ color: c })}
              ></button>
            {/each}
            <label class="relative size-5 cursor-pointer border border-control" title="Pick a color" style="background: conic-gradient(#c4372f, #d6a100, #2f8a56, #4a7fc9, #7a4fc9, #c4372f)">
              <input type="color" class="absolute inset-0 cursor-pointer opacity-0" value={current || '#a9aaa2'} onchange={(e) => appearance({ color: e.currentTarget.value })} aria-label="Custom color" />
            </label>
            {#if current}<button class="btn btn-ghost ml-auto px-1 py-0 text-[11px]" onclick={() => appearance({ color: null })}>reset</button>{/if}
          </div>
          <label class="mt-2 flex items-center gap-2">
            <span class="w-12 text-ink-3">opacity</span>
            <input type="range" min="0.1" max="1" step="0.05" value={op} oninput={(e) => onOpacity(+e.currentTarget.value)} class="h-1 flex-1 accent-[var(--text)]" aria-label="Opacity" />
            <span class="num w-8 text-right font-mono text-[11px]">{Math.round(op * 100)}%</span>
          </label>
          {#if appearanceError}<p class="mt-1 text-danger">{appearanceError}</p>{/if}
          {#if session.doc.materials?.length}
            <label class="mt-2 flex items-center gap-2">
              <span class="w-12 text-ink-3">material</span>
              <select
                class="input flex-1 px-1 py-0.5 text-[11px]"
                value={feature.material ?? ''}
                onchange={async (e) => {
                  appearanceError = ''
                  try {
                    await session.run('assign_material', { names: [feature.name], material: e.currentTarget.value || null })
                  } catch (err) {
                    appearanceError = (err as Error).message
                  }
                }}
              >
                <option value="">none (plain color)</option>
                {#each session.doc.materials as m (m.name)}<option value={m.name}>{m.name}</option>{/each}
              </select>
            </label>
          {/if}
        </div>
      {/if}
    </div>
  {/if}

  {#if hover}
    <div class="num pointer-events-none absolute bottom-2 left-2 border border-line bg-surface/90 px-2 py-0.5 font-mono text-[11px] text-ink-2">
      {hoverPart ? `${hoverPart.ref}${hoverPart.value ? ` ${hoverPart.value}` : ''}` : hover.name}{hover.snap ? ` · ${SNAP_LABEL[hover.snap]}` : hover.face >= 0 ? ` · face ${hover.face}` : ''} · [{hover.point.join(', ')}]
    </div>
  {/if}

  {#if session.error}
    <div class="note danger absolute top-2 left-1/2 -translate-x-1/2 shadow-[var(--shadow-pop)]">
      {session.error}
    </div>
  {/if}
</div>

<style>
  .dim-label,
  .dim-chip {
    color: var(--view-dim);
    background: color-mix(in srgb, var(--view-bg) 88%, transparent);
    border: 1px solid color-mix(in srgb, var(--view-dim) 55%, transparent);
  }
  .dim-label.editable {
    cursor: text;
  }
  .dim-label.editable:hover,
  .dim-label.editable:focus-visible {
    color: var(--view-bg);
    background: var(--view-dim);
    outline: none;
  }
  .dim-chip {
    border-color: var(--view-dim);
  }
  .tour-caption {
    animation: caption-in 0.6s cubic-bezier(0.16, 1, 0.3, 1);
  }
  @keyframes caption-in {
    from {
      opacity: 0;
      transform: translate(-50%, 8px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .tour-caption {
      animation: none;
    }
  }
</style>
