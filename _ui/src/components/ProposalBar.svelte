<script lang="ts">
  import { Check, ExternalLink, GitBranch, X } from '@lucide/svelte'

  import { diffDocs } from '../engine/diff'
  import { type Session, moduleOfBranch } from '../lib/session.svelte'
  import { tabKey, tabs } from '../lib/tabs.svelte'

  let { session }: { session: Session } = $props()

  /** Modules agents build are listed in the Team panel. */
  const proposals = $derived(session.proposals.filter((p) => !moduleOfBranch(p.name)))
  let busy = $state(false)
  let error = $state('')
  let open = $state(false)

  const changes = $derived(session.mainDoc && session.branch ? diffDocs(session.mainDoc, session.doc) : [])

  async function act(fn: () => Promise<void>) {
    busy = true
    error = ''
    try {
      await fn()
    } catch (e) {
      error = (e as Error).message
    } finally {
      busy = false
    }
  }

  const askRebase = (others: number, mine: number) =>
    confirm(`The design changed since this proposal was made (${others} change${others === 1 ? '' : 's'} by others).\n\nPut the proposal's ${mine} change${mine === 1 ? '' : 's'} on top of the current design? They are checked to still apply first.`)
</script>

{#if session.branch && session.proposal}
  <div class="hatched relative z-10 flex items-center gap-2 border-b border-sel-line bg-sel px-3 py-1.5 text-[13px] text-sel-ink">
    <GitBranch size={14} class="shrink-0" />
    <span class="font-medium">{session.module ? 'Module' : 'Proposal'}</span>
    <span class="truncate">{session.module ?? session.proposal.name}</span>
    <button class="underline-offset-2 hover:underline" onclick={() => (open = !open)}>
      {changes.length} change{changes.length === 1 ? '' : 's'}
    </button>
    <a class="hover:underline" href={`#/p/${session.projectID}`}>view current design</a>
    {#if session.mainHead && session.mainHead !== session.baseSeq}
      <span class="badge shrink-0" title="Others changed the design since this proposal was made; accepting puts the proposal's changes on top of theirs (checked first)">design changed since</span>
    {/if}
    {#if error}<span class="truncate text-danger">{error}</span>{/if}
    <span class="ml-auto"></span>
    {#if session.module}
      <span class="text-xs">Its agent puts it into the design when it fits the plan.</span>
      <button class="btn btn-danger bg-surface" disabled={busy} onclick={() => confirm(`Throw away the work on module ${session.module}?`) && act(() => session.reject())}><X size={13} /> Discard</button>
    {:else}
      <button class="btn btn-danger bg-surface" disabled={busy} onclick={() => act(() => session.reject())}><X size={13} /> Reject</button>
      <button class="btn btn-primary" disabled={busy} onclick={() => act(() => session.accept(askRebase))}>
        <Check size={13} /> Accept
      </button>
    {/if}

    {#if open}
      <div class="absolute top-full left-3 mt-1 max-h-80 w-[420px] overflow-y-auto pop p-2 text-ink">
        {#each changes as c, i (i)}
          <div class="flex gap-2 py-0.5 text-xs">
            <span class={['w-14 shrink-0 font-mono', c.kind === 'added' ? 'text-ok' : c.kind === 'removed' ? 'text-danger' : 'text-warn']}>{c.kind}</span>
            <span class="font-medium">{c.what}</span>
            {#if c.detail}<span class="truncate text-ink-2">{c.detail}</span>{/if}
          </div>
        {:else}
          <div class="text-xs text-ink-2">No changes yet.</div>
        {/each}
      </div>
    {/if}
  </div>
{:else if !session.branch && proposals.length}
  <div class="hatched relative z-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-sel-line bg-sel px-3 py-1.5 text-[13px] text-sel-ink">
    <GitBranch size={14} class="shrink-0" />
    <span class="font-medium">{proposals.length === 1 ? 'Proposal' : `${proposals.length} proposals`}</span>
    {#each proposals as p (p.id)}
      <button class="flex min-w-0 items-center gap-1 underline-offset-2 hover:underline" title="Open it in its own tab to review, accept or reject" onclick={() => tabs.open(tabKey(session.projectID, p.id), p.name)}>
        <span class="truncate">{p.name}</span>{#if p.by}<span class="text-ink-2">by {p.by}</span>{/if}<ExternalLink size={12} class="shrink-0" />
      </button>
    {/each}
  </div>
{/if}
