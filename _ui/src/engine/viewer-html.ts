// The offline viewer page (export_viewer): one HTML file with the design's
// meshes and presentation as data and the bundled viewer script inlined.

import type { PackedBody } from './mesh-pack'
import type { MotionPlan } from './motion'
import type { ResolvedCallout } from './presentation'
import type { ResolvedTrace } from './traces'

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!)
/** JSON that can sit inside a <script>: no closing tag, no line separators. */
const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

export interface ViewerMotion {
  fps: number
  /** The driven parameter per frame. */
  values: number[]
  /** Per moving body: [tx, ty, tz, qx, qy, qz, qw] per frame, flattened. */
  poses: Record<string, number[]>
  /** Callout texts per frame (live values), in callout order. */
  labels: string[][]
  /** Per tour step that drives the parameter over a range: its frames over the hold. */
  steps?: (Pick<ViewerMotion, 'values' | 'poses' | 'labels'> | null)[]
}

/** What the page needs to run Try it: the motion plan with its rig, weights and the faces of each mesh. */
export interface ViewerRig {
  plan: MotionPlan
  weights: Record<string, { density?: number; kg?: number }>
  faces: Record<string, number[]>
}

export function viewerHtml(o: {
  title: string
  /** Packed meshes (mesh-pack) and the gzipped buffer as base64. */
  bodies: PackedBody[]
  meshes: string
  runtime: string
  callouts: ResolvedCallout[]
  tour: unknown[]
  traces?: (ResolvedTrace & { at: [number, number, number] })[]
  /** The motion as gzipped JSON (base64). */
  motion?: string
  /** The rig (ViewerRig) as gzipped JSON (base64). */
  rig?: string
}): string {
  const data = { title: o.title, bodies: o.bodies, meshes: o.meshes, callouts: o.callouts.map(({ template: _t, ...c }) => c), tour: o.tour, traces: o.traces ?? [], motion: o.motion, rig: o.rig }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<meta property="og:title" content="${esc(o.title)}">
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: #eaebed; font: 13px/1.4 system-ui, -apple-system, sans-serif; color: #16181b; }
  #gl { display: block; width: 100%; height: 100%; touch-action: none; }
  h1 { position: absolute; top: 14px; left: 18px; margin: 0; font-size: 15px; font-weight: 650; letter-spacing: .2px; }
  #leaders { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
  #leaders line { stroke: #16181b; stroke-opacity: .75; stroke-width: 1; }
  #leaders circle { fill: #16181b; }
  #labels { position: absolute; inset: 0; pointer-events: none; }
  .label { position: absolute; transform: translateY(-100%); padding: 2px 6px; background: rgba(255,255,255,.95); border: 1px solid #c9cbd0; font: 600 11px ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; }
  #caption { position: absolute; left: 50%; bottom: 56px; max-width: 70%; transform: translate(-50%, 8px); padding: 8px 16px; background: rgba(16,17,19,.82); color: #fff; font-size: 16px; font-weight: 600; text-align: center; opacity: 0; pointer-events: none; }
  #caption.on { opacity: 1; transform: translate(-50%, 0); transition: opacity .6s cubic-bezier(.16,1,.3,1), transform .6s cubic-bezier(.16,1,.3,1); }
  #chip { position: absolute; top: 14px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 7px; height: 22px; padding: 0 11px; border: 1px solid #d9dbdf; background: rgba(255,255,255,.95); font: 600 9.5px system-ui, sans-serif; letter-spacing: 1.3px; cursor: pointer; user-select: none; }
  #chip:empty { display: none; }
  #chip i { display: block; width: 6px; height: 6px; border-radius: 50%; background: #d6182b; }
  #chip.on i { animation: blink 1.2s steps(2) infinite; }
  @keyframes blink { 50% { opacity: 0; } }
  .ctl { position: absolute; bottom: 14px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 8px; padding: 4px 10px; background: rgba(255,255,255,.92); border: 1px solid #d9dbdf; font-size: 11px; }
  .ctl button { font: 600 11px system-ui, sans-serif; border: 1px solid #c9cbd0; background: #fff; padding: 2px 8px; cursor: pointer; }
  .ctl a { font-weight: 600; color: inherit; padding: 2px 4px; white-space: nowrap; }
  .ctl a[hidden] { display: none; }
  .ctl:not(:has(button:not([hidden]), a:not([hidden]), label:not([hidden]))) { display: none; }
  #panel { position: absolute; top: 14px; right: 14px; width: 232px; max-height: calc(100% - 80px); overflow-y: auto; box-sizing: border-box; padding: 10px; background: rgba(255,255,255,.95); border: 1px solid #c9cbd0; font-size: 12px; }
  #panel[hidden] { display: none; }
  #panel b { display: block; margin-bottom: 6px; }
  #panel .row { display: flex; align-items: center; gap: 6px; margin: 5px 0; }
  #panel .row > span:first-child { flex: 1; }
  #panel .row.wide { display: block; }
  #panel .row.wide > div { display: flex; justify-content: space-between; }
  #panel input[type=range] { width: 100%; margin: 3px 0; }
  #panel button { font: 600 11px system-ui, sans-serif; border: 1px solid #c9cbd0; background: #fff; padding: 3px 8px; cursor: pointer; }
  #panel button.on { background: #fbff81; border-color: #222220; }
  #panel button.stop { width: 100%; margin-top: 8px; padding: 6px; background: #c4372f; border-color: #8f251f; color: #fff; }
  #panel output { font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; }
  #panel .read { margin-top: 8px; padding-top: 6px; border-top: 1px solid #e3e4e7; }
  .foot { position: absolute; right: 14px; bottom: 12px; font-size: 10.5px; color: #6b6f76; }
  @media (prefers-reduced-motion: reduce) { #caption.on { transition: none; } #chip.on i { animation: none; } }
</style>
</head>
<body>
<canvas id="gl"></canvas>
<svg id="leaders" aria-hidden="true"></svg>
<div id="labels"></div>
<h1>${esc(o.title)}</h1>
<div id="chip" role="button" tabindex="0"></div>
<div id="caption" role="status" aria-live="polite"></div>
<div class="ctl"><button id="try" type="button" hidden>try it</button><button id="play" type="button" hidden>▶ play</button><a id="ar" hidden>view in AR</a><label id="explode-ctl">explode <input id="explode" type="range" min="0" max="1" step="0.01" value="0"></label></div>
<div id="panel" aria-label="Control panel" hidden></div>
<div class="foot">drag to orbit · scroll to zoom · made with Ket</div>
<script>window.KET_VIEWER = ${json(data)}</script>
<script type="module">${o.runtime.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`
}
