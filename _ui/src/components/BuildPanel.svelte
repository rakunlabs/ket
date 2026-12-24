<script lang="ts">
  import { Download, FileText, Hammer, Printer, X } from '@lucide/svelte'
  import { onDestroy, untrack } from 'svelte'

  import { projectAccess } from '../lib/access.svelte'
  import type { Session } from '../lib/session.svelte'
  import { toasts } from '../lib/toasts'
  import { DEFAULT_PRINTER, PRINTERS, type PrintPlan } from '../engine/print-plan'

  let { session, name, onclose }: { session: Session; name: string; onclose: () => void } = $props()
  const access = projectAccess()

  interface Build {
    buy: { item: string; count: number }[]
    hardware: string[]
    make: string[]
    tools: string[]
    steps: { step: number; title: string; text?: string; adds: string[]; hardware?: string[]; view?: string }[]
    problems: string[]
  }
  type Plan = Omit<PrintPlan, 'placements'> & { parts: (PrintPlan['placements'][number] & { support?: string })[]; too_big?: { item: string; size: number[]; fix: string }[] }

  let build = $state<Build>()
  let plan = $state<Plan>()
  let planError = $state('')
  let error = $state('')
  let busy = $state('')
  let step = $state<number>()

  // Read again after every build: the lists follow the design.
  $effect(() => {
    if (!session.build) return
    let stale = false
    void session
      .run('get_build', {})
      .then((r) => {
        if (stale) return
        build = r as Build
        error = ''
        if (step !== undefined) untrack(() => showStep(Math.min(step!, build!.steps.length - 1)))
      })
      .catch((e) => !stale && (error = (e as Error).message))
    void session
      .run('plan_print', {})
      .then((r) => {
        if (stale) return
        plan = r as Plan
        planError = ''
        if (untrack(() => session.printView)) showBed()
      })
      .catch((e) => {
        if (stale) return
        plan = undefined
        planError = (e as Error).message
        session.printView = undefined
      })
    return () => {
      stale = true
    }
  })
  onDestroy(() => {
    session.printView = undefined
    session.stepView = undefined
  })

  const printer = $derived(session.doc.build?.bed ? 'custom' : (session.doc.build?.printer ?? DEFAULT_PRINTER))
  async function act(label: string, fn: () => Promise<unknown>, done?: string) {
    busy = label
    try {
      await fn()
      if (done) toasts.show(done)
    } catch (e) {
      toasts.show((e as Error).message, 'error')
    } finally {
      busy = ''
    }
  }
  function showBed() {
    if (!plan) return
    session.stepView = undefined
    step = undefined
    // Plates count from 1 for people.
    session.printView = { bed: plan.bed, plates: plan.plates, too_big: [], placements: plan.parts.map((p) => ({ ...p, plate: p.plate - 1 })) }
  }
  function showStep(i: number | undefined) {
    if (i === undefined || i < 0 || !build?.steps[i]) {
      step = undefined
      session.stepView = undefined
      return
    }
    session.printView = undefined
    step = i
    const present = build.steps.slice(0, i + 1).flatMap((s) => s.adds)
    session.stepView = { present, adds: build.steps[i].adds, view: build.steps[i].view }
  }
</script>

<aside class="flex w-80 shrink-0 flex-col border-l border-line-strong bg-surface" aria-label="Build">
  <div class="flex h-10 shrink-0 items-center gap-1.5 border-b border-line-strong bg-surface-2 px-2">
    <Hammer size={15} class="text-ink-2" />
    <span class="font-medium">Build</span>
    <button class="btn btn-ghost ml-auto px-1.5" aria-label="Close the build panel" onclick={onclose}><X size={14} /></button>
  </div>
  <div class="min-h-0 flex-1 overflow-y-auto pb-4 text-xs">
    {#if error}<p class="note danger m-2">{error}</p>{/if}

    <div class="panel-title flex items-center gap-1.5"><Printer size={12} /> 3D print</div>
    <div class="space-y-2 px-3">
      <label class="flex items-center gap-2">
        <span class="text-ink-2">Printer</span>
        <select class="input min-w-0 flex-1 py-0.5 text-xs" value={printer} disabled={!access.canEdit || !!busy} onchange={(e) => { const p = e.currentTarget.value; if (p !== 'custom') void act('printer', () => session.run('set_printer', { printer: p })) }}>
          {#if printer === 'custom'}<option value="custom">{session.doc.build?.bed?.join(' × ')} mm</option>{/if}
          {#each Object.entries(PRINTERS) as [p, bed] (p)}<option value={p}>{p} ({bed[0]} × {bed[1]})</option>{/each}
        </select>
      </label>
      {#if plan}
        <p class="text-ink-2">{plan.parts.length} part{plan.parts.length === 1 ? '' : 's'} on {plan.plates} plate{plan.plates === 1 ? '' : 's'}</p>
        {#each plan.too_big ?? [] as t (t.item)}<p class="note danger">{t.item} ({t.size.join(' × ')} mm) is too big for this printer. Split it or choose a larger one.</p>{/each}
        {#each plan.parts.filter((p) => p.support) as p (p.item)}<p class="text-warn">{p.item} needs supports</p>{/each}
        <div class="flex gap-1.5">
          <button class={['btn flex-1 text-xs', session.printView && 'on']} aria-pressed={!!session.printView} disabled={!plan.parts.length} onclick={() => (session.printView ? (session.printView = undefined) : showBed())}>{session.printView ? 'Back to the design' : 'View bed'}</button>
          <button class="btn btn-primary flex-1 text-xs" disabled={!!busy || !plan.parts.length} onclick={() => act('3mf', () => session.run('plan_print', { export: true, filename: name }), 'Open the file in your slicer; it has the parts laid out.')}><Download size={12} /> Download 3MF</button>
        </div>
      {:else if planError}
        <p class="text-ink-2">{planError}</p>
      {/if}
    </div>

    {#if build}
      {#if build.buy.length || build.hardware.length}
        <div class="panel-title">Buy</div>
        <ul class="space-y-0.5 px-3">
          {#each build.buy as b (b.item)}<li><span class="num font-mono">{b.count} ×</span> {b.item}</li>{/each}
          {#each build.hardware as h (h)}<li>{h}</li>{/each}
        </ul>
      {/if}
      {#if build.make.length}
        <div class="panel-title">Make</div>
        <ul class="px-1.5">
          {#each build.make as m (m)}
            <li class="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover">
              <button class="min-w-0 flex-1 truncate text-left font-mono hover:underline" onclick={() => (session.selected = m)}>{m}</button>
              <button class="btn btn-ghost px-1 py-0 text-[11px]" disabled={!!busy} title="Full-size paper template (PDF) to trace and cut without a 3D printer" onclick={() => act('template', () => session.run('export_template', { body: m }), 'Template downloaded. Print it at 100% and check the 50 mm line.')}><FileText size={11} /> template</button>
            </li>
          {/each}
        </ul>
      {/if}
      {#if build.tools.length}
        <div class="panel-title">Tools</div>
        <p class="px-3">{build.tools.join(', ')}</p>
      {/if}

      <div class="panel-title">Steps</div>
      {#if build.problems.length && build.steps.length}
        <div class="note mx-3 mb-2 block">
          <p>The steps are out of date: {build.problems.join('; ')}.</p>
          <p class="mt-1">Ask your agent to update them.</p>
        </div>
      {/if}
      <ol class="space-y-1 px-1.5">
        {#each build.steps as s, i (s.step)}
          <li>
            <button class={['w-full rounded px-1.5 py-1 text-left', step === i ? 'bg-sel text-sel-ink' : 'hover:bg-hover']} aria-pressed={step === i} title="Show this step in the 3D view" onclick={() => showStep(step === i ? undefined : i)}>
              <span class="font-medium">{s.step}. {s.title}</span>
              {#if s.text}<span class="block whitespace-pre-line text-ink-2">{s.text}</span>{/if}
              {#if s.hardware?.length}<span class="block text-ink-3">{s.hardware.join(', ')}</span>{/if}
            </button>
          </li>
        {:else}
          <li class="px-1.5 text-ink-2">
            No assembly steps yet.
            Ask your agent to write them for this design.
          </li>
        {/each}
      </ol>
      {#if build.steps.length}
        <div class="mt-2 px-3">
          <button class="btn w-full text-xs" disabled={!!busy || !!build.problems.length} title={build.problems.length ? 'Update the steps first' : 'One page with lists, steps and pictures, to print or open on a phone'} onclick={() => act('guide', () => session.run('export_build_guide', { title: name }), 'Build guide downloaded.')}><Download size={12} /> {busy === 'guide' ? 'Drawing the steps…' : 'Download the guide'}</button>
        </div>
      {/if}
    {/if}
  </div>
</aside>
