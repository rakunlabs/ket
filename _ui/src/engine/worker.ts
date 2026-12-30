// The kernel worker: OpenCascade runs here so the UI stays responsive.
// Messages are {id, type, ...}; answers are {id, ok, result | error}.

import * as R from 'replicad'
import { GcsWrapper, init_planegcs_module } from '@salusoft89/planegcs'
import gcsWasmUrl from '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url'
import init from 'replicad-opencascadejs'
import wasmUrl from 'replicad-opencascadejs/wasm?url'
import Manifold from 'manifold-3d'
import manifoldWasmUrl from 'manifold-3d/manifold.wasm?url'

import type { Doc, Selector } from './doc'
import type { AutorouteOptions, PlacedBodies, PrintPlanOptions, ProfileSource, SweepOptions } from './registry'
import type { RigSpec, TrySpec } from './kernel/motion-run'
import type { BeamSpec } from './strength'
import type { FeaSpec } from './kernel/fea'
import type { GameExportOptions } from './kernel/game'
import type { AssemblyOptions } from './kernel/assembly-check'
import { type BuildResult, Kernel } from './kernel'
import { BuildCache, BuildStore } from './build-store'
import { meshTransfer } from './mesh-transfer'
import { setGcs } from './sketch'
import { setManifoldLib } from './mesh-body'
import { FONT_FILES, registerFont } from './fonts'
import fontRegular from '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff?url'
import fontBold from '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-700-normal.woff?url'
import nedoWeights from 'nedo-web-sim/assets/weights/nedo-2026-12-05.fp32.nedw?url'
import { setSoftWeights } from './soft-world'

setSoftWeights(new URL(nedoWeights, import.meta.url))

let kernel: Kernel | undefined
let doc: Doc | undefined
let last: BuildResult | undefined

// Built geometry from earlier openings. The script's name carries a hash of
// the code, so another version of Ket does not read this one's shapes; the
// dev server has no such hash and always builds.
const store = import.meta.env.DEV ? Promise.resolve(undefined) : BuildStore.open(self.location.pathname.split('/').pop()!)

// A board state the page already holds is not sent again: it is the largest answer of a build on a routed
// board, and most builds (a parameter, a body, an appearance) do not change it. Revisions are per worker.
const boardNonce = Math.random().toString(36).slice(2)
const boardRevs = new WeakMap<object, string>()
let boardRevCount = 0
function boardRev(state: { ratsnest: object }): string {
  let rev = boardRevs.get(state.ratsnest)
  if (!rev) boardRevs.set(state.ratsnest, (rev = `${boardNonce}:${++boardRevCount}`))
  return rev
}

const fontUrls: Record<keyof typeof FONT_FILES, string> = { regular: fontRegular, bold: fontBold }

const ready = (async () => {
  const [oc, gcs, manifold] = await Promise.all([
    init({ locateFile: () => wasmUrl }),
    init_planegcs_module({ locateFile: () => gcsWasmUrl }),
    Manifold({ locateFile: () => manifoldWasmUrl }),
  ])
  R.setOC(oc)
  manifold.setup()
  setManifoldLib(manifold)
  setGcs(new GcsWrapper(new gcs.GcsSystem()))
  // Text features need the fonts; a missing font only fails those features.
  await Promise.all(
    Object.entries(fontUrls).map(async ([name, url]) => {
      try {
        await registerFont(name as keyof typeof FONT_FILES, await (await fetch(url)).arrayBuffer())
      } catch (e) {
        console.warn(`font ${name} failed to load`, e)
      }
    }),
  )
  kernel = new Kernel()
})()

export type WorkerRequest =
  | { id: number; type: 'build'; doc: Doc; assets?: string; have?: { meshes?: string[]; board?: string } }
  | { id: number; type: 'faces'; name: string; selector?: Selector }
  | { id: number; type: 'edges'; name: string; selector?: Selector }
  | { id: number; type: 'connectors'; name: string; selector?: Selector; limit?: number }
  | { id: number; type: 'measure'; name: string; other?: string }
  | { id: number; type: 'element'; name: string; kind: 'face' | 'edge'; index: number }
  | { id: number; type: 'dimension_context'; sketches: string[]; mated: string[] }
  | { id: number; type: 'mesh_facet'; name: string; point: [number, number, number] }
  | { id: number; type: 'elements_between'; a: { name: string; face?: number; edge?: number }; b: { name: string; face?: number; edge?: number } }
  | { id: number; type: 'checks' }
  | { id: number; type: 'mass'; items: { name: string; density?: number; from?: string }[] }
  | { id: number; type: 'solids'; name: string }
  | { id: number; type: 'update3mf'; pairs: { body: string; object: string }[] }
  | { id: number; type: 'section'; names: string[]; axis: 'X' | 'Y' | 'Z'; at: number }
  | { id: number; type: 'between'; a: string | [number, number, number]; b: string | [number, number, number] }
  | { id: number; type: 'sketch'; name: string }
  | { id: number; type: 'board'; drc?: boolean }
  | { id: number; type: 'export'; format: 'step' | 'stl' | '3mf'; names: string[]; models?: Record<string, string>; placed?: PlacedBodies }
  | { id: number; type: 'print_plan'; opts: PrintPlanOptions }
  | { id: number; type: 'gears' }
  | { id: number; type: 'motion' }
  | { id: number; type: 'simulate'; seconds: number; samples: number; trials?: import('./kernel/motion-run').TrialSpec }
  | { id: number; type: 'try'; spec: TrySpec }
  | { id: number; type: 'rig'; spec: RigSpec }
  | { id: number; type: 'game'; opts: GameExportOptions }
  | { id: number; type: 'sweep'; opts: SweepOptions }
  | { id: number; type: 'mechanisms' }
  | { id: number; type: 'bricks' }
  | { id: number; type: 'views'; names: string[]; views: string[] }
  | { id: number; type: 'profile'; source: ProfileSource }
  | { id: number; type: 'flat'; body: string; instance?: number }
  | { id: number; type: 'beam'; spec: BeamSpec }
  | { id: number; type: 'fea'; spec: FeaSpec }
  | { id: number; type: 'assembly'; opts?: AssemblyOptions }
  | { id: number; type: 'holes'; name?: string }
  | { id: number; type: 'autoroute'; opts: AutorouteOptions }

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data
  try {
    await ready
    const k = kernel!
    let result: unknown
    const transfer: Transferable[] = []
    switch (req.type) {
      case 'build': {
        doc = req.doc
        // Import features: download what is not loaded yet (cached by the server).
        const timing: Record<string, number> = {}
        let t0 = performance.now()
        const want = k.missingImports(doc)
        if (want.length && req.assets) {
          await Promise.all(
            want.map(async (url) => {
              try {
                const r = await fetch(`${req.assets}?url=${encodeURIComponent(url)}`)
                if (!r.ok) {
                  const msg = ((await r.json().catch(() => ({}))) as { message?: string }).message ?? r.statusText
                  // The server could not reach the source (502/504) or is busy: worth another try; a refusal is not.
                  await k.loadImport(url, new Error(`download ${url}: ${msg}`), r.status >= 500 && r.status !== 501)
                } else await k.loadImport(url, await r.arrayBuffer())
              } catch (e) {
                await k.loadImport(url, new Error(`download ${url}: ${(e as Error).message}`), true)
              }
            }),
          )
        }
        if (want.length) timing.imports = Math.round(performance.now() - t0)
        await k.prepareImports(doc)
        t0 = performance.now()
        const kept = await store
        if (kept) {
          k.store ??= new BuildCache()
          const want = k.storeKeys(doc)
          if (want.shapes.length || want.meshes.length) await kept.load(k.store, want.shapes, want.meshes)
          timing.stored = Math.round(performance.now() - t0)
          t0 = performance.now()
        }
        last = k.build(doc)
        timing.build = Math.round(performance.now() - t0)
        t0 = performance.now()
        const { meshes: out, transfer: meshBuffers } = meshTransfer(k.meshes(last), new Set(req.have?.meshes))
        timing.mesh = Math.round(performance.now() - t0)
        transfer.push(...meshBuffers)
        const sketches = k.sketchLines(doc)
        for (const s of sketches) transfer.push(s.lines.buffer, s.construction.buffer)
        t0 = performance.now()
        const board = k.boardState(doc)
        timing.board = Math.round(performance.now() - t0)
        last.timing = timing
        const rev = board ? boardRev(board) : undefined
        result = { build: last, meshes: out, sketches, board: rev && rev === req.have?.board ? undefined : board, boardRev: rev, heap: (R.getOC() as unknown as { wasmMemory?: WebAssembly.Memory }).wasmMemory?.buffer.byteLength }
        break
      }
      case 'faces':
        result = k.faces(req.name, req.selector)
        break
      case 'edges':
        result = k.edges(req.name, req.selector)
        break
      case 'connectors':
        result = k.connectors(req.name, req.selector, req.limit)
        break
      case 'measure':
        result = k.measure(req.name, req.other)
        break
      case 'element':
        result = k.element(req.name, req.kind, req.index)
        break
      case 'dimension_context':
        result = k.dimensionContext(req.sketches, req.mated)
        break
      case 'mesh_facet':
        result = k.meshFacet(req.name, req.point)
        break
      case 'elements_between':
        result = k.elementsBetween(req.a, req.b)
        break
      case 'sketch':
        result = k.sketchReport(req.name)
        break
      case 'board':
        result = doc ? k.boardState(doc, { drc: req.drc }) : undefined
        break
      case 'between':
        result = k.between(req.a, req.b)
        break
      case 'checks':
        if (doc && k.store) {
          const pairs = k.storePairKeys(doc)
          if (pairs.length) await (await store)?.load(k.store, [], [], pairs)
        }
        result = doc ? k.checks(doc) : []
        break
      case 'solids':
        result = k.listSolids(req.name)
        break
      case 'update3mf':
        if (!doc) throw new Error('nothing is built yet')
        result = await k.update3MF(doc, req.pairs)
        break
      case 'section':
        result = await k.sectionImage(req.names, req.axis, req.at)
        break
      case 'export':
        result = await k.export(req.format, req.names, req.models, req.placed)
        break
      case 'try':
        result = await k.tryIt(doc!, req.spec)
        break
      case 'rig':
        result = await k.runRig(doc!, req.spec)
        break
      case 'print_plan':
        result = k.printPlan(req.opts)
        break
      case 'gears':
        result = k.gearReport()
        break
      case 'motion':
        result = doc ? k.motion(doc) : undefined
        break
      case 'simulate':
        result = doc ? await k.simulate(doc, req.seconds, req.samples, req.trials) : undefined
        break
      case 'game': {
        const r = await k.game(req.opts)
        transfer.push(r.glb.buffer as ArrayBuffer)
        result = r
        break
      }
      case 'sweep':
        result = doc ? await k.sweep(doc, req.opts) : undefined
        break
      case 'mechanisms':
        result = k.mechanismReport()
        break
      case 'bricks':
        result = k.brickReport()
        break
      case 'views':
        result = k.views(req.names, req.views)
        break
      case 'profile':
        result = k.profile(req.source)
        break
      case 'flat':
        result = k.flat(req.body, req.instance)
        break
      case 'beam':
        result = k.beam(req.spec)
        break
      case 'fea':
        result = await k.fea(req.spec)
        break
      case 'assembly':
        if (!doc) throw new Error('nothing is built yet')
        result = k.assembly(doc, req.opts)
        break
      case 'holes':
        result = k.holeReport(req.name)
        break
      case 'mass':
        result = k.massProps(req.items)
        break
      case 'autoroute':
        if (!doc) throw new Error('nothing is built yet')
        result = await k.autoroute(doc, req.opts)
        break
    }
    ;(self as unknown as Worker).postMessage({ id: req.id, ok: true, result }, transfer)
    if (k.store) void store.then((s) => s?.save(k.store!))
  } catch (e) {
    ;(self as unknown as Worker).postMessage({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) })
  }
}
