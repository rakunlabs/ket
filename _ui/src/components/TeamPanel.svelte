<script lang="ts">
  import { Bot, Check, ExternalLink, Lock, MessageSquare, Reply, Send, Unlock, User, X } from '@lucide/svelte'

  import { api, type Note, type Presence } from '../lib/api'
  import { moduleColor, moduleOf } from '../engine/plan'
  import { type Session, moduleOfBranch } from '../lib/session.svelte'
  import { tabKey, tabs } from '../lib/tabs.svelte'
  import { toasts } from '../lib/toasts'

  let { session, projectID, canEdit, onclose }: { session: Session; projectID: string; canEdit: boolean; onclose: () => void } = $props()

  let text = $state('')
  let to = $state('')
  let about = $state(true)
  let replyTo = $state<Note>()
  let sending = $state(false)
  let now = $state(Date.now())

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 15_000)
    return () => clearInterval(t)
  })

  const members = $derived([...session.people, ...session.agents])
  const threads = $derived(session.notes.filter((n) => !n.reply_to))
  const replies = $derived(new Map(threads.map((t) => [t.id, session.notes.filter((n) => n.reply_to === t.id)])))

  const modules = $derived.by(() => {
    const plan = session.doc.plan
    if (!plan) return []
    return plan.modules.map((m) => ({
      name: m.name,
      title: m.title ?? m.name.replaceAll('_', ' '),
      brief: m.brief,
      owner: m.owner,
      status: m.status ?? 'planned',
      color: moduleColor(plan, m.name),
      body: session.build?.bodies.find((b) => moduleOf(plan, b) === m.name),
      branch: session.proposals.find((p) => moduleOfBranch(p.name) === m.name),
    }))
  })

  function ago(iso: string) {
    const s = Math.max(0, (now - new Date(iso).getTime()) / 1000)
    if (s < 60) return 'now'
    if (s < 3600) return `${Math.floor(s / 60)} min`
    if (s < 86400) return `${Math.floor(s / 3600)} h`
    return `${Math.floor(s / 86400)} d`
  }

  function left(iso: string) {
    const m = Math.max(0, Math.round((new Date(iso).getTime() - now) / 60000))
    return m ? `${m} min left` : 'ending'
  }

  function who(m: Presence) {
    return session.isMe(m.id) ? `${m.name} (you)` : m.name
  }

  function noteFrom(n: Note) {
    if (n.author === session.me) return 'you'
    return n.name || session.nameOf(n.author)
  }

  async function send(e: SubmitEvent) {
    e.preventDefault()
    const t = text.trim()
    if (!t) return
    sending = true
    try {
      const objects = about && session.selected ? [session.selected] : undefined
      await api.addNote(projectID, { text: t, to: replyTo ? undefined : to || undefined, objects: replyTo ? undefined : objects, reply_to: replyTo?.id })
      text = ''
      replyTo = undefined
    } catch (err) {
      toasts.show((err as Error).message, 'error')
    } finally {
      sending = false
    }
  }

  async function resolve(n: Note) {
    try {
      await api.resolveNote(projectID, n.id)
    } catch (err) {
      toasts.show((err as Error).message, 'error')
    }
  }

  async function release(object: string) {
    try {
      await api.releaseClaim(projectID, object)
    } catch (err) {
      toasts.show((err as Error).message, 'error')
    }
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      ;(e.currentTarget as HTMLTextAreaElement).form?.requestSubmit()
    }
  }
</script>

<aside class="flex w-80 shrink-0 flex-col border-l border-line-strong bg-surface" aria-label="Team">
  <div class="flex h-10 shrink-0 items-center gap-1.5 border-b border-line-strong bg-surface-2 px-2">
    <User size={15} class="text-ink-2" />
    <span class="font-medium">Team</span>
    <span class="ml-auto"></span>
    <button class="btn btn-ghost px-1.5" title="Close" aria-label="Close the team panel" onclick={onclose}><X size={14} /></button>
  </div>

  <div class="min-h-0 flex-1 overflow-y-auto">
    <div class="panel-title">Here now</div>
    <ul class="px-1.5 pb-2">
      {#each members as m (m.id)}
        <li class="rounded px-1.5 py-1 hover:bg-hover">
          <div class="flex items-center gap-2">
            {#if m.kind === 'agent'}<Bot size={13} class="shrink-0 text-link" />{:else}<User size={13} class="shrink-0 text-ink-2" />{/if}
            <span class="min-w-0 flex-1 truncate text-xs font-medium">{who(m)}</span>
            {#if m.branch}<span class="badge text-[10px]" title="Works on a branch of its own">{moduleOfBranch(session.proposals.find((p) => p.id === m.branch)?.name) ?? 'proposal'}</span>{/if}
            {#if m.kind === 'agent' && m.user}<span class="truncate text-[11px] text-ink-3">for {m.user.replace(/^user:/, '')}</span>{/if}
          </div>
          {#if m.status}<div class="ml-5 text-[11px] text-ink-2">{m.status}</div>{/if}
          {#if m.objects?.length || m.last_command}
            <div class="ml-5 truncate font-mono text-[11px] text-ink-3">
              {#if m.objects?.length}
                {#each m.objects as o, i (o)}{#if i}, {/if}<button class="hover:underline" onclick={() => (session.selected = o)}>{o}</button>{/each}
              {/if}
              {#if m.kind === 'agent' && m.last_command}<span> · {m.last_command}</span>{/if}
              {#if m.kind === 'person' && m.view}<span> · {m.view}</span>{/if}
            </div>
          {/if}
        </li>
      {:else}
        <li class="px-1.5 py-1 text-xs text-ink-2">Only you.</li>
      {/each}
    </ul>

    {#if modules.length}
      <div class="panel-title flex">Modules <span class="num ml-auto">{modules.filter((m) => m.status === 'done').length} of {modules.length} done</span></div>
      <ul class="px-1.5 pb-2">
        {#each modules as m (m.name)}
          <li class="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-hover" title={m.brief ?? ''}>
            <span class={['size-2.5 shrink-0 rounded-sm border', m.status === 'building' && 'animate-pulse motion-reduce:animate-none']} style="border-color: {m.color}; background: {m.status === 'planned' ? 'transparent' : m.color}"></span>
            <button class="min-w-0 flex-1 truncate text-left text-xs enabled:hover:underline" disabled={!m.body} onclick={() => (session.selected = m.body)}>{m.title}</button>
            <span class="max-w-36 shrink-0 truncate text-[11px] text-ink-2">{m.status}{m.owner ? ` · ${m.owner}` : ''}</span>
            {#if m.branch}
              <button class="btn btn-ghost shrink-0 px-1" title="Watch it being built" aria-label={`Open module ${m.name}`} onclick={() => tabs.open(tabKey(projectID, m.branch!.id), m.branch!.name)}><ExternalLink size={12} /></button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if session.claims.length}
      <div class="panel-title">Claimed</div>
      <ul class="px-1.5 pb-2">
        {#each session.claims as c (c.object)}
          <li class="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-hover" title={c.reason ?? ''}>
            <Lock size={12} class="shrink-0 text-warn" />
            <button class="min-w-0 truncate font-mono text-xs hover:underline" onclick={() => (session.selected = c.object)}>{c.object}</button>
            <span class="min-w-0 flex-1 truncate text-[11px] text-ink-2">{c.name || session.nameOf(c.author)} · {left(c.until)}</span>
            {#if canEdit}
              <button class="btn btn-ghost shrink-0 px-1" title="Release it: agents may change it again" aria-label={`Release ${c.object}`} onclick={() => release(c.object)}><Unlock size={12} /></button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    <div class="panel-title flex items-center gap-1.5"><MessageSquare size={12} /> Notes</div>
    <ul class="space-y-1.5 px-2 pb-2">
      {#each threads as n (n.id)}
        {@const forMe = !!n.to && session.isMe(n.to)}
        <li class={['rounded border px-2 py-1.5', forMe ? 'border-sel-line bg-sel' : 'border-line bg-surface-2']}>
          <div class="flex items-center gap-1.5 text-[11px] text-ink-2">
            <span class="font-medium text-ink">{noteFrom(n)}</span>
            {#if n.to}<span>→ {session.isMe(n.to) ? 'you' : n.to}</span>{/if}
            <span class="ml-auto">{ago(n.created_at)}</span>
          </div>
          <p class="mt-0.5 text-xs whitespace-pre-wrap">{n.text}</p>
          {#if n.objects?.length}
            <div class="mt-0.5 font-mono text-[11px] text-ink-3">
              {#each n.objects as o, i (o)}{#if i}, {/if}<button class="hover:underline" onclick={() => (session.selected = o)}>{o}</button>{/each}
            </div>
          {/if}
          {#each replies.get(n.id) ?? [] as r (r.id)}
            <div class="mt-1 border-l-2 border-line pl-2">
              <div class="flex gap-1.5 text-[11px] text-ink-2"><span class="font-medium text-ink">{noteFrom(r)}</span><span class="ml-auto">{ago(r.created_at)}</span></div>
              <p class="text-xs whitespace-pre-wrap">{r.text}</p>
            </div>
          {/each}
          {#if canEdit}
            <div class="mt-1 flex gap-1">
              <button class="btn btn-ghost px-1 text-[11px]" onclick={() => (replyTo = n)}><Reply size={11} /> Reply</button>
              <button class="btn btn-ghost px-1 text-[11px]" title="Done: hide it for everyone" onclick={() => resolve(n)}><Check size={11} /> Done</button>
            </div>
          {/if}
        </li>
      {:else}
        <li class="text-xs text-ink-2">No open notes. Leave one for the people and agents working here: a question, a handover, “don't touch the lid, I'm on it”.</li>
      {/each}
    </ul>
  </div>

  {#if canEdit}
    <form class="shrink-0 space-y-1.5 border-t border-line-strong bg-surface-2 p-2" onsubmit={send}>
      {#if replyTo}
        <div class="flex items-center gap-1 text-[11px] text-ink-2">
          <Reply size={11} /><span class="min-w-0 flex-1 truncate">Reply to {noteFrom(replyTo)}: {replyTo.text}</span>
          <button type="button" class="btn btn-ghost px-1" aria-label="Cancel the reply" onclick={() => (replyTo = undefined)}><X size={11} /></button>
        </div>
      {:else}
        <div class="flex items-center gap-2">
          <select class="input min-w-0 flex-1 px-1.5 py-0.5 text-xs" bind:value={to} aria-label="Who the note is for">
            <option value="">To everyone</option>
            {#each members.filter((m) => !session.isMe(m.id)) as m (m.id)}<option value={m.kind === 'agent' ? m.name : m.id}>To {m.name}</option>{/each}
          </select>
          {#if session.selected}
            <label class="flex shrink-0 items-center gap-1 text-[11px] text-ink-2" title="The note is about the selected object">
              <input type="checkbox" bind:checked={about} /> <span class="max-w-24 truncate font-mono">{session.selected}</span>
            </label>
          {/if}
        </div>
      {/if}
      <div class="flex gap-1.5">
        <textarea class="input min-h-12 flex-1 resize-none text-xs" placeholder="Write a note… (Enter to send)" bind:value={text} onkeydown={onKeydown} rows="2"></textarea>
        <button class="btn btn-primary self-end px-2" disabled={sending || !text.trim()} aria-label="Send the note"><Send size={13} /></button>
      </div>
    </form>
  {/if}
</aside>
