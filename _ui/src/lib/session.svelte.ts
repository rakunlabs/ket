// A Session is one open project in this tab. It owns the document, keeps
// it in sync with the server's op log, and executes commands, both the
// user's and those MCP clients and the agent send through the server.
//
// The document is always the replay of ops 1..head. A local edit is applied
// optimistically, then committed; when the server refuses (someone else
// committed first), the session reloads and re-applies the op on top once,
// unless the op was computed from the old design (a prepared command, or a
// change that named the revision it expects).
//
// Several people and agents can work on one project: the session keeps who
// is there (presence), their notes and claims, and lets each one undo only
// their own changes and cancel only their own queued commands.

import { type Doc, type Op, applyOp, command, emptyDoc, mutationReport, parseArgs, prepareOperation, replayOperations } from '../engine'
import type { PrintPlan } from '../engine/print-plan'
import type { Mark } from '../engine/marks'
import type { BuildResult, MeshData, SketchLines } from '../engine/kernel'
import type { BoardRenderOptions, Ctx, RenderOptions, Services } from '../engine/registry'
import type { BoardState } from '../engine/pcb/state'
import { api, base, type Claim, type Note, type Presence, type StoredOp, wsURL } from './api'
import { isAgent, ownedBy, rebaseOps, retryable } from './collab'
import { type Built, KernelClient } from './kernel-client'

export interface LogEntry {
  seq: number
  cmd: string
  summary: string
  author: string
  at: string
}

export interface Activity {
  author: string
  /** The agent's name (set_status), when it has one. */
  name?: string
  text: string
  at: number
}

/** An undo or redo the server refused because the change is someone else's. */
export class NotYoursError extends Error {
  constructor(message: string, readonly op: { seq: number; cmd: string; author: string; message?: string }, readonly redo: boolean) {
    super(message)
  }
}

interface Job {
  author: string
  cancelled: boolean
}

/** Revisions whose document is kept, and how many of the last ones a replay leaves behind for the next undo. */
const SNAPSHOTS = 6
const SNAPSHOT_TRAIL = 4

export type Renderer = (opts: RenderOptions) => Promise<{ images: { mime: string; data: string }[]; views: string[] }>
export type BoardRenderer = (opts: BoardRenderOptions) => Promise<{ images: { mime: string; data: string }[] }>

type Frame =
  | { t: 'hello'; session: string; head: number; top: number; user?: string }
  | { t: 'ack'; id: string; seq: number }
  | { t: 'nack'; id: string; error: string; head?: number; not_yours?: { seq: number; cmd: string; author: string; message?: string } }
  | { t: 'op'; seq: number; op: Op; author: string; message: string }
  | { t: 'head'; head: number; top: number }
  | { t: 'call'; id: string; cmd: string; args: unknown; author: string; expect?: number }
  | { t: 'activity'; author: string; name?: string; text: string }
  | { t: 'branch'; event: 'proposed' | 'accepted' | 'rejected'; branch: string; name?: string; head?: number; by?: string }
  | { t: 'presence'; people: Presence[]; agents: Presence[]; claims: Claim[] }
  | { t: 'note'; event: 'added' | 'resolved'; note: Note }
  | { t: 'main'; head: number }
  | { t: 'pong' }

/** The module a branch named by start_module builds. */
export const moduleOfBranch = (name: string | undefined) => (name?.startsWith('module/') ? name.slice(7) : undefined)

export interface Proposal {
  id: string
  name: string
  by?: string
}

export class Session {
  recovery = $state<import('../engine/operations').ReplayFailure>()
  focusTarget = $state<import('../engine/registry').FocusTarget>()
  /** The print plan the 3D view shows on the printer's bed; undefined: the assembly. */
  printView = $state.raw<PrintPlan>()
  /** Bodies the 3D view shows for a build step: there so far, and new in it. */
  stepView = $state.raw<{ present: string[]; adds: string[]; view?: string }>()
  /** Places the user marked in the 3D view, for agents (get_marks); the last few of this tab. */
  marks = $state.raw<Mark[]>([])
  // The document, build result and log are replaced as a whole, never edited in place: raw state. A deep
  // proxy makes every read of a large document (a routed board) a tracked one, in drawing and in JSON alike.
  doc = $state.raw<Doc>(emptyDoc())
  build = $state.raw<BuildResult | undefined>(undefined)
  meshes = $state.raw<MeshData[]>([])
  sketchLines = $state.raw<SketchLines[]>([])
  board = $state.raw<BoardState | undefined>(undefined)
  boardRenderer: BoardRenderer | undefined
  schematicRenderer: ((size: number, sheet?: string) => Promise<{ images: { mime: string; data: string }[] }>) | undefined
  head = $state(0)
  top = $state(0)
  log = $state.raw<LogEntry[]>([])
  connected = $state(false)
  building = $state(false)
  /** The log is replayed and the first build is on screen (or failed). */
  ready = $state(false)
  error = $state<string | undefined>(undefined)
  activity = $state<Activity | undefined>(undefined)
  selected = $state<string | undefined>(undefined)
  /** The session's tab is on screen; hidden tabs ignore the keyboard and
   *  stop drawing, but still run commands. */
  visible = $state(true)

  renderer: Renderer | undefined
  /** The 3D view's sheet, video and offline-viewer exports (set while the viewport is mounted). */
  scene3d: Pick<Ctx, 'renderSheet' | 'recordVideo' | 'viewerScene'> | undefined
  /** Inspect mode takes Ctrl+Z for its own display moves; true when it did. */
  undoView: (() => boolean) | undefined

  private kernel = new KernelClient()
  private ws: WebSocket | undefined
  private waiters = new Map<string, { resolve: (seq: number) => void; reject: (e: Error & { notYours?: NotYoursError['op'] }) => void }>()
  private frameId = 0
  private closed = false
  /** Ops 1..top as stored, to move the head without refetching. */
  private ops: StoredOp[] = []
  /** Commands run one at a time so ops keep their order. */
  private chain: Promise<unknown> = Promise.resolve()
  /** Queued commands, and the one running, by who sent them: a cancel stops only the caller's. */
  private queued = new Set<Job>()
  private current: Job | undefined
  private pingTimer: ReturnType<typeof setInterval> | undefined

  /** The branch this session shows; undefined = main. */
  branch = $state<string | undefined>(undefined)
  /** Proposals waiting for review (a banner on main; each opens in its own tab). */
  proposals = $state<Proposal[]>([])
  /** The proposal this tab shows. */
  proposal = $state<Proposal | undefined>(undefined)
  /** The module of the plan this tab's branch builds. */
  get module(): string | undefined {
    return moduleOfBranch(this.proposal?.name)
  }
  /** Main's document while viewing a proposal, for the diff. */
  mainDoc = $state.raw<Doc | undefined>(undefined)
  /** Main's revision mainDoc is at. */
  mainHead = $state(0)
  /** Main's revision when the proposal this tab shows was made. */
  baseSeq = $state(0)
  /** The proposal was accepted or rejected: its tab closes. */
  ended = $state<'accepted' | 'rejected' | undefined>(undefined)

  /** Who is signed in on this tab ("user:ana"; "user" without accounts). */
  me = $state('user')
  people = $state.raw<Presence[]>([])
  agents = $state.raw<Presence[]>([])
  claims = $state.raw<Claim[]>([])
  notes = $state.raw<Note[]>([])
  /** Notes that arrived for me while the panel was closed. */
  unreadNotes = $state(0)

  constructor(
    readonly projectID: string,
    /** A proposal tab shows this branch for good. */
    readonly fixedBranch?: string,
  ) {}

  /** Switch to a branch (or main) and reconnect. */
  async switchBranch(branch: string | undefined) {
    // Accept (or a proposal frame) and the server's branch event can both switch at once:
    // run switches one after the other, so only one socket is ever open.
    const run = this.switching.then(() => this.doSwitch(branch))
    this.switching = run.catch(() => {})
    return run
  }

  private switching: Promise<void> = Promise.resolve()

  private async doSwitch(branch: string | undefined) {
    if (branch === this.branch && this.ws) return
    this.branch = branch
    const old = this.ws
    this.ws = undefined
    old?.close()
    clearInterval(this.pingTimer)
    this.connected = false
    await this.reload()
    this.connect()
    if (branch) {
      const main = await api.ops(this.projectID, 0, false)
      const replay = replayOperations(main.ops.map((o) => ({ seq: o.seq, op: o.op as Op })), main.head)
      this.mainDoc = replay.failure ? undefined : replay.doc
      this.mainHead = main.head
    } else {
      this.mainDoc = undefined
    }
  }

  /**
   * Accepts the proposal this tab shows. When the design changed since the
   * proposal was made, confirm(n) is asked whether to replay its changes on
   * top of the current design; they are checked to still apply first.
   */
  async accept(confirm: (others: number, mine: number) => boolean = () => true) {
    if (!this.branch) return
    const id = this.branch
    try {
      await api.acceptBranch(id)
    } catch (e) {
      if (!/changed since the proposal/.test((e as Error).message)) throw e
      const branches = await api.branches(this.projectID)
      const b = branches.find((x) => x.id === id)
      if (!b) throw new Error('the proposal is gone; it was accepted or rejected meanwhile')
      const main = await api.ops(this.projectID, 0, false)
      const head = this.head
      const own = this.ops.filter((o) => o.seq > b.base_seq && o.seq <= head).map((o) => o.op as Op)
      const stale = own.find((op) => !retryable(op))
      if (stale) throw new Error(`the design changed since the proposal was made, and its "${stale.cmd}" was computed from the old design (routes, imports, fetched parts), so it cannot go on top. Reject it and ask for the proposal again.`)
      if (!confirm(Math.abs(main.head - b.base_seq), own.length)) return
      // Throws, naming the step, when a change no longer applies.
      rebaseOps(main.ops.map((o) => ({ seq: o.seq, op: o.op as Op })), main.head, own)
      await api.rebaseBranch(id, main.head, head)
    }
    this.ended = 'accepted'
  }

  async reject() {
    const id = this.branch
    if (!id) return
    await api.rejectBranch(id)
    this.ended = 'rejected'
  }

  async open() {
    if (this.fixedBranch) {
      // A network error throws (the tab shows it); only a proposal that is gone closes the tab.
      const branches = await api.branches(this.projectID)
      const b = branches.find((x) => x.id === this.fixedBranch)
      if (!b) {
        this.ended = 'rejected'
        return
      }
      this.proposal = { id: b.id, name: b.name }
      this.baseSeq = b.base_seq
      await this.switchBranch(b.id)
      void this.loadNotes()
      return
    }
    void this.loadProposals()
    void this.loadNotes()
    await this.reload()
    this.connect()
  }

  private async loadProposals() {
    try {
      const branches = await api.branches(this.projectID)
      this.proposals = branches.filter((b) => b.parent_id).map((b) => ({ id: b.id, name: b.name }))
    } catch {
      // older servers
    }
  }

  async loadNotes() {
    try {
      this.notes = await api.notes(this.projectID)
    } catch {
      // older servers
    }
  }

  /** Tells the others what this tab has selected and which view it shows. */
  announce(selected: string | undefined, view: string) {
    this.presenceState = { selected: selected ?? '', view }
    this.sendFrame({ t: 'presence', ...this.presenceState })
  }

  private presenceState = { selected: '', view: '3d' }

  close() {
    this.closed = true
    clearTimeout(this.mainTimer)
    clearInterval(this.pingTimer)
    this.ws?.close()
    this.kernel.dispose()
  }

  /** Fetches the whole log and replays it up to head. */
  private async reload() {
    const all = await api.ops(this.projectID, 0, true, this.branch)
    this.ops = all.ops
    this.top = all.top
    // The log may be another one now (a branch, a peer's history).
    this.snapshots.clear()
    this.summaries.clear()
    this.replayTo(all.head)
  }

  /** Documents at recently shown revisions, newest last. Undo and redo replay from the nearest one: every
   *  operation copies the document, so replaying a long log from operation 1 freezes the page. */
  private snapshots = new Map<number, Doc>()
  /** Replay summaries by revision, for log lines of operations stored without a message. */
  private summaries = new Map<number, string>()

  private remember(seq: number, doc: Doc) {
    this.snapshots.delete(seq)
    this.snapshots.set(seq, doc)
    for (const old of this.snapshots.keys()) {
      if (this.snapshots.size <= SNAPSHOTS) break
      this.snapshots.delete(old)
    }
  }

  /** A new operation at seq replaces what was stored from there on. */
  private forgetFrom(seq: number) {
    for (const s of [...this.snapshots.keys()]) if (s >= seq) this.snapshots.delete(s)
    for (const s of [...this.summaries.keys()]) if (s >= seq) this.summaries.delete(s)
  }

  private replayTo(head: number) {
    this.focusTarget = undefined
    let from: { seq: number; doc: Doc } | undefined
    for (const [seq, doc] of this.snapshots) if (seq <= head && seq > (from?.seq ?? 0)) from = { seq, doc }
    const replay = replayOperations(this.ops.map((o) => ({ seq: o.seq, op: o.op as Op })), head, { from, trail: SNAPSHOT_TRAIL })
    for (const s of replay.summaries) this.summaries.set(s.seq, s.summary)
    for (const s of replay.trail) this.remember(s.seq, s.doc)
    if (from) this.remember(from.seq, from.doc)
    this.recovery = replay.failure
    this.log = this.ops.filter((o) => o.seq <= head).map((o) => ({ seq: o.seq, cmd: o.op.cmd, summary: o.seq === replay.failure?.seq ? `recovery required: ${replay.failure.error}` : o.seq > (replay.failure?.last_good_seq ?? head) ? 'not replayed: recover the failed operation first' : o.message || this.summaries.get(o.seq) || '', author: o.author, at: o.created_at }))
    this.doc = replay.doc
    this.head = head
    this.replayed = true
    this.refresh()
  }

  private connect() {
    if (this.closed) return
    // Never two sockets: the server would route calls to one this tab no longer reads.
    const old = this.ws
    this.ws = undefined
    old?.close()
    const ws = new WebSocket(wsURL(this.projectID, this.branch))
    this.ws = ws
    ws.onopen = () => {
      clearInterval(this.pingTimer)
      this.pingTimer = setInterval(() => this.sendFrame({ t: 'ping' }), 25_000)
    }
    ws.onmessage = (ev) => {
      if (this.ws === ws) void this.onFrame(JSON.parse(ev.data as string) as Frame)
      // A socket this tab replaced: close it so the server stops sending to it.
      else ws.close()
    }
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.connected = false
      clearInterval(this.pingTimer)
      this.ws = undefined
      for (const w of this.waiters.values()) w.reject(new Error('connection lost'))
      this.waiters.clear()
      if (!this.closed)
        setTimeout(() => {
          if (!this.ws) this.connect()
        }, 1500)
    }
  }

  private sendFrame(f: Record<string, unknown>) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(f))
  }

  private async onFrame(f: Frame) {
    switch (f.t) {
      case 'hello':
        this.connected = true
        if (f.user) this.me = f.user
        this.sendFrame({ t: 'presence', ...this.presenceState })
        if (f.head !== this.head || f.top !== this.top) await this.reload()
        break
      case 'ack':
        this.waiters.get(f.id)?.resolve(f.seq)
        this.waiters.delete(f.id)
        break
      case 'nack':
        this.waiters.get(f.id)?.reject(Object.assign(new Error(f.error), { notYours: f.not_yours }))
        this.waiters.delete(f.id)
        break
      case 'op':
        // Another tab or agent committed. Ops arrive in order; on a gap
        // reload.
        if (f.seq !== this.head + 1) {
          await this.reload()
          break
        }
        this.ops = this.ops.filter((o) => o.seq < f.seq)
        this.ops.push({ seq: f.seq, op: f.op as StoredOp['op'], author: f.author, message: f.message, created_at: new Date().toISOString() })
        this.top = f.seq
        this.applyLocal(f.op, f.seq, f.author, f.message)
        break
      case 'head':
        this.top = f.top
        if (f.top > this.ops.length) await this.reload()
        else this.replayTo(f.head)
        break
      case 'call':
        void this.serveCall(f)
        break
      case 'branch':
        // A proposal opens in its own tab (the server asks the window to);
        // this one keeps its design and lists the proposal.
        if (f.event === 'proposed') {
          if (!this.proposals.some((p) => p.id === f.branch)) this.proposals = [...this.proposals, { id: f.branch, name: f.name ?? 'proposal', by: f.by }]
        } else {
          this.proposals = this.proposals.filter((p) => p.id !== f.branch)
          if (f.branch === this.branch) this.ended = f.event
          else if (!this.branch && f.event === 'accepted') await this.reload()
          else if (this.branch && this.mainDoc) void this.refreshMain()
        }
        break
      case 'activity':
        this.activity = { author: f.author, name: f.name, text: f.text, at: Date.now() }
        break
      case 'main':
        // The design changed while this tab shows a proposal: compare with the current one.
        if (this.branch && f.head !== this.mainHead) this.scheduleMainRefresh()
        break
      case 'presence':
        this.people = f.people
        this.agents = f.agents
        this.claims = f.claims
        break
      case 'note':
        if (f.event === 'added') {
          this.notes = [...this.notes.filter((n) => n.id !== f.note.id), f.note]
          if (f.note.author !== this.me && (!f.note.to || this.isMe(f.note.to))) this.unreadNotes++
        } else {
          this.notes = this.notes.filter((n) => n.id !== f.note.id && n.reply_to !== f.note.id)
        }
        break
    }
  }

  /** Whether a name or author id is the person on this tab. */
  isMe(who: string) {
    return who === this.me || who === this.me.replace(/^user:/, '')
  }

  /** How an author shows in the UI: you, a person's name, an agent's name. */
  nameOf(author: string): string {
    if (author === this.me || author === 'user') return 'you'
    const agent = this.agents.find((a) => a.id === author)
    if (agent) return agent.name
    if (author.startsWith('user:')) return author.slice(5)
    const at = author.lastIndexOf('@')
    const kind = author.startsWith('ai:') ? 'assistant' : 'agent'
    if (at > 0 && this.isMe(author.slice(at + 1))) return `your ${kind}`
    return at > 0 ? `${kind} of ${author.slice(at + 1)}` : kind
  }

  private mainTimer: ReturnType<typeof setTimeout> | undefined
  /** A burst of changes on main refreshes the diff base once. */
  private scheduleMainRefresh() {
    clearTimeout(this.mainTimer)
    this.mainTimer = setTimeout(() => void this.refreshMain().catch(() => {}), 500)
  }

  /** Main moved while this tab shows a proposal: refresh the diff base. */
  private async refreshMain() {
    const main = await api.ops(this.projectID, 0, false)
    const replay = replayOperations(main.ops.map((o) => ({ seq: o.seq, op: o.op as Op })), main.head)
    this.mainDoc = replay.failure ? undefined : replay.doc
    this.mainHead = main.head
  }

  private applyLocal(op: Op, seq: number, author: string, message?: string) {
    this.focusTarget = undefined
    this.forgetFrom(seq)
    if (this.recovery) { this.replayTo(seq); return }
    try {
      const out = applyOp(this.doc, op)
      this.doc = out.doc
      this.remember(seq, out.doc)
      this.summaries.set(seq, out.summary)
      this.log = [...this.log, { seq, cmd: op.cmd, summary: message || out.summary, author, at: new Date().toISOString() }]
    } catch (e) {
      this.recovery = { seq, cmd: op.cmd, error: (e as Error).message, last_good_seq: this.head }
      this.log = [...this.log, { seq, cmd: op.cmd, summary: `recovery required: ${(e as Error).message}`, author, at: new Date().toISOString() }]
    }
    this.head = seq
    this.refresh()
  }

  private async commit(op: Op, base: number, author: string, message: string): Promise<number> {
    if (!this.connected) throw new Error('not connected to the server')
    const id = `c${++this.frameId}`
    const p = new Promise<number>((resolve, reject) => this.waiters.set(id, { resolve, reject }))
    this.sendFrame({ t: 'commit', id, base, op, author, message })
    return p
  }

  private rebuildSeq = 0
  /** The stored log has been applied: a build from here on shows the real design. */
  private replayed = false

  private refreshing = false
  private refreshAgain = false

  /** Shows the newest document after undo, redo or a peer's change. Changes that arrive during a build (a held
   *  Ctrl+Z, a burst of operations) share the next one: the revisions in between are never built. */
  private refresh() {
    if (this.refreshing) {
      this.refreshAgain = true
      return
    }
    this.refreshing = true
    void this.rebuild().finally(() => {
      this.refreshing = false
      if (!this.refreshAgain) return
      this.refreshAgain = false
      if (!this.closed) this.refresh()
    })
  }

  /** Builds the current doc in the worker and publishes meshes. */
  async rebuild(): Promise<Built | undefined> {
    const seq = ++this.rebuildSeq
    const doc = this.doc
    this.building = true
    try {
      const b = await this.kernel.build(doc)
      if (seq === this.rebuildSeq) {
        this.build = b.build
        this.meshes = b.meshes
        this.sketchLines = b.sketches
        this.board = b.board
        this.error = undefined
      }
      return b
    } catch (e) {
      if (seq === this.rebuildSeq) this.error = (e as Error).message
      return undefined
    } finally {
      if (seq === this.rebuildSeq) {
        this.building = false
        if (this.replayed) this.ready = true
      }
    }
  }

  /**
   * Runs a command. Mutations are applied, committed and built; the result
   * tells what changed and how the build went, so a model can go on
   * without another call. Queries return their answer.
   */
  run(cmd: string, args: unknown, author = 'user', opts: { expect?: number } = {}): Promise<unknown> {
    const job: Job = { author, cancelled: false }
    // Interruption cannot wait behind the task it is meant to stop.
    if (cmd === 'cancel_operation') return this.exec(cmd, args, author, opts, job)
    this.queued.add(job)
    const p = this.chain.then(() => {
      this.queued.delete(job)
      if (job.cancelled) throw new Error('queued command cancelled; read get_document before retrying')
      this.current = job
      return this.exec(cmd, args, author, opts, job).finally(() => {
        if (this.current === job) this.current = undefined
      })
    })
    this.chain = p.catch(() => undefined)
    return p
  }

  private async exec(cmd: string, args: unknown, author: string, opts: { expect?: number }, job: Job): Promise<unknown> {
    const def = command(cmd)
    if (!def) throw new Error(`unknown command "${cmd}" in this Ket tab; if the server offers it, the tab runs an older build: call reload_ui (or ask the user to reload the page)`)
    let parsed = parseArgs(def, args)
    const startDoc = this.doc, startHead = this.head
    const expectHead = () => {
      if (opts.expect !== undefined && this.head !== opts.expect)
        throw new Error(`not changed: the design is at revision ${this.head}, and this change was based on revision ${opts.expect}; someone else changed it meanwhile. Read get_document (and get_history for what changed), then retry with expect_revision ${this.head}.`)
    }

    const ctx = {
      doc: this.doc,
      projectOps: this.ops.filter((o) => o.seq <= this.head).map((o) => o.op as Op),
      projectLog: this.ops.filter((o) => o.seq <= this.head).map((o) => ({ author: o.author, name: this.nameOf(o.author), at: o.created_at, message: o.message || undefined })),
      kernel: this.kernel.api(this.doc),
      render: this.renderer,
      renderSheet: this.scene3d?.renderSheet,
      recordVideo: this.scene3d?.recordVideo,
      viewerScene: this.scene3d?.viewerScene,
      renderBoard: this.boardRenderer,
      renderSchematic: this.schematicRenderer,
      download: async (name: string, blob: Blob) => download(name, blob),
      services: { ...services, link: this.link },
      recovery: this.recovery,
      focus: (target: import('../engine/registry').FocusTarget) => { this.focusTarget = target },
      kernelFor: (doc: Doc) => this.kernel.api(doc),
      marks: this.marks,
      revision: this.head,
      interrupt: () => this.interruptOperation(author),
    }

    if (def.kind === 'query') return def.run!(ctx, parsed as never)
    if (this.recovery) throw new Error(`design recovery required at operation ${this.recovery.seq}: ${this.recovery.error}. No edits were saved. Reload with a compatible Ket build, or undo to operation ${this.recovery.last_good_seq}; use get_history to inspect the stored log.`)
    expectHead()

    parsed = (await prepareOperation(ctx, { cmd, args: parsed }, (doc) => this.kernel.api(doc))).args
    if (job.cancelled) throw new Error('operation cancelled before commit; nothing was saved')
    if (this.doc !== startDoc || this.head !== startHead) throw new Error('the design changed while this operation was being prepared; nothing was saved. Read get_document and retry against the current design.')

    const op: Op = { cmd, args: parsed }
    const out = applyOp(this.doc, op)
    return this.commitAndBuild(op, out.doc, out.summary, author, opts.expect === undefined && retryable(op))
  }

  private async commitAndBuild(op: Op, next: Doc, summary: string, author: string, retry = false): Promise<unknown> {
    this.focusTarget = undefined
    const prev = this.doc
    const base = this.head
    // Optimistic: show the change at once, roll back if the server refuses.
    this.doc = next
    let seq: number
    try {
      seq = await this.commit(op, base, author, summary)
    } catch (e) {
      // A peer may have committed while we waited for the acknowledgement.
      // Prefer server history over overwriting that peer's change with prev.
      try { await this.reload() } catch { this.doc = prev; void this.rebuild() }
      const conflict = /branch is at \d+/.test((e as Error).message)
      if (conflict && retry && !this.recovery) {
        // The op does not depend on the old design: put it on top of the new one.
        let again: ReturnType<typeof applyOp>
        try {
          again = applyOp(this.doc, op)
        } catch (err) {
          throw new Error(`not saved: someone else changed the design meanwhile, and this change no longer applies to it: ${(err as Error).message}. Read get_document and retry.`)
        }
        const report = (await this.commitAndBuild(op, again.doc, again.summary, author, false)) as Record<string, unknown>
        return { ...report, note: 'someone else changed the design meanwhile; this change was applied on top of theirs' }
      }
      if (conflict) throw new Error(`not saved: someone else changed the design meanwhile (${(e as Error).message}). Read get_document and retry against the current design.`)
      throw new Error(`not saved: ${(e as Error).message}`)
    }
    this.ops = this.ops.filter((o) => o.seq < seq)
    this.ops.push({ seq, op: op as StoredOp['op'], author, message: summary, created_at: new Date().toISOString() })
    this.forgetFrom(seq)
    if (seq === base + 1) {
      this.remember(base, prev)
      this.remember(seq, next)
    }
    this.head = seq
    this.top = seq
    this.log = [...this.log, { seq, cmd: op.cmd, summary, author, at: new Date().toISOString() }]

    const built = await this.rebuild()
    return mutationReport(summary, seq, built?.build, op)
  }

  private link = {
    publish: async (page: Blob, revision: number) => sharedLink(await api.publishLink(this.projectID, page, revision)),
    get: async () => {
      const l = await api.link(this.projectID)
      return l && sharedLink(l)
    },
    stop: () => api.deleteLink(this.projectID),
  }

  /** The current board state (with DRC on request), for drawing. */
  async boardForRender(drc: boolean): Promise<BoardState | undefined> {
    return this.kernel.api(this.doc).board({ drc })
  }

  /**
   * Stops queued and running commands: an agent's cancel stops only its
   * own, the person at this tab stops everything. The kernel restarts only
   * when the running command is one of those.
   */
  async interruptOperation(author = 'user') {
    const agent = isAgent(author)
    const stops = (j: Job) => !agent || j.author === author
    let cancelled = 0
    for (const j of this.queued) if (stops(j)) { j.cancelled = true; cancelled++ }
    const running = this.current
    // An agent leaves the others' running command alone; the person at the
    // tab stops anything, also a rebuild that is no command at all.
    if (agent && running && !stops(running)) return { cancelled, kept: `the running command of ${this.nameOf(running.author)} keeps running` }
    if (agent && !running && !this.building) return { cancelled, kept: 'nothing was running' }
    if (running) running.cancelled = true
    this.kernel.restart()
    // A command stuck outside the kernel (a network prepare) must not hold up the queue.
    if (!agent) this.chain = Promise.resolve()
    // Answer at once: a cold rebuild of a large board takes long enough for the caller to give up
    // on the cancel too. The rebuild goes on, and the next command waits for it in the queue.
    const rebuilt = this.rebuild()
    this.chain = this.chain.then(() => rebuilt).then(() => undefined, () => undefined)
    const quick = await Promise.race([rebuilt, new Promise<undefined>((r) => setTimeout(() => r(undefined), 5000))])
    return quick?.build
  }

  /**
   * Undoes the last change when it is mine (or one of my agents'). force
   * undoes anyone's: the caller asked the user first. Rejects with a
   * NotYoursError otherwise.
   */
  undo(force = false) {
    return this.moveHead('undo', force)
  }

  redo(force = false) {
    return this.moveHead('redo', force)
  }

  private moveHead(t: 'undo' | 'redo', force: boolean): Promise<number> {
    if (!this.connected) return Promise.reject(new Error('not connected to the server'))
    const id = `${t[0]}${++this.frameId}`
    const p = new Promise<number>((resolve, reject) =>
      this.waiters.set(id, {
        resolve,
        reject: (e) => reject(e.notYours ? new NotYoursError(e.message, e.notYours, t === 'redo') : e),
      }),
    )
    this.sendFrame({ t, id, base: this.head, ...(force ? { force: true } : {}) })
    return p
  }

  /** Whether the last change (the one undo would remove) is mine. */
  get lastChangeMine(): boolean {
    const last = this.ops.find((o) => o.seq === this.head)
    return !last || ownedBy(this.me)(last.author)
  }

  /** Answers a call from the server (MCP or the agent). */
  private async serveCall(f: Extract<Frame, { t: 'call' }>) {
    this.activity = { author: f.author, name: this.agents.find((a) => a.id === f.author)?.name, text: f.cmd, at: Date.now() }
    try {
      const result = await this.run(f.cmd, f.args, f.author, { expect: f.expect })
      this.sendFrame({ t: 'result', id: f.id, ok: true, result: result ?? null })
    } catch (e) {
      this.sendFrame({ t: 'result', id: f.id, ok: false, error: (e as Error).message })
    }
  }
}

const sharedLink = (l: { token: string; revision: number; updated_at: string }) => ({ url: `${location.origin}${base}/share/${l.token}`, revision: l.revision, updated_at: l.updated_at })

const services: Services = {
  async searchParts(query, limit) {
    const r = await fetch(`${base}/api/v1/parts/search?q=${encodeURIComponent(query)}&limit=${limit ?? 10}`)
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message ?? r.statusText)
    return r.json()
  },
  async getPart(lcsc) {
    const r = await fetch(`${base}/api/v1/parts/${encodeURIComponent(lcsc)}`)
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message ?? r.statusText)
    return r.json()
  },
  async offers(parts) {
    const r = await fetch(`${base}/api/v1/parts/offers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parts }) })
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message ?? r.statusText)
    return r.json()
  },
  async getModel(uuid) {
    const r = await fetch(`${base}/api/v1/models/${encodeURIComponent(uuid)}`)
    if (!r.ok) throw new Error(r.statusText)
    return r.text()
  },
  async getAsset(url) {
    const r = await fetch(`${base}/api/v1/assets?url=${encodeURIComponent(url)}`)
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message ?? r.statusText)
    return r.arrayBuffer()
  },
  async getLDraw(part) {
    const r = await fetch(`${base}/api/v1/ldraw/${encodeURIComponent(part)}`)
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message ?? r.statusText)
    return r.json()
  },
}

function download(name: string, blob: Blob): string {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return name
}
