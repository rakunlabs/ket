<script lang="ts">
  import { Circle, Pentagon, PenLine, Square, Undo2, X } from '@lucide/svelte'

  import type { FaceInfo } from '../engine/kernel/types'
  import { moduleOf } from '../engine/plan'
  import type { Mark } from '../engine/marks'
  import type { V3 } from '../engine/vec3'
  import { endsMeet, fitStroke, thin } from '../lib/pen'
  import { toasts } from '../lib/toasts'
  import { type DrawFrame, type HandShape, type P2, GROUND, drawable, frameOfFace, handSteps, outlineOf, snapTo, toPlane, toWorld, tubeSteps, uprightAt } from '../lib/hand-draw'
  import type { Scene3D } from '../lib/scene'
  import type { Session } from '../lib/session.svelte'

  let { session, scene, onclose }: { session: Session; scene: Scene3D; onclose: () => void } = $props()

  const KINDS = [
    { id: 'rect', label: 'Rectangle', icon: Square },
    { id: 'circle', label: 'Circle', icon: Circle },
    { id: 'polygon', label: 'Polygon', icon: Pentagon },
    { id: 'path', label: 'Pen', icon: PenLine },
  ] as const
  let kind = $state<HandShape['kind']>('rect')
  let frame = $state.raw<DrawFrame>()
  let shape = $state.raw<HandShape>()
  let cursor = $state.raw<P2>()
  let closed = $state(false)
  let height = $state(5)
  let busy = $state(false)
  let error = $state('')
  let view = $state('')
  let dragging = false
  /** Counts clicks, so a face that answers late does not start a second drawing. */
  let turn = 0

  // ── Pen: freehand strokes, cleaned to lines and arcs ──
  interface Stroke {
    frame: DrawFrame
    /** As drawn, plane coordinates. */
    raw: P2[]
    closed: boolean
    /** Millimetres one screen pixel spans there. */
    px: number
    /** The body it starts on, and whether each end lies on it. */
    body?: string
    ends: [boolean, boolean]
  }
  let strokes = $state.raw<Stroke[]>([])
  /** The pointer's way while the button is down; the plane may still be on its way. */
  let trail = $state.raw<{ x: number; y: number }[]>([])
  let upright = $state(false)
  let smoothing = $state(4)
  let thick = $state(8)
  let wish = $state('')
  const one = $derived(strokes.length === 1 ? strokes[0] : undefined)
  const fit = (s: Stroke, round = false) => fitStroke(s.raw, s.px * smoothing, s.closed, round)
  const fitted = $derived(strokes.map((s) => ({ s, points: outlineOf({ kind: 'path', segs: fit(s, !s.closed), closed: s.closed }).map((p) => toWorld(s.frame, p)) })))

  async function planeAt(x: number, y: number): Promise<{ frame: DrawFrame; body?: string }> {
    const hit = scene.pick(x, y)
    if (upright) {
      const at = hit?.point ?? scene.onPlane(x, y, GROUND.origin, GROUND.normal)
      if (!at) throw new Error('Start on the model or on the ground.')
      const look = scene.lookDirection()
      if (Math.hypot(look[0], look[1]) < 0.25) throw new Error('You look straight down at the upright plane; turn the view to the side.')
      return { frame: uprightAt(at, look), body: hit?.name }
    }
    if (!hit) return { frame: GROUND }
    const { faces } = (await session.run('list_faces', { name: hit.name, limit: 100_000 })) as { faces: FaceInfo[] }
    const face = faces.find((f) => f.index === hit.face)
    if (face?.type !== 'plane' || !face.normal) throw new Error(kind === 'path' ? 'This face is not flat: choose Upright, or start on a flat face or the ground.' : 'Draw on a flat face, or on the ground beside the model.')
    return { frame: frameOfFace(hit.name, face, hit.point), body: hit.name }
  }

  let plane: ReturnType<typeof planeAt> | undefined
  function penDown(e: PointerEvent) {
    turn++
    dragging = true
    error = ''
    trail = [{ x: e.clientX, y: e.clientY }]
    plane = planeAt(e.clientX, e.clientY)
    // Shown when the stroke ends.
    plane.catch(() => {})
  }
  async function penUp() {
    const way = trail
    const mine = turn
    try {
      const { frame: f, body } = await plane!
      if (mine !== turn) return
      const px = scene.worldPerPixel(toWorld(f, [0, 0]), 1)
      const world = way.map((p) => scene.onPlane(p.x, p.y, f.origin, f.normal))
      if (world.some((p) => !p)) throw new Error('The stroke leaves the plane it is on; draw lower, or turn the view.')
      const raw = (world as V3[]).map((p) => toPlane(f, p))
      const last = way[way.length - 1]
      const end = scene.pick(last.x, last.y)
      const tail = world[world.length - 1] as V3
      const touches = !!end && end.name === body && Math.hypot(...end.point.map((v, i) => v - tail[i])) < px * 25
      const s: Stroke = { frame: f, raw, closed: endsMeet(raw, px * 14), px, body, ends: [!!body, touches] }
      if (!fit(s).length) return
      strokes = [...strokes, s]
    } catch (err) {
      if (mine === turn) error = (err as Error).message
    } finally {
      if (mine === turn) trail = []
    }
  }

  const names = () => new Set([...session.doc.features.map((f) => f.name), ...session.doc.sketches.map((s) => s.name)])
  const prefixFor = (body?: string) => {
    const module = session.module ?? (body ? moduleOf(session.doc.plan, body) : undefined)
    return module ? `${module}_` : ''
  }
  async function apply(steps: () => { cmd: string; args: Record<string, unknown> }[]) {
    busy = true
    error = ''
    try {
      await session.run('batch', { steps: steps() })
      clear()
    } catch (e) {
      error = (e as Error).message
    } finally {
      busy = false
    }
  }
  const makeTube = (s: Stroke, join: boolean) => apply(() => tubeSteps(s.frame, fit(s, true), thick, names(), prefixFor(s.body), join && s.body ? { body: s.body, ends: s.ends } : undefined))
  const makeSolid = (s: Stroke, op: 'body' | 'add' | 'cut') => apply(() => handSteps(s.frame, { kind: 'path', segs: fit(s), closed: true }, op, height, names(), prefixFor(s.body)))

  function sendToAgent() {
    const text = wish.trim()
    if (!text || !strokes.length) return
    const seen = fitted.map(({ s, points }) => ({ closed: s.closed, points: points.map((p) => scene.projectVisible(p)).filter((p) => !!p) }))
    // What the strokes run over: the model under their starts, middles and ends.
    const hits = seen.flatMap(({ points: p }) => (p.length ? [p[0], p[p.length >> 1], p[p.length - 1]] : []).flatMap((q) => scene.markHits([q])))
    const mark: Mark = {
      id: (session.marks.at(-1)?.id ?? 0) + 1,
      kind: 'drawing',
      text,
      hits: hits.filter((h, i) => hits.findIndex((o) => o.name === h.name && o.face === h.face && o.edge === h.edge) === i).slice(0, 6),
      strokes: fitted.map(({ s, points }) => ({ points: thin(points), closed: s.closed, on: s.frame.upright ? `on an upright ${s.frame.upright.plane} plane${s.body ? ` from ${s.body}` : ''}` : s.frame.on ? `on a face of ${s.frame.on.body}` : 'on the ground' })),
      direction: scene.lookDirection(),
      revision: session.head,
      at: new Date().toISOString(),
      image: scene.markPicture([], 1280, seen),
    }
    session.marks = [...session.marks, mark].slice(-5)
    clear()
    onclose()
    toasts.show('Sent. Tell your agent to look at your drawing; it sees the lines in 3D, the picture and your words.')
  }

  function clear() {
    turn++
    strokes = []
    trail = []
    wish = ''
    frame = undefined
    shape = undefined
    cursor = undefined
    closed = false
    dragging = false
    error = ''
  }
  function setKind(k: HandShape['kind']) {
    kind = k
    upright = false
    clear()
  }

  /** The viewport calls it on every drawn frame: the preview follows the camera. */
  export function follow() {
    const k = scene.viewKey()
    if (k !== view) view = k
  }

  function at(e: PointerEvent): P2 | undefined {
    const p = frame && scene.onPlane(e.clientX, e.clientY, frame.origin, frame.normal)
    return p ? snapTo(toPlane(frame!, p), e.altKey ? 0.1 : 1) : undefined
  }

  export async function down(e: PointerEvent) {
    if (e.button !== 0 || busy) return
    if (kind === 'path') return penDown(e)
    if (closed) clear()
    if (kind === 'polygon' && shape?.kind === 'polygon') {
      const p = at(e)
      if (!p) return
      const [first] = shape.points
      if (shape.points.length >= 3 && Math.hypot(p[0] - first[0], p[1] - first[1]) < 1.5) closed = true
      else shape = { kind: 'polygon', points: [...shape.points, p] }
      return
    }
    const mine = ++turn
    dragging = true
    error = ''
    try {
      const found = await planeAt(e.clientX, e.clientY)
      if (mine !== turn) return
      frame = found.frame
    } catch (err) {
      if (mine !== turn) return
      dragging = false
      error = (err as Error).message
      return
    }
    const p = at(e)
    if (!p) return clear()
    shape = kind === 'rect' ? { kind, a: p, b: p } : kind === 'circle' ? { kind, c: p, r: 0 } : { kind, points: [p] }
    // The button went up while the face was looked up.
    if (!dragging && kind !== 'polygon') clear()
  }

  export function move(e: PointerEvent) {
    if (kind === 'path') {
      const last = trail[trail.length - 1]
      if (dragging && last && Math.hypot(e.clientX - last.x, e.clientY - last.y) > 1.5) trail = [...trail, { x: e.clientX, y: e.clientY }]
      return
    }
    if (!shape || closed) return
    const p = at(e)
    if (!p) return
    cursor = p
    if (!dragging) return
    if (shape.kind === 'rect') shape = { ...shape, b: p }
    else if (shape.kind === 'circle') shape = { ...shape, r: snapTo([Math.hypot(p[0] - shape.c[0], p[1] - shape.c[1]), 0], e.altKey ? 0.1 : 0.5)[0] }
  }

  export function up() {
    if (!dragging) return
    dragging = false
    if (kind === 'path') return void penUp()
    if (shape && shape.kind !== 'polygon') {
      if (drawable(shape)) closed = true
      else clear()
    }
  }

  export function key(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      if (shape || strokes.length || trail.length) clear()
      else onclose()
      return true
    }
    if (e.key === 'Enter' && drawable(shape)) {
      closed = true
      return true
    }
    return false
  }

  function resize(which: 'w' | 'h' | 'r', v: number) {
    if (!(v > 0) || !shape) return
    if (shape.kind === 'circle') shape = { ...shape, r: v / 2 }
    else if (shape.kind === 'rect') {
      const i = which === 'w' ? 0 : 1
      const mid = (shape.a[i] + shape.b[i]) / 2
      const a: P2 = [...shape.a]
      const b: P2 = [...shape.b]
      a[i] = mid - v / 2
      b[i] = mid + v / 2
      shape = { ...shape, a, b }
    }
  }

  function make(op: 'body' | 'add' | 'cut') {
    const [f, s] = [frame, shape]
    if (f && drawable(s)) void apply(() => handSteps(f, s, op, height, names(), prefixFor(f.on?.body)))
  }

  const preview = $derived.by(() => {
    void view
    if (!frame || !shape) return undefined
    const flat = shape.kind === 'polygon' && !closed && cursor ? [...shape.points, cursor] : outlineOf(shape)
    const line = (up: number) => flat.map((p) => scene.projectVisible(toWorld(frame!, p, up))).filter((p) => !!p).map((p) => `${p.x},${p.y}`).join(' ')
    return { base: line(0), top: closed ? line(height) : '' }
  })
  const inked = $derived.by(() => {
    void view
    return fitted.map(({ s, points }) => ({ closed: s.closed, line: points.map((p) => scene.projectVisible(p)).filter((p) => !!p).map((p) => `${p.x},${p.y}`).join(' '), width: s.closed ? 0 : thick / scene.worldPerPixel(points[0] ?? [0, 0, 0], 1) }))
  })
  let overlay = $state<SVGSVGElement>()
  const trailLine = $derived.by(() => {
    const r = overlay?.getBoundingClientRect()
    return r ? trail.map((p) => `${p.x - r.left},${p.y - r.top}`).join(' ') : ''
  })
  const size = $derived(shape?.kind === 'rect' ? [Math.abs(shape.b[0] - shape.a[0]), Math.abs(shape.b[1] - shape.a[1])] : shape?.kind === 'circle' ? [shape.r * 2] : [])
</script>

{#if preview}
  <svg class="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
    {#if preview.top}<polygon points={preview.top} fill="none" stroke="var(--view-axis)" stroke-width="1.5" stroke-dasharray="4 3" />{/if}
    <polygon points={preview.base} fill="var(--view-axis)" fill-opacity="0.18" stroke="var(--view-axis)" stroke-width="2" stroke-linejoin="round" />
  </svg>
{/if}

{#if kind === 'path'}
  <svg bind:this={overlay} class="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true" stroke-linejoin="round" stroke-linecap="round">
    {#each inked as s, i (i)}
      {#if s.closed}<polygon points={s.line} fill="var(--view-axis)" fill-opacity="0.18" stroke="var(--view-axis)" stroke-width="2.5" />
      {:else}
        {#if strokes.length === 1}<polyline points={s.line} fill="none" stroke="var(--view-axis)" stroke-opacity="0.18" stroke-width={s.width} />{/if}
        <polyline points={s.line} fill="none" stroke="var(--view-axis)" stroke-width="2.5" />
      {/if}
    {/each}
    {#if trailLine}<polyline points={trailLine} fill="none" stroke="var(--danger)" stroke-width="2" />{/if}
  </svg>
{/if}

<div class="pop corners absolute top-12 left-1/2 z-10 w-96 -translate-x-1/2 p-2 text-xs" role="group" aria-label="Draw by hand">
  <div class="flex items-center gap-1">
    <div class="flex border border-line" role="radiogroup" aria-label="Shape">
      {#each KINDS as k (k.id)}
        {@const Icon = k.icon}
        <button role="radio" aria-checked={kind === k.id} class={['flex items-center gap-1 px-2 py-1', kind === k.id ? 'bg-sel text-sel-ink' : 'text-ink-2 hover:bg-hover']} onclick={() => setKind(k.id)}><Icon size={13} />{k.label}</button>
      {/each}
    </div>
    <button class="btn btn-ghost ml-auto px-1" aria-label="Close" onclick={onclose}><X size={13} /></button>
  </div>
  {#if kind === 'path'}
    <div class="mt-2 flex flex-wrap items-center gap-2">
      <div class="flex border border-line" role="radiogroup" aria-label="Where the pen draws">
        <button role="radio" aria-checked={!upright} class={['px-2 py-0.5', !upright ? 'bg-sel text-sel-ink' : 'text-ink-2 hover:bg-hover']} title="On the flat face or the ground where the stroke starts" onclick={() => (upright = false)}>On the face</button>
        <button role="radio" aria-checked={upright} class={['px-2 py-0.5', upright ? 'bg-sel text-sel-ink' : 'text-ink-2 hover:bg-hover']} title="On an upright plane through the start: a handle, a hook, an arch" onclick={() => (upright = true)}>Upright</button>
      </div>
      <label class="flex items-center gap-1 text-ink-2">smooth <input type="range" class="w-20" min="1.5" max="12" step="0.5" bind:value={smoothing} /></label>
      {#if strokes.length}<button class="btn btn-ghost ml-auto px-1" aria-label="Take back the last stroke" title="Take back the last stroke" onclick={() => (strokes = strokes.slice(0, -1))}><Undo2 size={13} /></button>{/if}
    </div>
    {#if !strokes.length}
      <p class="mt-1.5 text-ink-2">Draw with the button held down. An open line can become a tube, a closed one a body; or send your lines to the agent.</p>
    {:else}
      {#if one}
        <div class="num mt-2 flex flex-wrap items-center gap-1">
          <label class="mr-1 flex items-center gap-1"><input type="checkbox" checked={one.closed} onchange={(e) => (strokes = [{ ...one!, closed: e.currentTarget.checked }])} /> closed</label>
          {#if one.closed}
            <label class="flex items-center gap-1">{one.frame.upright ? 'thickness' : 'height'} <input class="input w-14 px-1 py-0.5" type="number" min="0.1" step="0.5" bind:value={height} /> mm</label>
            <span class="ml-auto flex gap-1">
              {#if one.frame.on}
                <button class="btn px-2 py-0.5" disabled={busy || !(height > 0)} onclick={() => makeSolid(one!, 'cut')}>Cut</button>
                <button class="btn px-2 py-0.5" disabled={busy || !(height > 0)} onclick={() => makeSolid(one!, 'add')}>Add</button>
              {/if}
              <button class="btn btn-primary px-2 py-0.5" disabled={busy || !(height > 0)} onclick={() => makeSolid(one!, 'body')}>New body</button>
            </span>
          {:else}
            <label class="flex items-center gap-1">diameter <input class="input w-14 px-1 py-0.5" type="number" min="0.1" step="0.5" bind:value={thick} /> mm</label>
            <span class="ml-auto flex gap-1">
              {#if one.body}<button class="btn px-2 py-0.5" disabled={busy || !(thick > 0)} title="Join the tube to {one.body}" onclick={() => makeTube(one!, true)}>Add</button>{/if}
              <button class="btn btn-primary px-2 py-0.5" disabled={busy || !(thick > 0)} onclick={() => makeTube(one!, false)}>New tube</button>
            </span>
          {/if}
        </div>
      {/if}
      <form
        class="mt-2 flex gap-1 border-t border-line pt-2"
        onsubmit={(e) => {
          e.preventDefault()
          sendToAgent()
        }}
      >
        <input class="input min-w-0 flex-1 px-1.5 py-0.5" bind:value={wish} placeholder="What do your lines mean?" aria-label="What your lines mean" />
        <button class="btn px-2 py-0.5" disabled={!wish.trim()}>Send to agent</button>
      </form>
    {/if}
  {:else if closed && shape}
    <div class="num mt-2 flex flex-wrap items-center gap-2">
      {#if shape.kind === 'rect'}
        <label class="flex items-center gap-1">width <input class="input w-16 px-1 py-0.5" type="number" min="0.1" step="0.5" value={size[0]} onchange={(e) => resize('w', +e.currentTarget.value)} /></label>
        <label class="flex items-center gap-1">depth <input class="input w-16 px-1 py-0.5" type="number" min="0.1" step="0.5" value={size[1]} onchange={(e) => resize('h', +e.currentTarget.value)} /></label>
      {:else if shape.kind === 'circle'}
        <label class="flex items-center gap-1">diameter <input class="input w-16 px-1 py-0.5" type="number" min="0.1" step="0.5" value={size[0]} onchange={(e) => resize('r', +e.currentTarget.value)} /></label>
      {/if}
      <label class="flex items-center gap-1">height <input class="input w-16 px-1 py-0.5" type="number" min="0.1" step="0.5" bind:value={height} /></label>
      <span class="text-ink-3">mm</span>
    </div>
    <div class="mt-2 flex justify-end gap-1">
      {#if frame?.on}
        <button class="btn px-2 py-0.5" disabled={busy || !(height > 0)} onclick={() => make('cut')}>Cut</button>
        <button class="btn px-2 py-0.5" disabled={busy || !(height > 0)} onclick={() => make('add')}>Add to {frame.on.body}</button>
      {/if}
      <button class="btn btn-primary px-2 py-0.5" disabled={busy || !(height > 0)} onclick={() => make('body')}>New body</button>
    </div>
  {:else if size.length}
    <p class="num mt-1.5 font-mono text-ink-2">{size.map((v) => Math.round(v * 100) / 100).join(' × ')} mm</p>
  {:else}
    <p class="mt-1.5 text-ink-2">{kind === 'polygon' ? 'Click the corners; click the first one or press Enter to close it.' : 'Drag on a flat face or on the ground.'} Alt: 0.1 mm steps.</p>
  {/if}
  {#if error}<p class="mt-1.5 text-danger">{error}</p>{/if}
</div>
