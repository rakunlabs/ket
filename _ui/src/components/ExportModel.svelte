<script lang="ts">
  import { Download, FolderPlus, X } from '@lucide/svelte'

  import { projectAccess } from '../lib/access.svelte'
  import type { Session } from '../lib/session.svelte'
  import { toasts } from '../lib/toasts'

  let { session, name }: { session: Session; name: string } = $props()
  const access = projectAccess()

  type Format = 'step' | 'stl' | '3mf' | 'glb'
  const FORMATS: { id: Format; label: string; title: string }[] = [
    { id: '3mf', label: '3MF', title: 'One file, one named object per body with its color: multi-material printing' },
    { id: 'stl', label: 'STL', title: 'Plain triangle mesh for any slicer' },
    { id: 'step', label: 'STEP', title: 'Solid model for other CAD tools' },
    { id: 'glb', label: 'GLB', title: 'Game asset (glTF) for Unity, Unreal, Godot, three.js, Blender: materials, colliders, LODs, motion' },
  ]
  type Engine = 'unity' | 'unreal' | 'godot'
  let engine = $state<Engine>('unity')
  let budget = $state<number | undefined>(undefined)
  let lods = $state(false)
  let animate = $state(false)
  let bevel = $state(false)
  let bakeMaps = $state(false)
  const hasMotion = $derived(!!session.doc.motion || session.doc.features.some((f) => f.type === 'gear'))
  const gameArgs = $derived({ naming: engine, ...(budget ? { max_triangles: budget } : {}), ...(lods ? { lods: [0.5, 0.2] } : {}), ...(animate ? { animate: 4 } : {}), ...(bevel ? { bevel: 2 } : {}), ...(bakeMaps && budget ? { bake: 1024 } : {}) })

  let open = $state(false)
  let format = $state<Format>('3mf')
  let separate = $state(false)
  let busy = $state(false)
  // Unchecked bodies, so bodies added later start checked.
  let off = $state<string[]>([])

  const bodies = $derived(session.build?.bodies ?? [])
  const chosen = $derived(bodies.filter((b) => !off.includes(b)))
  const groups = $derived(session.doc.groups ?? [])
  const isPart = (b: string) => b === 'board' || b.startsWith('part_')
  const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))
  const activeGroup = $derived(groups.find((g) => sameSet(g.bodies, chosen)))

  function pickGroup(g: { bodies: string[] }) {
    off = bodies.filter((b) => !g.bodies.includes(b))
  }

  async function saveGroup() {
    const n = prompt('Group name (letters, digits and _), e.g. top_print:', activeGroup?.name ?? '')
    if (!n) return
    try {
      await session.run('set_group', { name: n, bodies: chosen })
      toasts.show(`Group ${n} saved: ${chosen.join(', ')}.`)
    } catch (e) {
      toasts.show((e as Error).message, 'error')
    }
  }

  async function deleteGroup(name: string) {
    if (!confirm(`Delete group ${name}? The bodies stay.`)) return
    try {
      await session.run('delete_groups', { names: [name] })
    } catch (e) {
      toasts.show((e as Error).message, 'error')
    }
  }

  function toggle(b: string) {
    off = off.includes(b) ? off.filter((x) => x !== b) : [...off, b]
  }

  function pick(which: 'all' | 'none' | 'printed' | 'selected') {
    if (which === 'all') off = []
    else if (which === 'none') off = [...bodies]
    else if (which === 'printed') off = bodies.filter(isPart)
    else if (session.selected && bodies.includes(session.selected)) off = bodies.filter((b) => b !== session.selected)
  }

  async function download() {
    if (!chosen.length) return
    busy = true
    try {
      const out = (names: string[], filename: string) => (format === 'glb' ? session.run('export_game', { names, filename, ...gameArgs }) : session.run('export', { format, names, filename }))
      if (separate && chosen.length > 1) {
        for (const b of chosen) await out([b], `${name}-${b}.${format}`)
      } else {
        const suffix = activeGroup ? `-${activeGroup.name}` : chosen.length === bodies.length ? '' : chosen.length === 1 ? `-${chosen[0]}` : '-selection'
        await out(chosen, `${name}${suffix}.${format}`)
      }
      toasts.show(`${format.toUpperCase()} ${separate && chosen.length > 1 ? `files (${chosen.length})` : 'file'} downloaded.`)
      open = false
    } catch (e) {
      toasts.show((e as Error).message, 'error')
    } finally {
      busy = false
    }
  }
</script>

<div class="relative">
  <button class={['btn', open && 'on']} aria-expanded={open} onclick={() => (open = !open)}><Download size={14} /> Export</button>
  {#if open}
    <div class="pop absolute right-0 top-full z-30 mt-1 w-80 space-y-3 bg-surface p-3">
      <div class="flex items-start gap-2">
        <p class="min-w-0 flex-1 text-xs text-ink-2">{format === 'glb' ? 'A game asset: one node per body, materials and textures, convex colliders, moving parts pivoted on their joints.' : 'Choose the bodies to download. 3MF keeps them as separate objects in one file, ready to give each its own filament.'}</p>
        <button class="btn btn-ghost px-1" aria-label="Close" onclick={() => (open = false)}><X size={14} /></button>
      </div>
      <div class="seg w-full" role="radiogroup" aria-label="Format">
        {#each FORMATS as f (f.id)}
          <button role="radio" class="flex-1" aria-checked={format === f.id} title={f.title} onclick={() => (format = f.id)}>{f.label}</button>
        {/each}
      </div>
      {#if format === 'glb'}
        <div class="space-y-1.5 text-xs">
          <div class="seg w-full" role="radiogroup" aria-label="Game engine">
            {#each ['unity', 'unreal', 'godot'] as const as e (e)}
              <button role="radio" class="flex-1 capitalize" aria-checked={engine === e} title="Names colliders the way this engine picks them up" onclick={() => (engine = e)}>{e}</button>
            {/each}
          </div>
          <label class="flex items-center gap-2">
            <span class="flex-1">Triangles per body</span>
            <input class="input w-24 py-0.5 text-xs" type="number" min="12" step="100" placeholder="full detail" bind:value={budget} />
          </label>
          <label class="flex items-center gap-2"><input type="checkbox" bind:checked={lods} /> Add LODs (50%, 20%)</label>
          <label class="flex items-center gap-2" title="Round every sharp edge 2 mm so edges catch the light"><input type="checkbox" bind:checked={bevel} /> Soften edges (2 mm bevel)</label>
          <label class="flex items-center gap-2" title="Normal map and ambient occlusion from the full model onto the reduced mesh (1024 px); slower"><input type="checkbox" bind:checked={bakeMaps} disabled={!budget} /> Bake detail to textures {budget ? '' : '(set triangles first)'}</label>
          {#if hasMotion}
            <label class="flex items-center gap-2"><input type="checkbox" bind:checked={animate} /> Bake the motion (4 s loop)</label>
          {/if}
        </div>
      {/if}
      {#if groups.length}
        <div class="space-y-1">
          <p class="text-xs text-ink-3">Groups</p>
          <div class="flex flex-wrap gap-1">
            {#each groups as g (g.name)}
              <span class={['flex items-center border text-xs', activeGroup?.name === g.name ? 'border-ink bg-sel text-sel-ink' : 'border-line-strong']}>
                <button class="px-1.5 py-0.5" title={`${g.bodies.join(', ')}${g.note ? ` · ${g.note}` : ''}`} onclick={() => pickGroup(g)}>{g.name} <span class="text-ink-3">{g.bodies.length}</span></button>
                {#if access.canEdit}
                  <button class="px-1 py-0.5 text-ink-3 hover:text-danger" aria-label={`Delete group ${g.name}`} onclick={() => deleteGroup(g.name)}><X size={11} /></button>
                {/if}
              </span>
            {/each}
          </div>
        </div>
      {/if}
      <div class="flex flex-wrap gap-1 text-xs">
        <button class="btn py-0.5 text-xs" onclick={() => pick('all')}>All</button>
        <button class="btn py-0.5 text-xs" onclick={() => pick('none')}>None</button>
        <button class="btn py-0.5 text-xs" title="Leave out the board and its parts" onclick={() => pick('printed')}>No board parts</button>
        {#if session.selected && bodies.includes(session.selected)}
          <button class="btn py-0.5 text-xs" onclick={() => pick('selected')}>Only {session.selected}</button>
        {/if}
      </div>
      {#if bodies.length}
        <ul class="max-h-72 divide-y divide-line overflow-y-auto border border-line">
          {#each bodies as b (b)}
            <li>
              <label class="flex items-center gap-2 px-2 py-1 text-xs hover:bg-hover">
                <input type="checkbox" checked={!off.includes(b)} onchange={() => toggle(b)} />
                <span class={['min-w-0 flex-1 truncate font-mono', isPart(b) && 'text-ink-2']}>{b}</span>
              </label>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="text-xs text-ink-3">No bodies to export yet.</p>
      {/if}
      <div class="flex items-center gap-2 text-xs">
        <label class="flex flex-1 items-center gap-2">
          <input type="checkbox" bind:checked={separate} />
          One file per body
        </label>
        {#if access.canEdit && chosen.length && !activeGroup}
          <button class="btn py-0.5 text-xs" title="Save the checked bodies as a group to export together later" onclick={saveGroup}><FolderPlus size={12} /> Save as group</button>
        {/if}
      </div>
      <button class="btn btn-primary w-full" disabled={busy || !chosen.length || !session.ready || session.building} onclick={download}>
        <Download size={14} /> {busy ? 'Exporting…' : `Download ${chosen.length} ${chosen.length === 1 ? 'body' : 'bodies'} as ${format.toUpperCase()}`}
      </button>
    </div>
  {/if}
</div>
