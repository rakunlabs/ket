<script lang="ts">
  import { Circle, Pentagon, Square, X } from '@lucide/svelte'

  import type { FaceInfo } from '../engine/kernel/types'
  import { moduleOf } from '../engine/plan'
  import { type DrawFrame, type HandShape, type P2, GROUND, drawable, frameOfFace, handSteps, outlineOf, snapTo, toPlane, toWorld } from '../lib/hand-draw'
  import type { Scene3D } from '../lib/scene'
  import type { Session } from '../lib/session.svelte'

  let { session, scene, onclose }: { session: Session; scene: Scene3D; onclose: () => void } = $props()

  const KINDS = [
    { id: 'rect', label: 'Rectangle', icon: Square },
    { id: 'circle', label: 'Circle', icon: Circle },
    { id: 'polygon', label: 'Polygon', icon: Pentagon },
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

  function clear() {
    turn++
    frame = undefined
    shape = undefined
    cursor = undefined
    closed = false
    dragging = false
    error = ''
  }
  function setKind(k: HandShape['kind']) {
    kind = k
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
    const hit = scene.pick(e.clientX, e.clientY)
    if (!hit) frame = GROUND
    else {
      try {
        const { faces } = (await session.run('list_faces', { name: hit.name, limit: 100_000 })) as { faces: FaceInfo[] }
        if (mine !== turn) return
        const face = faces.find((f) => f.index === hit.face)
        if (face?.type !== 'plane' || !face.normal) throw new Error('Draw on a flat face, or on the ground beside the model.')
        frame = frameOfFace(hit.name, face, hit.point)
      } catch (err) {
        if (mine !== turn) return
        dragging = false
        error = (err as Error).message
        return
      }
    }
    const p = at(e)
    if (!p) return clear()
    shape = kind === 'rect' ? { kind, a: p, b: p } : kind === 'circle' ? { kind, c: p, r: 0 } : { kind, points: [p] }
    // The button went up while the face was looked up.
    if (!dragging && kind !== 'polygon') clear()
  }

  export function move(e: PointerEvent) {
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
    if (shape && shape.kind !== 'polygon') {
      if (drawable(shape)) closed = true
      else clear()
    }
  }

  export function key(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      if (shape) clear()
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

  async function make(op: 'body' | 'add' | 'cut') {
    if (!frame || !drawable(shape)) return
    busy = true
    error = ''
    try {
      const doc = session.doc
      const taken = new Set([...doc.features.map((f) => f.name), ...doc.sketches.map((s) => s.name)])
      const module = session.module ?? (frame.on ? moduleOf(doc.plan, frame.on.body) : undefined)
      await session.run('batch', { steps: handSteps(frame, shape, op, height, taken, module ? `${module}_` : '') })
      clear()
    } catch (e) {
      error = (e as Error).message
    } finally {
      busy = false
    }
  }

  const preview = $derived.by(() => {
    void view
    if (!frame || !shape) return undefined
    const flat = shape.kind === 'polygon' && !closed && cursor ? [...shape.points, cursor] : outlineOf(shape)
    const line = (up: number) => flat.map((p) => scene.projectVisible(toWorld(frame!, p, up))).filter((p) => !!p).map((p) => `${p.x},${p.y}`).join(' ')
    return { base: line(0), top: closed ? line(height) : '' }
  })
  const size = $derived(shape?.kind === 'rect' ? [Math.abs(shape.b[0] - shape.a[0]), Math.abs(shape.b[1] - shape.a[1])] : shape?.kind === 'circle' ? [shape.r * 2] : [])
</script>

{#if preview}
  <svg class="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
    {#if preview.top}<polygon points={preview.top} fill="none" stroke="var(--view-axis)" stroke-width="1.5" stroke-dasharray="4 3" />{/if}
    <polygon points={preview.base} fill="var(--view-axis)" fill-opacity="0.18" stroke="var(--view-axis)" stroke-width="2" stroke-linejoin="round" />
  </svg>
{/if}

<div class="pop corners absolute top-12 left-1/2 z-10 w-80 -translate-x-1/2 p-2 text-xs" role="group" aria-label="Draw by hand">
  <div class="flex items-center gap-1">
    <div class="flex border border-line" role="radiogroup" aria-label="Shape">
      {#each KINDS as k (k.id)}
        {@const Icon = k.icon}
        <button role="radio" aria-checked={kind === k.id} class={['flex items-center gap-1 px-2 py-1', kind === k.id ? 'bg-sel text-sel-ink' : 'text-ink-2 hover:bg-hover']} onclick={() => setKind(k.id)}><Icon size={13} />{k.label}</button>
      {/each}
    </div>
    <button class="btn btn-ghost ml-auto px-1" aria-label="Close" onclick={onclose}><X size={13} /></button>
  </div>
  {#if closed && shape}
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
