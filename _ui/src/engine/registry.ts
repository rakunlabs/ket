// Command registry: the one list of everything that can be done to a
// project. The UI and MCP clients both go through it.
//
// A command validates its arguments with zod. Mutations return the next
// document; the session records {cmd, args} in the op log, and replaying
// the log rebuilds the document. Queries read the document or the kernel.

import { z } from 'zod'

import type { Doc, Selector, Track, Via } from './doc'
import type { View } from './drawing'
import type { BuildResult, CheckResult, EdgeInfo, FaceInfo, Kernel, MeshData, SketchFrame } from './kernel'
import type { MotionPlan } from './motion'
import type { BoardState } from './pcb/state'
import type { PrintPlacement, PrintPlan } from './print-plan'
import type { RouteQuality } from './pcb/route-metrics'
import type { Connector } from './ldraw'
import type { ReplayFailure } from './operations'
import type { SolvedSketch } from './sketch'
import type { RigSpec, TrialSpec, TrySpec } from './kernel/motion-run'
import type { BeamSpec } from './strength'
import type { FeaSpec } from './kernel/fea'
import type { GameExportOptions, GameExportResult } from './kernel/game'
import type { AssemblyOptions, AssemblyReport } from './kernel/assembly-check'
import type { FastenerPart } from './kernel/holes'

export type Kind = 'mutate' | 'query'

/**
 * The kernel as commands see it: always async, because in the browser it
 * runs in a worker. Every call works on the document of the context.
 */
export interface KernelAPI {
  build(): Promise<BuildResult>
  faces(name: string, selector?: Selector): Promise<FaceInfo[]>
  edges(name: string, selector?: Selector): Promise<EdgeInfo[]>
  /** Connector frames of a body's faces (flat: center + normal; cylinder: axis, radius), its std_part connectors and its mate. */
  connectors(name: string, selector?: Selector, limit?: number): Promise<Record<string, unknown>>
  measure(name: string, other?: string): Promise<Record<string, unknown>>
  /** The flat patch of a triangle-mesh body at a surface point: size, area, normal, wall. */
  meshFacet(name: string, point: [number, number, number]): Promise<Record<string, unknown>>
  /** Distance, angle and axis spacing between two faces or edges (by index). */
  elementsBetween(a: { name: string; face?: number; edge?: number }, b: { name: string; face?: number; edge?: number }): Promise<Record<string, unknown>>
  /** Where sketch dimensions sit and how mated features moved (get_dimensions, render dimensions). */
  dimensionContext(sketches: string[], mated: string[]): Promise<import('./dimensions').DimensionContext>
  /** Sizes of one face or edge of a body by index (as list_faces / list_edges number them). */
  element(name: string, kind: 'face' | 'edge', index: number): Promise<Record<string, unknown>>
  between(a: string | [number, number, number], b: string | [number, number, number]): Promise<Record<string, unknown>>
  checks(): Promise<CheckResult[]>
  /** Volume, mass, center of mass and inertia of bodies; density per body in g/cm³ (undefined: volume only). */
  massProps(items: { name: string; density?: number; from?: string }[]): Promise<Record<string, unknown>[]>
  /** The separate solids of a body: index, box, center, volume. */
  solids(name: string): Promise<Record<string, unknown>[]>
  /** The slicer 3MF an import came from, with some objects replaced by bodies. */
  update3MF(pairs: { body: string; object: string }[]): Promise<{ blob: Blob; file: string; replaced: string[]; also_changed: string[] }>
  /** Cross-sections of bodies by a plane. */
  section(names: string[], axis: 'X' | 'Y' | 'Z', at: number): Promise<{ bodies: Record<string, unknown>[]; image?: string }>
  sketch(name: string): Promise<SolvedSketch & { frame?: SketchFrame; frame_error?: string }>
  /** The resolved board with DRC and ratsnest; undefined without a PCB. */
  board(opts?: { drc?: boolean }): Promise<BoardState | undefined>
  /** placed: bodies as they lie on a print plate (STL, 3MF) instead of as built. */
  export(format: 'step' | 'stl' | '3mf', names: string[], models?: Record<string, string>, placed?: PlacedBodies): Promise<Blob>
  /** Lays bodies on a printer's bed without changing them. */
  printPlan(opts: PrintPlanOptions): Promise<PrintPlan>
  /** Solved gears: placement, sizes, ratios, warnings. */
  gears(): Promise<Record<string, unknown>[]>
  /** What Play moves. */
  motion(): Promise<MotionPlan>
  /** Runs physics headless; where loose bodies go. */
  simulate(seconds: number, samples: number, trials?: TrialSpec): Promise<Record<string, unknown>>
  /** Pushes and pulls the design as a physical object (try_it). */
  tryIt(spec: TrySpec): Promise<Record<string, unknown>>
  /** Operates the control panel headless (run_controls). */
  runRig(spec: RigSpec): Promise<Record<string, unknown>>
  /** Bodies as a GLB scene for game engines: budgeted meshes, LODs, colliders, textures, animation. */
  game(opts: GameExportOptions): Promise<GameExportResult>
  /** Steps the driven parameter and reports bodies that overlap. */
  sweep(opts: SweepOptions): Promise<Record<string, unknown>>
  /** Solved cams, geneva drives and belts. */
  mechanisms(): Promise<Record<string, unknown>[]>
  /** Placed bricks: part, pose and world connectors (or the error that stopped one). */
  bricks(): Promise<BrickReport[]>
  /** Routes the board with the built-in autorouter (in the kernel worker). */
  autoroute(opts: AutorouteOptions): Promise<AutorouteResult>
  /** Hidden-line views of bodies (front, top, right, ..., iso) as polylines in mm. */
  views(names: string[], views: string[]): Promise<View[]>
  /** A flat 2D outline (a sketch, or a face of a body) as closed polylines in its own (u, v), mm. */
  profile(source: ProfileSource): Promise<{ loops: [number, number][][]; frame?: SketchFrame }>
  /** The flat pattern of a sheet metal body: outline loops, bend lines, bend table. */
  flat(body: string, instance?: number): Promise<Record<string, unknown> & { loops: [number, number][][]; bends: { line: [[number, number], [number, number]]; label: string }[] }>
  /** A beam check (beam theory) against the built model. */
  beam(spec: BeamSpec): Promise<Record<string, unknown>>
  /** Linear-static voxel FEA of a body (fea query). */
  fea(spec: FeaSpec): Promise<Record<string, unknown>>
  /** What holds each part (check_assembly): floating bodies, open hole axes, unfastened contacts, board mounting. */
  assembly(opts?: AssemblyOptions): Promise<AssemblyReport>
  /** Hole features with their axes (list_holes; name '' for none) and the parts of each built fasteners feature. */
  holes(name?: string): Promise<{ holes: Record<string, unknown>[]; fasteners: Record<string, FastenerPart[]> }>
}

/** A placed brick as the bricks query answers it. */
export interface BrickReport {
  name: string
  part?: string
  title?: string
  /** Row-major rotation and translation (mm). */
  pose?: { r: number[]; t: [number, number, number] }
  connectors?: Connector[]
  bbox?: [[number, number, number], [number, number, number]]
  error?: string
}

export type PlacedBodies = Record<string, Pick<PrintPlacement, 'q' | 't'>>

export interface PrintPlanOptions {
  items: { name: string; bodies: string[]; down?: [number, number, number] }[]
  bed: [number, number, number]
  gap?: number
}

/** What export_dxf takes the outline from. */
export type ProfileSource = { sketch: string } | { feature: string; face: Selector }

export interface AutorouteOptions {
  timeout?: number
  /** Nets left to pours. */
  skip?: string[]
  /** Only these nets (their old copper is replaced; the rest stays as obstacles). */
  nets?: string[]
  /** Seconds for the optimizer pass (rip up and reroute nets with vias or long detours); 0 = off, default 5. */
  optimize?: number
}

export interface AutorouteResult {
  tracks: Track[]
  vias: Via[]
  nets: number
  seconds: number
  unrouted: string[]
  /** Nets routed except for some pins (no path reached them): net → REF.PIN. */
  partial?: Record<string, string[]>
  /** Why pins could not be reached: net → notes naming the walled-in pin and the nets around it. */
  blocked?: Record<string, string[]>
  /** Solver runs (it reroutes with larger keepouts where DRC found new copper too close). */
  rounds: number
  /** DRC problems the new copper still has. */
  violations: string[]
  /** Length, vias, corners (90°, acute), stubs and worst detour of the new copper. */
  quality?: RouteQuality
  /** What the clean-up removed and the nets the optimizer rerouted. */
  cleaned?: { vias: number; stubs: number; hops: number; joined: number; optimized: string[] }
}

export interface SweepOptions {
  from?: number
  to?: number
  steps?: number
  bodies?: string[]
  ignore?: [string, string][]
  min_volume?: number
}

/** Wraps an in-process Kernel (Node, tests) as a KernelAPI for doc. */
export function localKernel(kernel: Kernel, doc: Doc): KernelAPI {
  let built: BuildResult | undefined
  const build = async () => (built ??= (await kernel.prepareImports(doc), kernel.build(doc)))
  return {
    build,
    faces: async (n, s) => (await build(), kernel.faces(n, s)),
    edges: async (n, s) => (await build(), kernel.edges(n, s)),
    connectors: async (n, s, l) => (await build(), kernel.connectors(n, s, l ?? 60)),
    measure: async (n, o) => (await build(), kernel.measure(n, o)),
    element: async (n, kind, i) => (await build(), kernel.element(n, kind, i)),
    dimensionContext: async (s, m) => (await build(), kernel.dimensionContext(s, m)),
    elementsBetween: async (a, b) => (await build(), kernel.elementsBetween(a, b)),
    meshFacet: async (n, p) => (await build(), kernel.meshFacet(n, p)),
    between: async (a, b) => (await build(), kernel.between(a, b)),
    checks: async () => (await build(), kernel.checks(doc)),
    massProps: async (items) => (await build(), kernel.massProps(items)),
    solids: async (n) => (await build(), kernel.listSolids(n)),
    update3MF: async (pairs) => (await build(), kernel.update3MF(doc, pairs)),
    section: async (names, axis, at) => (await build(), kernel.sectionImage(names, axis, at)),
    sketch: async (n) => (await build(), kernel.sketchReport(n)),
    board: async (o) => (await build(), kernel.boardState(doc, o)),
    export: async (f, names, models, placed) => (await build(), kernel.export(f, names, models, placed)),
    printPlan: async (o) => (await build(), kernel.printPlan(o)),
    gears: async () => (await build(), kernel.gearReport()),
    motion: async () => (await build(), kernel.motion(doc)),
    simulate: async (s, n, t) => (await build(), kernel.simulate(doc, s, n, t)),
    tryIt: async (s) => (await build(), kernel.tryIt(doc, s)),
    runRig: async (s) => (await build(), kernel.runRig(doc, s)),
    game: async (o) => (await build(), kernel.game(o)),
    sweep: async (o) => (await build(), kernel.sweep(doc, o)),
    mechanisms: async () => (await build(), kernel.mechanismReport()),
    bricks: async () => (await build(), kernel.brickReport()),
    autoroute: async (o) => (await build(), kernel.autoroute(doc, o)),
    views: async (n, v) => (await build(), kernel.views(n, v)),
    profile: async (s) => (await build(), kernel.profile(s)),
    flat: async (b, i) => (await build(), kernel.flat(b, i)),
    beam: async (s) => (await build(), kernel.beam(s)),
    fea: async (s) => (await build(), kernel.fea(s)),
    assembly: async (o) => (await build(), kernel.assembly(doc, o)),
    holes: async (n) => (await build(), kernel.holeReport(n)),
  }
}

/** A kernel for another variant of the document (isolated, never shown). */
export function configKernel(ctx: Ctx, doc: Doc): KernelAPI {
  if (ctx.kernelFor) return ctx.kernelFor(doc)
  throw new Error('working on another configuration needs an open project session; use_configuration first')
}

/** What a command can use while running. */
export interface Ctx {
  doc: Doc
  /** Applied, prepared operations at the current head, without user/server metadata. */
  projectOps?: Op[]
  /** Who made each applied operation and when (same order as projectOps). */
  projectLog?: { author: string; name?: string; at: string; message?: string }[]
  /** The document is the last good prefix, not the full stored history. */
  recovery?: ReplayFailure
  focus?(target: FocusTarget): void
  /** Places the user marked in this tab's 3D view, oldest first; only in the browser. */
  marks?: import('./marks').Mark[]
  /** Isolated document context for dry runs; never commits or updates the UI. */
  kernelFor?(doc: Doc): KernelAPI
  revision?: number
  /** Interrupts only the local executor; saved operations are never undone. */
  interrupt?(): Promise<BuildResult | { cancelled: number; kept: string } | undefined>
  kernel: KernelAPI
  /** Renders views of the current model; only in the browser. */
  render?(opts: RenderOptions): Promise<{ images: { mime: string; data: string }[]; views: string[] }>
  /** Renders the 2D board; only in the browser. */
  renderBoard?(opts: BoardRenderOptions): Promise<{ images: { mime: string; data: string }[] }>
  /** Renders tiles (one view each) into one labelled grid image; only in the browser. */
  renderSheet?(tiles: RenderOptions[], cols: number): Promise<{ mime: string; data: string }>
  /** The 3D view as data for the offline viewer (meshes, part models); only in the browser. */
  viewerScene?(opts?: { rig?: boolean }): Promise<ViewerScene>
  /** Records frames drawn by frame(t) for duration s at fps into a video; only in the browser. */
  recordVideo?(opts: { duration: number; fps: number; width: number; height: number; frame: (t: number) => RenderOptions }): Promise<Blob>
  /** Renders the schematic; only in the browser. */
  renderSchematic?(size: number, sheet?: string): Promise<{ images: { mime: string; data: string }[] }>
  /** Saves a file for the user (export); only in the browser. */
  download?(name: string, blob: Blob): Promise<string>
  /** Server services (parts catalog, autorouter). */
  services?: Services
}

export interface FocusTarget {
  view: '3d' | 'pcb' | 'sch'
  objects: string[]
  /** What the view selects: a component ref on the PCB, a body in 3D. */
  select?: string
  at?: [number, number]
  side?: 'top' | 'bottom'
}

export interface Services {
  searchParts(query: string, limit?: number): Promise<unknown[]>
  /** Raw EasyEDA component response. */
  getPart(lcsc: string): Promise<unknown>
  /** EasyEDA OBJ text of a 3D model. */
  getModel?(uuid: string): Promise<string>
  /** An official LDraw part with all its subfiles (LEGO-compatible bricks). */
  getLDraw?(part: string): Promise<{ part: string; main: string; files: Record<string, string> }>
  /** The bytes of an uploaded file (ket:asset/...) or of one from an allowed host. */
  getAsset?(url: string): Promise<ArrayBuffer>
  /** The project's public link: publish a page (HTML) at it, read it, end it. */
  link?: {
    publish(page: Blob, revision: number): Promise<SharedLink>
    get(): Promise<SharedLink | null>
    stop(): Promise<void>
  }
  /** Price and stock for quantities (LCSC → pieces); refreshed daily. */
  offers?(parts: Record<string, number>): Promise<Offer[]>
}

export interface SharedLink {
  url: string
  revision: number
  updated_at: string
}

export interface Offer {
  lcsc: string
  mpn?: string
  basic: boolean
  stock?: number
  min?: number
  step?: number
  /** USD per piece at the ordered quantity. */
  unit?: number
  order: number
  checked: string
  error?: string
}

/** The 3D view as data for the offline viewer: what the viewport draws, and the viewer's script. */
export interface ViewerScene {
  bodies: { name: string; color: string; opacity: number; metalness: number; roughness: number; vertices: Float32Array; triangles: Uint32Array; explode?: [number, number, number]; faceGroups?: Uint32Array; colors?: Float32Array }[]
  /** The bundled viewer runtime (three.js included), inlined into the page. */
  runtime: string
}

export interface BoardRenderOptions {
  size: number
  side: 'top' | 'bottom'
  ratsnest: boolean
  highlight?: string[]
  violations?: { at?: [number, number] }[]
  /** Copper layers to draw, the first in front (default all). */
  layers?: string[]
}

export interface RenderOptions {
  views: string[]
  size: number
  highlight?: string[]
  hide?: string[]
  edges?: boolean
  /** Write each shown board part's ref (and other named bodies) next to it in the image. */
  labels?: boolean | string[]
  /** Frame the camera on these bodies (the rest stay drawn around them). */
  focus?: string[]
  /** Draw only these bodies solid; every other body is a faint ghost (board parts are left out). */
  isolate?: string[]
  /** Leader labels: the body they point at, an optional anchor (world mm, as built) and the text. */
  callouts?: { body: string; at?: [number, number, number]; text: string }[]
  /** Paths of points over the motion (world mm), drawn as lines; a dot marks where the point is in this frame. */
  traces?: { name: string; color: string; points: [number, number, number][]; at?: [number, number, number] }[]
  /** Charts (sampled) drawn in the bottom-right corner, with a cursor at chartCursor (the driven parameter's value). */
  charts?: import('./charts').ChartData[]
  chartCursor?: number
  /** Body poses relative to where they were built (motion samples), applied before offsets. */
  poses?: Record<string, { t: [number, number, number]; q: [number, number, number, number] }>
  /** Section with the kept side chosen by flip instead of facing the camera. */
  sectionFlip?: boolean
  /** Text in the top-left corner instead of the view name. */
  title?: string
  /** A caption across the bottom of the image. */
  caption?: string
  /** Camera direction (unit vector, Z up) instead of a named view. */
  direction?: [number, number, number]
  section?: { axis: 'X' | 'Y' | 'Z'; at: number }
  /** normal (CAD), realistic (materials, no edges), wireframe or xray. */
  shading?: 'normal' | 'realistic' | 'wireframe' | 'xray' | 'sketch'
  /** Modules of the plan to draw as a sketch, with their names. */
  plan?: import('./plan').DrawnModule[]
  /** Body name → display offset (exploded view). */
  offsets?: Record<string, [number, number, number]>
  /** Only the board, its parts and copper (no enclosure or other bodies). */
  boardOnly?: boolean
  /** Dimension lines to draw (world mm, as built): overall sizes and placed feature dimensions. */
  dims?: import('./dimensions').DimLine[]
}

export interface MutateOut {
  doc: Doc
  /** Short summary for the op log and the model. */
  summary: string
}

export interface CommandDef<S extends z.ZodType = z.ZodType> {
  name: string
  group: string
  kind: Kind
  description: string
  args: S
  examples?: z.input<S>[]
  /** Mutations: compute the next document. Must be pure. */
  apply?(doc: Doc, args: z.output<S>): MutateOut
  /**
   * Mutations that need the outside world (a part's footprint, the
   * autorouter) resolve it here, before apply. The returned arguments are
   * what the op log records, so replay stays pure and deterministic.
   */
  prepare?(ctx: Ctx, args: z.output<S>): Promise<z.output<S>>
  /** Argument fields filled by prepare; hidden from tool schemas. */
  internal?: string[]
  /** Queries: compute an answer. */
  run?(ctx: Ctx, args: z.output<S>): unknown | Promise<unknown>
}

const registry = new Map<string, CommandDef>()

export function define<S extends z.ZodType>(def: CommandDef<S>): CommandDef<S> {
  if (registry.has(def.name)) throw new Error(`command ${def.name} is defined twice`)
  if (def.kind === 'mutate' && !def.apply) throw new Error(`mutation ${def.name} needs apply`)
  if (def.kind === 'query' && !def.run) throw new Error(`query ${def.name} needs run`)
  registry.set(def.name, def as unknown as CommandDef)
  return def
}

export function command(name: string): CommandDef | undefined {
  return registry.get(name)
}

export function commands(): CommandDef[] {
  return [...registry.values()]
}

/** Turns a zod error into one line per problem with its path. */
export function argError(name: string, err: z.ZodError): string {
  const lines = err.issues.map((i) => {
    const path = i.path.length ? i.path.join('.') : '(arguments)'
    return `${path}: ${i.message}`
  })
  return `invalid arguments for ${name}:\n- ${lines.join('\n- ')}`
}

export function parseArgs(def: CommandDef, args: unknown): unknown {
  const r = def.args.safeParse(args ?? {})
  if (!r.success) throw new Error(argError(def.name, r.error))
  return r.data
}

/** One recorded operation: a command and its validated arguments. */
export type Op = { cmd: string; args: unknown }

/** They do not change what is built, or (batch, whole designs) bring their own count. */
const UNCOUNTED = new Set(['set_description', 'set_readme', 'set_version', 'set_display_units', 'batch', 'import_project', 'restore_version'])

/** Replays one op onto a document. Throws if the op no longer applies. */
export function applyOp(doc: Doc, op: Op): MutateOut {
  const def = registry.get(op.cmd)
  if (!def) throw new Error(`unknown command "${op.cmd}"`)
  if (def.kind !== 'mutate') throw new Error(`${op.cmd} is a query and cannot be applied`)
  const out = def.apply!(doc, parseArgs(def, op.args) as never)
  if (!out.doc.meta.releases || out.doc === doc || UNCOUNTED.has(op.cmd)) return out
  return { ...out, doc: { ...out.doc, meta: { ...out.doc.meta, changes: (doc.meta.changes ?? 0) + 1 } } }
}

export type { CheckResult, MeshData }
