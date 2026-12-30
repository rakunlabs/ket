// Client of the kernel worker. Builds are serialized: the worker keeps the
// last built document, so queries always run against what was built last.

import type { Doc, Selector } from '../engine/doc'
import type { BuildResult, CheckResult, EdgeInfo, FaceInfo, MeshData, SketchFrame, SketchLines } from '../engine/kernel'
import type { View } from '../engine/drawing'
import type { AutorouteOptions, AutorouteResult, BrickReport, KernelAPI, ProfileSource, SweepOptions } from '../engine/registry'
import type { MotionPlan } from '../engine/motion'
import type { SolvedSketch } from '../engine/sketch'
import type { BeamSpec } from '../engine/strength'
import type { FeaSpec } from '../engine/kernel/fea'
import type { AssemblyOptions, AssemblyReport } from '../engine/kernel/assembly-check'
import type { FastenerPart } from '../engine/kernel/holes'
import type { BoardState } from '../engine/pcb/state'
import type { WorkerRequest } from '../engine/worker'
import { type SentMesh, restoreMeshes } from '../engine/mesh-transfer'
import { base } from './api'

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

type Req = WorkerRequest extends infer T ? (T extends { id: number } ? Omit<T, 'id'> : never) : never

export interface Built {
  build: BuildResult
  meshes: MeshData[]
  sketches: SketchLines[]
  board?: BoardState
  /** Bytes of the worker's OpenCascade heap after the build. */
  heap?: number
  /** Names the worker's board state: the same revision is the same board, and is not sent again. */
  boardRev?: string
}

/** WebAssembly memory never shrinks: past this the worker is replaced before the next build. */
export const HEAP_LIMIT = 1024 * 1024 * 1024

export class KernelClient {
  private worker!: Worker
  private generation = 0
  private closed = false
  private failed = false
  private pending = new Map<number, Pending>()
  private nextId = 1
  private queue: Promise<unknown> = Promise.resolve()
  /** A build and its following query are one transaction, including dry runs. */
  private documentQueue: Promise<unknown> = Promise.resolve()
  /** The doc the worker holds right now. */
  private builtDoc: Doc | undefined
  private lastBuilt: Built | undefined
  /** The board with DRC for a build, asked for by renders and reports of one revision. */
  private checked: { rev: string; board: BoardState | undefined } | undefined

  constructor() {
    this.startWorker()
  }

  private startWorker() {
    this.failed = false
    this.worker = new Worker(new URL('../engine/worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const p = this.pending.get(ev.data.id)
      if (!p) return
      this.pending.delete(ev.data.id)
      clearTimeout(p.timer)
      if (ev.data.ok) p.resolve(ev.data.result)
      else p.reject(new Error(ev.data.error))
    }
    this.worker.onerror = (ev) => {
      // Do not loop forever if the worker script itself fails to load.
      // The next explicit request will start a fresh worker.
      this.restart(`kernel worker failed: ${ev.message}; retry to start a fresh kernel`, false)
    }
  }

  restart(reason = 'operation cancelled; the kernel was restarted, saved operations are preserved', start = true) {
    if (this.closed) return
    this.generation++
    this.worker.terminate()
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(reason)) }
    this.pending.clear()
    this.builtDoc = undefined
    this.lastBuilt = undefined
    this.checked = undefined
    this.queue = Promise.resolve()
    this.documentQueue = Promise.resolve()
    this.failed = !start
    if (start) this.startWorker()
  }

  dispose() {
    this.closed = true
    this.generation++
    this.worker.terminate()
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('the project was closed')) }
    this.pending.clear()
    this.builtDoc = undefined
    this.lastBuilt = undefined
    this.checked = undefined
  }

  private send<T>(req: Req): Promise<T> {
    const generation = this.generation
    const run = () =>
      new Promise<T>((resolve, reject) => {
        if (this.closed || generation !== this.generation) return reject(new Error('operation cancelled or project closed; retry against the current design'))
        if (this.failed) this.startWorker()
        const id = this.nextId++
        const timeout = req.type === 'autoroute' ? ((req.opts.timeout ?? 180) + 60) * 1000 : 5 * 60 * 1000
        const timer = setTimeout(() => this.restart(`${req.type} exceeded ${Math.round(timeout / 1000)} seconds; the kernel was restarted. Saved operations are preserved; inspect get_document and retry with simpler geometry.`), timeout)
        this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
        this.worker.postMessage({ ...req, id })
      })
    const p = this.queue.then(run, run)
    this.queue = p.catch(() => undefined)
    return p
  }

  /** Builds doc unless it is the one built last. */
  build(doc: Doc): Promise<Built> {
    return this.atomic(() => this.buildDocument(doc))
  }

  private atomic<T>(work: () => Promise<T>): Promise<T> {
    const generation = this.generation
    const result = this.documentQueue.then(() => {
      if (this.closed || generation !== this.generation) throw new Error('operation cancelled or project closed; retry against the current design')
      return work()
    })
    this.documentQueue = result.catch(() => undefined)
    return result
  }

  private async buildDocument(doc: Doc): Promise<Built> {
    if (this.builtDoc === doc && this.lastBuilt) return this.lastBuilt
    // Between documents nothing else is queued (builds and queries run one at a time): a fresh worker loses
    // only its caches, and this build fills them again.
    if ((this.lastBuilt?.heap ?? 0) > HEAP_LIMIT && !this.pending.size) {
      this.worker.terminate()
      this.startWorker()
      this.builtDoc = undefined
      this.lastBuilt = undefined
      this.checked = undefined
    }
    // structuredClone through postMessage; $state proxies must be unwrapped.
    const plain = JSON.parse(JSON.stringify(doc)) as Doc
    // What this page holds from the build before is not copied over again: unchanged bodies and an unchanged board.
    const held = this.lastBuilt
    const sent = await this.send<Omit<Built, 'meshes'> & { meshes: SentMesh[] }>({ type: 'build', doc: plain, assets: `${location.origin}${base}/api/v1/assets`, have: held ? { meshes: held.meshes.map((m) => m.key), board: held.boardRev } : undefined })
    let out: Built
    try {
      out = { ...sent, meshes: restoreMeshes(sent.meshes, held?.meshes ?? []), board: sent.boardRev && sent.boardRev === held?.boardRev ? held.board : sent.board }
    } catch (e) {
      // Ask for everything next time.
      this.builtDoc = undefined
      this.lastBuilt = undefined
      throw e
    }
    this.builtDoc = doc
    this.lastBuilt = out
    return out
  }

  /** A KernelAPI bound to doc, for commands. */
  api(doc: Doc, onBuilt?: (b: Built) => void): KernelAPI {
    const query = <T>(req: Req): Promise<T> => this.atomic(async () => {
      const b = await this.buildDocument(doc)
      onBuilt?.(b)
      return this.send<T>(req)
    })
    return {
      build: () => this.atomic(async () => { const b = await this.buildDocument(doc); onBuilt?.(b); return b.build }),
      faces: (name: string, selector?: Selector) => query<FaceInfo[]>({ type: 'faces', name, selector }),
      edges: (name: string, selector?: Selector) => query<EdgeInfo[]>({ type: 'edges', name, selector }),
      connectors: (name: string, selector?: Selector, limit?: number) => query<Record<string, unknown>>({ type: 'connectors', name, selector, limit }),
      measure: (name: string, other?: string) => query<Record<string, unknown>>({ type: 'measure', name, other }),
      element: (name: string, kind: 'face' | 'edge', index: number) => query<Record<string, unknown>>({ type: 'element', name, kind, index }),
      meshFacet: (name: string, point: [number, number, number]) => query<Record<string, unknown>>({ type: 'mesh_facet', name, point }),
      elementsBetween: (a: { name: string; face?: number; edge?: number }, b: { name: string; face?: number; edge?: number }) => query<Record<string, unknown>>({ type: 'elements_between', a, b }),
      dimensionContext: (sketches: string[], mated: string[]) => query<import('../engine/dimensions').DimensionContext>({ type: 'dimension_context', sketches, mated }),
      between: async (a: string | [number, number, number], b: string | [number, number, number]) =>
        query<Record<string, unknown>>({ type: 'between', a, b }),
      checks: () => query<CheckResult[]>({ type: 'checks' }),
      massProps: (items: { name: string; density?: number; from?: string }[]) => query<Record<string, unknown>[]>({ type: 'mass', items }),
      solids: (name: string) => query<Record<string, unknown>[]>({ type: 'solids', name }),
      update3MF: (pairs: { body: string; object: string }[]) => query<{ blob: Blob; file: string; replaced: string[]; also_changed: string[] }>({ type: 'update3mf', pairs }),
      section: (names: string[], axis: 'X' | 'Y' | 'Z', at: number) => query<{ bodies: Record<string, unknown>[]; image?: string }>({ type: 'section', names, axis, at }),
      sketch: (name: string) => query<SolvedSketch>({ type: 'sketch', name }),
      // The build already answered with the board: a route preview on every pointer move, the board view and
      // reports read that one instead of having megabytes copied from the worker again.
      board: (o?: { drc?: boolean }) => this.atomic(async () => {
        const b = await this.buildDocument(doc)
        onBuilt?.(b)
        if (!o?.drc || !b.boardRev) return b.board
        // The same board revision has the same violations.
        if (this.checked?.rev !== b.boardRev) this.checked = { rev: b.boardRev, board: await this.send<BoardState | undefined>({ type: 'board', drc: true }) }
        return this.checked.board
      }),
      export: (format: 'step' | 'stl' | '3mf', names: string[], models, placed) => query<Blob>({ type: 'export', format, names, models, placed }),
      printPlan: (opts) => query({ type: 'print_plan', opts }),
      gears: () => query<Record<string, unknown>[]>({ type: 'gears' }),
      motion: () => query<MotionPlan>({ type: 'motion' }),
      simulate: (seconds, samples, trials) => query<Record<string, unknown>>({ type: 'simulate', seconds, samples, trials }),
      tryIt: (spec) => query<Record<string, unknown>>({ type: 'try', spec }),
      runRig: (spec) => query<Record<string, unknown>>({ type: 'rig', spec }),
      game: (opts) => query({ type: 'game', opts }),
      sweep: (opts: SweepOptions) => query<Record<string, unknown>>({ type: 'sweep', opts }),
      mechanisms: () => query<Record<string, unknown>[]>({ type: 'mechanisms' }),
      bricks: () => query<BrickReport[]>({ type: 'bricks' }),
      autoroute: (opts: AutorouteOptions) => query<AutorouteResult>({ type: 'autoroute', opts }),
      views: (names: string[], views: string[]) => query<View[]>({ type: 'views', names, views }),
      profile: (source: ProfileSource) => query<{ loops: [number, number][][]; frame?: SketchFrame }>({ type: 'profile', source }),
      flat: (body: string, instance?: number) => query<Awaited<ReturnType<KernelAPI['flat']>>>({ type: 'flat', body, instance }),
      beam: (spec: BeamSpec) => query<Record<string, unknown>>({ type: 'beam', spec }),
      fea: (spec: FeaSpec) => query<Record<string, unknown>>({ type: 'fea', spec }),
      assembly: (opts?: AssemblyOptions) => query<AssemblyReport>({ type: 'assembly', opts }),
      holes: (name?: string) => query<{ holes: Record<string, unknown>[]; fasteners: Record<string, FastenerPart[]> }>({ type: 'holes', name }),
    }
  }
}
