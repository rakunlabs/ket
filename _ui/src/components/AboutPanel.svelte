<script lang="ts">
  import { BookText, Pencil, Tag, X } from '@lucide/svelte'

  import { aboutOf, versionLabel } from '../engine/about'
  import { nextSemver, type Bump } from '../engine/semver'
  import { markdown } from '../lib/markdown'
  import type { Session } from '../lib/session.svelte'
  import { toasts } from '../lib/toasts'

  let { session, canEdit, onclose }: { session: Session; canEdit: boolean; onclose: () => void } = $props()

  const about = $derived(aboutOf(session.doc))
  const readme = $derived(markdown(about.readme ?? ''))
  const bumps: [Bump, string][] = [
    ['major', 'Major: no longer fits parts made before'],
    ['minor', 'Minor: something added, still fits'],
    ['patch', 'Patch: a small fix'],
  ]

  let draft = $state<string>()
  /** The README the draft started from. */
  let base = ''
  let versioning = $state(false)
  let version = $state('')
  let notes = $state('')
  let busy = $state(false)

  function edit() {
    base = about.readme ?? ''
    draft = base
  }

  function startVersion() {
    version = about.design_version ? nextSemver(about.design_version, 'patch') : '0.1.0'
    notes = ''
    versioning = true
  }

  async function run(cmd: string, args: unknown): Promise<boolean> {
    busy = true
    try {
      await session.run(cmd, args)
      return true
    } catch (e) {
      toasts.show((e as Error).message, 'error')
      return false
    } finally {
      busy = false
    }
  }

  async function saveReadme() {
    if ((about.readme ?? '') !== base && !confirm('Someone else changed the README while you were editing. Replace their text with yours?')) return
    if (await run('set_readme', { readme: draft })) draft = undefined
  }

  async function saveVersion(e: SubmitEvent) {
    e.preventDefault()
    if (await run('set_version', { version: version.trim(), notes })) versioning = false
  }
</script>

<aside class="flex w-96 shrink-0 flex-col border-l border-line-strong bg-surface" aria-label="README and version">
  <div class="flex h-10 shrink-0 items-center gap-1.5 border-b border-line-strong bg-surface-2 px-2">
    <BookText size={15} class="text-ink-2" />
    <span class="font-medium">README and version</span>
    <span class="ml-auto"></span>
    <button class="btn btn-ghost px-1.5" title="Close" aria-label="Close the README panel" onclick={onclose}><X size={14} /></button>
  </div>

  <div class="min-h-0 flex-1 overflow-y-auto">
    <div class="flex items-center gap-2 border-b border-line px-3 py-2">
      <Tag size={13} class="shrink-0 text-ink-2" />
      <span class="num min-w-0 flex-1 text-xs">{about.design_version ? versionLabel(about) : 'No version yet'}</span>
      {#if canEdit && !versioning}<button class="btn text-xs" disabled={busy || !session.ready} onclick={startVersion}>New version</button>{/if}
    </div>

    {#if versioning}
      <form class="space-y-2 border-b border-line bg-surface-2 p-3" onsubmit={saveVersion}>
        {#if about.design_version}
          <div class="flex gap-1">
            {#each bumps as [bump, title] (bump)}
              <button type="button" class="btn flex-1 text-xs capitalize" {title} onclick={() => (version = nextSemver(about.design_version!, bump))}>{bump}</button>
            {/each}
          </div>
        {/if}
        <input class="input num w-full text-xs" aria-label="New version" placeholder="1.2.0" bind:value={version} required />
        <textarea class="input w-full text-xs" rows="3" aria-label="What changed" placeholder="What changed, for people who built the previous version" bind:value={notes} required></textarea>
        <div class="flex justify-end gap-1">
          <button type="button" class="btn text-xs" onclick={() => (versioning = false)}>Cancel</button>
          <button class="btn btn-primary text-xs" disabled={busy || !notes.trim()}>Set version</button>
        </div>
      </form>
    {/if}

    <div class="panel-title flex items-center gap-1.5">
      README
      {#if canEdit && draft === undefined}<button class="btn btn-ghost ml-auto px-1.5" title="Edit the README" aria-label="Edit the README" disabled={!session.ready} onclick={edit}><Pencil size={12} /></button>{/if}
    </div>
    <div class="px-3 pb-3">
      {#if draft !== undefined}
        <textarea class="input min-h-72 w-full font-mono text-xs" aria-label="README (markdown)" placeholder="# What it is&#10;&#10;## Printing" bind:value={draft}></textarea>
        <div class="mt-2 flex items-center justify-end gap-1">
          <span class="mr-auto text-[11px] text-ink-2">Markdown</span>
          <button class="btn text-xs" onclick={() => (draft = undefined)}>Cancel</button>
          <button class="btn btn-primary text-xs" disabled={busy} onclick={saveReadme}>Save</button>
        </div>
      {:else if about.readme}
        <div class="markdown">{@html readme}</div>
      {:else}
        <p class="text-xs text-ink-2">None yet. Say what the design is and how to make it; it travels in the .ket file.</p>
      {/if}
    </div>

    {#if about.changelog}
      <div class="panel-title">Changelog</div>
      <ul class="space-y-2 px-3 pb-3">
        {#each about.changelog as r (r.version)}
          <li>
            <div class="flex items-baseline gap-2 text-xs">
              <span class="num font-medium">{r.version}</span>
              {#if r.at}<span class="text-[11px] text-ink-3">{new Date(r.at).toLocaleDateString()}</span>{/if}
            </div>
            <div class="markdown">{@html markdown(r.notes)}</div>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</aside>

<style>
  .markdown {
    font-size: 0.8rem;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .markdown :global(:is(h1, h2, h3, h4, h5, h6)) {
    margin: 0.9em 0 0.3em;
    font-weight: 600;
  }
  .markdown :global(h1) {
    font-size: 1.25em;
  }
  .markdown :global(h2) {
    font-size: 1.1em;
  }
  .markdown :global(:is(p, ul, ol, pre, blockquote, table)) {
    margin: 0.4em 0;
  }
  .markdown :global(ul) {
    padding-left: 1.4em;
    list-style: disc;
  }
  .markdown :global(ol) {
    padding-left: 1.4em;
    list-style: decimal;
  }
  .markdown :global(a) {
    text-decoration: underline;
  }
  .markdown :global(:is(pre, table)) {
    display: block;
    overflow-x: auto;
  }
  .markdown :global(:is(th, td)) {
    border: 1px solid var(--color-line, currentColor);
    padding: 0.2em 0.5em;
    text-align: left;
  }
  .markdown :global(blockquote) {
    border-left: 2px solid var(--color-line, currentColor);
    padding-left: 0.7em;
  }
</style>
