// The offline viewer page (export_viewer): one HTML file with the design's
// meshes and presentation as data and the bundled viewer script inlined.

import type { PackedBody } from './mesh-pack'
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
}): string {
  const data = { title: o.title, bodies: o.bodies, meshes: o.meshes, callouts: o.callouts.map(({ template: _t, ...c }) => c), tour: o.tour, traces: o.traces ?? [], motion: o.motion }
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
  .ctl:not(:has(button:not([hidden]), label:not([hidden]))) { display: none; }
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
<div class="ctl"><button id="play" type="button" hidden>▶ play</button><label id="explode-ctl">explode <input id="explode" type="range" min="0" max="1" step="0.01" value="0"></label></div>
<div class="foot">drag to orbit · scroll to zoom · made with Ket</div>
<script>window.KET_VIEWER = ${json(data)}</script>
<script type="module">${o.runtime.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`
}
