<script lang="ts">
  import { BookText, Bot, ChevronLeft, Download, Focus, GitBranch, Hammer, Redo2, Undo2, Upload, Users } from '@lucide/svelte'
  import { onDestroy, onMount, untrack } from 'svelte'

  import AboutPanel from '../components/AboutPanel.svelte'
  import AccountMenu from '../components/AccountMenu.svelte'
  import Logo from '../components/Logo.svelte'
  import ThemeToggle from '../components/ThemeToggle.svelte'
  import ProposalBar from '../components/ProposalBar.svelte'
  import BuildPanel from '../components/BuildPanel.svelte'
  import TeamPanel from '../components/TeamPanel.svelte'
  import ShareDialog from '../components/ShareDialog.svelte'
  import ImportModel from '../components/ImportModel.svelte'
  import ExportModel from '../components/ExportModel.svelte'
  import { account } from '../lib/account.svelte'
  import Sidebar from '../components/Sidebar.svelte'
  import BoardView from '../components/BoardView.svelte'
  import SchematicView from '../components/SchematicView.svelte'
  import Viewport from '../components/Viewport.svelte'
  import { aboutOf, versionLabel } from '../engine/about'
  import { api, type Project, type TemplateInfo } from '../lib/api'
  import { ProjectAccess, provideAccess } from '../lib/access.svelte'
  import { NotYoursError, Session } from '../lib/session.svelte'
  import { type Tab, tabs } from '../lib/tabs.svelte'
  import { toasts } from '../lib/toasts'

  let { tab, visible }: { tab: Tab; visible: boolean } = $props()

  // App keys this component by tab, so the project never changes here.
  // svelte-ignore state_referenced_locally
  const projectID = tab.project
  // svelte-ignore state_referenced_locally
  const session = new Session(projectID, tab.branch)
  const access = new ProjectAccess()
  provideAccess(access)
  let project = $state<Project>()
  let loadError = $state('')
  let showTeam = $state(false)
  let showBuild = $state(false)
  let showAbout = $state(false)
  const about = $derived(aboutOf(session.doc))
  const others = $derived(session.people.filter((p) => !session.isMe(p.id)).length + session.agents.length)
  let viewport = $state<Viewport>()
  let importModel = $state<ImportModel>()
  let dropping = $state(false)
  let boardView = $state<BoardView>()
  let mode = $state<'3d' | 'pcb' | 'sch'>('3d')
  let schView = $state<SchematicView>()
  const modes = ['3d', 'pcb', 'sch'] as const

  // Only a new focus target switches the view and selection, not a rebuild.
  $effect(() => {
    const target = session.focusTarget
    if (!target) return
    untrack(() => {
      mode = target.view
      session.selected = target.select
    })
  })

  onMount(async () => {
    try {
      project = await api.project(projectID)
      access.access = project.access
      if (!tab.branch) tabs.rename(tab.id, project.name)
      await session.open()
    } catch (e) {
      loadError = (e as Error).message
    }
  })

  onDestroy(() => {
    session.close()
    tab.agent = false
  })

  $effect(() => {
    session.visible = visible
    if (visible) document.title = `${session.proposal ? `${session.proposal.name} · ` : ''}${project?.name || tab.name || 'Project'} · Ket`
  })

  // A proposal tab is named after its proposal, and closes once it is accepted or rejected.
  $effect(() => {
    if (tab.branch && session.proposal) tabs.rename(tab.id, `${session.proposal.name}`)
  })
  $effect(() => {
    const ended = session.ended
    if (!ended || !tab.branch) return
    untrack(() => {
      toasts.show(ended === 'accepted' ? (session.module ? `Module ${session.module} is on the design.` : 'Proposal accepted into the design.') : session.module ? 'Module closed.' : 'Proposal closed.')
      tabs.close(tab.id)
    })
  })

  // The others see what this tab has selected and which view it shows.
  $effect(() => {
    const selected = session.selected
    const view = mode
    if (session.connected) untrack(() => session.announce(selected, view))
  })

  async function undoRedo(redo: boolean) {
    try {
      await (redo ? session.redo() : session.undo())
    } catch (e) {
      if (!(e instanceof NotYoursError)) {
        if (!/nothing to/.test((e as Error).message)) toasts.show((e as Error).message, 'error')
        return
      }
      const who = session.nameOf(e.op.author)
      const what = e.op.message || e.op.cmd
      if (!confirm(`The last change (#${e.op.seq}: ${what}) was made by ${who}, not you.\n\n${redo ? 'Redo' : 'Undo'} it anyway?`)) return
      try {
        await (redo ? session.redo(true) : session.undo(true))
      } catch (err) {
        toasts.show((err as Error).message, 'error')
      }
    }
  }

  function onKey(e: KeyboardEvent) {
    if (!visible) return
    const t = e.target as HTMLElement
    if (t.closest('input, textarea, select, [contenteditable], [data-toast-region], [data-board-tools]')) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      if (e.shiftKey) void undoRedo(true)
      else if (!session.undoView?.()) void undoRedo(false)
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault()
      void undoRedo(true)
    } else if (e.key === 'f') {
      if (mode === 'pcb') boardView?.frame()
      else if (mode === 'sch') schView?.frame()
      else viewport?.frame()
    } else if (e.key.toLowerCase() === 'v' && e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      mode = modes[(modes.indexOf(mode) + 1) % modes.length]
    }
  }

  async function exportFab() {
    try {
      await session.run('export_fab', { filename: `${project?.name ?? 'board'}-fab.zip` })
    } catch (e) {
      if (!confirm(`${(e as Error).message}\n\nExport anyway?`)) return
      try {
        await session.run('export_fab', { force: true, filename: `${project?.name ?? 'board'}-fab.zip` })
      } catch (error) {
        toasts.show((error as Error).message, 'error')
        return
      }
    }
    toasts.show('Gerber package downloaded.')
  }

  async function checkFab() {
    fileBusy = true
    try {
      const r = (await session.run('verify_fab', {})) as { ok: boolean; summary: string; issues: { message: string }[] }
      toasts.show(r.ok ? `Checked: ${r.summary}.` : `${r.summary}: ${r.issues.slice(0, 3).map((i) => i.message).join('; ')}`, r.ok ? undefined : 'error')
    } catch (e) {
      toasts.show((e as Error).message, 'error')
    } finally {
      fileBusy = false
    }
  }

  let projectInput: HTMLInputElement
  let kicadInput: HTMLInputElement
  let fileBusy = $state(false)
  let manufacturer = $state<'jlcpcb' | 'pcbway'>('jlcpcb')
  let quantity = $state(5)
  const quoteUrl = $derived(manufacturer === 'jlcpcb' ? 'https://jlcpcb.com/quote' : 'https://www.pcbway.com/orderonline.aspx')
  async function fileAction(action: () => Promise<unknown>, message: string) {
    fileBusy = true
    try {
      await action()
      toasts.show(message)
    } catch (e) {
      toasts.show((e as Error).message, 'error')
    } finally { fileBusy = false }
  }
  async function openProjectFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    await fileAction(async () => {
      if (file.size > 25 * 1024 * 1024) throw new Error('This .ket file is larger than 25 MiB.')
      const data = await file.text()
      const expect = session.head
      const info = (await session.run('inspect_project_file', { data })) as { ok: boolean; error?: string; message?: string; warnings?: string[]; open_design?: { empty: boolean } }
      if (!info.ok) throw new Error(info.error)
      const replace = !info.open_design?.empty
      if (replace && !confirm([info.message, ...(info.warnings ?? []), 'Replace the open design with the file? Undo brings the current one back.'].join('\n\n'))) throw new Error('Kept the current design.')
      await session.run('import_project', { data, ...(replace ? { replace: true } : {}) }, 'user', { expect })
    }, 'Project imported. Remote models may need network access on first open.')
  }

  let blocks = $state<TemplateInfo[]>([])
  let blockPick = $state('')
  $effect(() => {
    api.templates('block').then((l) => {
      blocks = l
      blockPick = l[0]?.id ?? ''
    }).catch(() => {})
  })

  async function insertBlock() {
    const b = blocks.find((x) => x.id === blockPick)
    if (!b) return
    const prefix = prompt(`Prefix for "${b.name}" (names in it get it in front, so it can go in more than once):`, b.name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z]+/, '').slice(0, 12) || 'block')
    if (!prefix) return
    await fileAction(async () => {
      const full = await api.template(b.id)
      await session.run('insert_block', { data: full.data, prefix })
    }, `Inserted ${b.name} as ${prefix}.`)
  }

  async function saveAs(kind: 'template' | 'block') {
    const n = prompt(kind === 'template' ? 'Template name (new projects can start from it):' : 'Block name (insert it into other designs):', project?.name ?? '')
    if (!n) return
    const description = prompt('One line on what it is (optional):', session.doc.meta.description ?? '') ?? ''
    await fileAction(async () => {
      const data = (await session.run('export_project', { as_text: true, filename: `${n}.ket` })) as { data: string }
      try {
        await api.saveTemplate({ kind, name: n, description, data: data.data })
      } catch (e) {
        if (!/already exists/.test((e as Error).message) || !confirm(`A ${kind} named "${n}" exists. Replace it?`)) throw e
        await api.saveTemplate({ kind, name: n, description, data: data.data, replace: true })
      }
      if (kind === 'block') blocks = await api.templates('block')
    }, kind === 'template' ? `Template "${n}" saved.` : `Block "${n}" saved.`)
  }

  async function openKicadFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    await fileAction(async () => {
      if (file.size > 40 * 1024 * 1024) throw new Error('This .kicad_pcb file is larger than 40 MiB.')
      const replace = !!session.doc.pcb && confirm('Replace this project\'s board with the KiCad board? Undo brings the current one back.')
      if (session.doc.pcb && !replace) throw new Error('Kept the current board.')
      await session.run('import_kicad', { data: await file.text(), ...(replace ? { replace: true } : {}) })
    }, 'KiCad board imported. Its history entry lists what was not carried over.')
  }

  const failed = $derived(session.build?.features.filter((f) => !f.ok).length ?? 0)
  let now = $state(Date.now())
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(t)
  })

  const activityFresh = $derived(session.activity && session.activity.author !== 'user' && now - session.activity.at < 4000)
  $effect(() => {
    tab.agent = !!activityFresh
  })
</script>

<svelte:window onkeydown={onKey} />

<div class="flex h-full flex-col">
  <header class="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-line-strong bg-sidebar px-2 py-1">
    <!-- The status side has a fixed share of the row and clips what does not fit: badges that come and go
         (building, AI/MCP activity) must never push the buttons on the right from under the pointer. -->
    <div class="flex min-w-0 flex-[1_1_12rem] items-center gap-2 overflow-hidden">
      <a class="btn btn-ghost shrink-0 px-1.5 text-ink" href="#/" title="All projects" aria-label="All projects"><ChevronLeft size={16} /></a>
      <span class="shrink-0"><Logo size={20} /></span>
      <span class="min-w-0 shrink truncate font-semibold">{project?.name ?? '…'}</span>
      <button class="badge num shrink-0 hover:bg-hover" aria-pressed={showAbout} title={about.design_version ? `Version ${versionLabel(about)}: README and changelog` : 'README and version of the design'} onclick={() => (showAbout = !showAbout)}>
        <BookText size={11} />{about.design_version ? `v${about.design_version}${about.changes_since_version ? ` +${about.changes_since_version}` : ''}` : 'README'}
      </button>
      {#if tab.branch}<span class="badge accent shrink-0"><GitBranch size={11} />{session.module ? 'module' : 'proposal'}</span>{/if}
      <span class="badge shrink-0" title={session.connected ? 'Connected: changes sync live' : 'Reconnecting…'}>
        <span class={['sq', session.connected ? 'ok live' : 'idle']}></span>{session.connected ? 'live' : 'offline'}
      </span>
      {#if !access.canEdit}<span class="badge shrink-0">read-only</span>{/if}
      {#if failed}<span class="badge danger shrink-0"><span class="sq danger"></span>{failed} failed</span>{/if}
      {#if session.building}<span class="badge shrink-0"><span class="sq idle live"></span>building</span>{/if}
      {#if activityFresh && session.activity}
        <span class="badge accent min-w-0 shrink overflow-hidden" title={session.activity.text}>
          <Bot size={11} class="shrink-0" /><span class="min-w-0 truncate">{session.activity.name || (session.activity.author.startsWith('mcp') ? 'MCP' : 'AI')}: {session.activity.text}</span>
        </span>
      {/if}
    </div>

    <div class="flex shrink-0 flex-wrap items-center justify-end gap-1">
      <button class="btn btn-ghost px-1.5" title={session.lastChangeMine ? 'Undo (Ctrl+Z)' : 'Undo (Ctrl+Z): the last change is someone else\'s, you will be asked'} disabled={session.head === 0} onclick={() => undoRedo(false)}>
        <Undo2 size={15} />
      </button>
      <button class="btn btn-ghost px-1.5" title="Redo (Ctrl+Shift+Z)" disabled={session.head >= session.top} onclick={() => undoRedo(true)}>
        <Redo2 size={15} />
      </button>
      <button class={['btn btn-ghost relative px-1.5', showTeam && 'on']} aria-pressed={showTeam} title="Team: who is here, notes and claims" onclick={() => { showTeam = !showTeam; if (showTeam) session.unreadNotes = 0 }}>
        <Users size={15} />
        {#if others}<span class="num text-[11px]">{others}</span>{/if}
        {#if session.unreadNotes}<span class="absolute -top-0.5 -right-0.5 grid size-3.5 place-items-center rounded-full bg-cta text-[9px] text-white">{session.unreadNotes}</span>{/if}
      </button>
      <span class="mx-1 h-5 w-px bg-line-strong"></span>
      <div class="seg" role="radiogroup" aria-label="View">
        {#each [['3d', '3D'], ['pcb', 'PCB'], ['sch', 'SCH']] as const as [m, label] (m)}
          <button role="radio" aria-checked={mode === m} onclick={() => (mode = m)} title="Shift+V switches views">{label}</button>
        {/each}
      </div>
      <button class="btn btn-ghost px-1.5" title="Fit view (F)" onclick={() => (mode === 'pcb' ? boardView?.frame() : mode === 'sch' ? schView?.frame() : viewport?.frame())}><Focus size={15} /></button>
      <details class="relative">
        <summary class="btn cursor-pointer">Project file</summary>
        <div class="pop absolute right-0 top-full z-30 mt-1 w-72 space-y-2 bg-surface p-3">
          <p class="text-xs text-ink-2">Editable .ket file, including CAD, PCB and routing. Remote assets remain URL references.</p>
          <button class="btn w-full" disabled={fileBusy || !session.ready || session.building} onclick={() => fileAction(() => session.run('export_project', { filename: `${project?.name ?? 'project'}.ket` }), 'Project file downloaded.')}><Download size={14} /> Save Ket project</button>
          {#if access.canEdit}
            <button class="btn w-full" disabled={fileBusy || !session.ready || session.building} onclick={() => projectInput.click()}><Upload size={14} /> Open Ket file</button>
            <button class="btn w-full" disabled={fileBusy || !session.ready || session.building} onclick={() => kicadInput.click()}><Upload size={14} /> Open KiCad board (.kicad_pcb)</button>
            {#if blocks.length}
              <div class="flex gap-1">
                <select class="input min-w-0 flex-1 text-xs" bind:value={blockPick} aria-label="Block to insert">
                  {#each blocks as b (b.id)}<option value={b.id} title={b.description}>{b.name}</option>{/each}
                </select>
                <button class="btn shrink-0 text-xs" disabled={fileBusy || !blockPick} onclick={insertBlock}>Insert block</button>
              </div>
            {/if}
          {/if}
          {#if account.can('settings:write')}
            <div class="border-t border-line pt-2">
              <p class="mb-1 text-xs text-ink-2">Share this design on the server:</p>
              <div class="flex gap-1">
                <button class="btn flex-1 text-xs" disabled={fileBusy || !session.ready} onclick={() => saveAs('template')}>Save as template</button>
                <button class="btn flex-1 text-xs" disabled={fileBusy || !session.ready} onclick={() => saveAs('block')}>Save as block</button>
              </div>
            </div>
          {/if}
          {#if session.doc.pcb}
            <button class="btn w-full" disabled={fileBusy || !session.ready || session.building} onclick={() => fileAction(() => session.run('export_kicad', { filename: `${project?.name ?? 'board'}.kicad_pcb` }), 'KiCad board downloaded.')}><Download size={14} /> Save board for KiCad</button>
          {/if}
        </div>
      </details>
      {#if session.doc.pcb}
        <details class="relative">
          <summary class="btn cursor-pointer">Manufacture</summary>
          <div class="pop absolute right-0 top-full z-30 mt-1 w-80 space-y-3 bg-surface p-3">
            <p class="text-xs text-ink-2">Download a checked prototype package. Upload, quote confirmation and payment stay with you.</p>
            <label class="flex items-center justify-between gap-2 text-xs">Manufacturer
              <select class="input" bind:value={manufacturer}><option value="jlcpcb">JLCPCB</option><option value="pcbway">PCBWay</option></select>
            </label>
            <label class="flex items-center justify-between gap-2 text-xs">Quantity
              <input class="input w-24" type="number" min="1" max="100000" step="1" bind:value={quantity} />
            </label>
            <button class="btn w-full" disabled={fileBusy || session.building || !Number.isInteger(quantity) || quantity < 1 || quantity > 100000} onclick={() => fileAction(() => session.run('export_manufacturing', { manufacturer, quantity, filename: `${project?.name ?? 'board'}-${manufacturer}-prototype.zip` }), 'Prototype package downloaded. Review its ORDERING.md and manufacturing.json before ordering.')}><Download size={14} /> {fileBusy ? 'Preparing package…' : 'Download checked package'}</button>
            <button class="btn w-full" disabled={fileBusy || session.building} onclick={checkFab}>Check Gerber files against the design</button>
            <a class="text-xs underline" href={quoteUrl} target="_blank" rel="noopener noreferrer">Open manufacturer quote page (new tab)</a>
          </div>
        </details>
      {/if}
      {#if session.doc.pcb}<button class="btn" onclick={() => exportFab()}><Download size={14} /> Gerber</button>{/if}
      <ImportModel bind:this={importModel} {projectID} {session} canEdit={access.canEdit} />
      <ExportModel {session} name={project?.name ?? 'model'} />
      <button class={['btn', showBuild && 'on']} aria-pressed={showBuild} title="Build: print plates, shopping list, templates and assembly steps" onclick={() => { showBuild = !showBuild; if (showBuild) mode = '3d' }}><Hammer size={14} /> Build</button>
      <a class="btn hover:no-underline" href="#/settings/about" title="Work on this design with an AI agent (Claude Code, OpenCode, Codex, ...) over MCP"><Bot size={14} /> Connect agent</a>
      {#if session.building}<button class="btn" onclick={() => session.run('cancel_operation', {}, session.me).catch((e) => toasts.show((e as Error).message, 'error'))}>Stop kernel work</button>{/if}
      {#if project}<ShareDialog {project} {session} />{/if}
      <ThemeToggle />
      <AccountMenu />
    </div>
  </header>

  <ProposalBar {session} />
  {#if session.recovery}
    <div class="note danger mx-2 my-1 items-center text-xs" role="alert">
      <span class="min-w-0 flex-1">Recovery required at operation {session.recovery.seq}: {session.recovery.error}. Showing the last working design (operation {session.recovery.last_good_seq}); editing and exports are blocked. Reload a compatible build or undo to that operation. Stored history is preserved.</span>
      <button class="btn shrink-0 text-xs" disabled={!access.canEdit || session.head === 0} onclick={() => session.undo(true).catch((e) => toasts.show((e as Error).message, 'error'))}>Undo last change</button>
    </div>
  {/if}
  <input bind:this={projectInput} class="hidden" type="file" accept=".ket,application/json" onchange={openProjectFile} aria-label="Import Ket project file" />
  <input bind:this={kicadInput} class="hidden" type="file" accept=".kicad_pcb" onchange={openKicadFile} aria-label="Open KiCad board file" />

  {#if loadError}
    <div class="note danger m-6">{loadError}</div>
  {:else}
    <div class="flex min-h-0 flex-1">
      <Sidebar {session} />
      <main
        class="relative min-w-0 flex-1"
        ondragover={(e) => {
          if (!access.canEdit || !e.dataTransfer?.types.includes('Files')) return
          e.preventDefault()
          dropping = true
        }}
        ondragleave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) dropping = false }}
        ondrop={(e) => {
          dropping = false
          const files = [...(e.dataTransfer?.files ?? [])]
          if (!access.canEdit || !files.length) return
          e.preventDefault()
          void importModel?.importFiles(files)
        }}
      >
        {#if dropping}
          <div class="pointer-events-none absolute inset-2 z-20 grid place-items-center border-2 border-dashed border-sel-ink bg-bg/70"><span class="pop px-4 py-2 font-medium">Drop a model or drawing to add it</span></div>
        {/if}
        <div class={['absolute inset-0', mode !== '3d' && 'invisible']}><Viewport bind:this={viewport} {session} active={mode === '3d'} /></div>
        <div class={['absolute inset-0', mode !== 'pcb' && 'invisible']}><BoardView bind:this={boardView} {session} active={mode === 'pcb'} /></div>
        <div class={['absolute inset-0', mode !== 'sch' && 'invisible']}><SchematicView bind:this={schView} {session} /></div>
      </main>
      {#if showAbout}
        <AboutPanel {session} canEdit={access.canEdit} onclose={() => (showAbout = false)} />
      {/if}
      {#if showBuild}
        <BuildPanel {session} name={project?.name ?? 'design'} onclose={() => (showBuild = false)} />
      {/if}
      {#if showTeam}
        <TeamPanel {session} {projectID} canEdit={access.canEdit} onclose={() => (showTeam = false)} />
      {/if}
    </div>
  {/if}
</div>
