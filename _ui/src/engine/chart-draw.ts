// Draws a chart (charts.ts) on a 2D canvas: one panel per chart, a line per
// series, min/max ticks, and a cursor at the driven parameter's value with
// the series' values there. Used by render, review_sheet, record_video and
// the chart query; the viewport draws the same data as SVG.

import type { ChartData } from './charts'
import { chartValueAt } from './charts'

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2))

/**
 * Series in the same unit share a scale when their ranges are alike (within
 * a factor of 3), so they compare directly; a small one next to a big one
 * (a geneva wheel's 180° next to its drive's 720°) gets its own scale, or it
 * would draw as a flat line.
 */
function sharesScale(d: ChartData, a: number, b: number): boolean {
  const sa = d.series[a]
  const sb = d.series[b]
  if (sa.unit !== sb.unit) return false
  const big = Math.max(sa.span, sb.span)
  const small = Math.min(sa.span, sb.span)
  return big < 1e-9 || small * 3 >= big
}

/** A y mapping per series (index → value → px), shared between series that share a scale. */
export function seriesScales(d: ChartData, py: number, ph: number): (i: number) => (v: number) => number {
  const groups: number[][] = []
  d.series.forEach((_, i) => {
    const g = groups.find((gr) => sharesScale(d, gr[0], i))
    if (g) g.push(i)
    else groups.push([i])
  })
  const maps = new Map<number, (v: number) => number>()
  for (const gr of groups) {
    let lo = Math.min(...gr.map((i) => d.series[i].min))
    let hi = Math.max(...gr.map((i) => d.series[i].max))
    if (hi - lo < 1e-9) {
      lo -= 1
      hi += 1
    }
    const m = (hi - lo) * 0.08
    const f = (v: number) => py + ph - ((v - (lo - m)) / (hi - lo + 2 * m)) * ph
    for (const i of gr) maps.set(i, f)
  }
  return (i) => maps.get(i)!
}

/** One chart in the box (x, y, w, h); cursor is the driven parameter value to mark (or none). */
export function drawChart(g: Ctx2D, d: ChartData, x: number, y: number, w: number, h: number, cursor?: number, opts: { font?: number; panel?: boolean } = {}) {
  const f = opts.font ?? Math.max(10, Math.round(h / 14))
  if (opts.panel !== false) {
    g.fillStyle = 'rgba(255, 255, 255, 0.92)'
    g.fillRect(x, y, w, h)
    g.strokeStyle = '#d9dbdf'
    g.lineWidth = 1
    g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
  }
  // Title, then one legend line per series (its value at the cursor), then the plot.
  const legendH = f * 1.15 * d.series.length
  const head = f * 1.7 + legendH
  const left = f * 3.6
  const right = f * 0.8
  const bottom = f * 1.8
  const px = x + left
  const py = y + head
  const pw = w - left - right
  const ph = h - head - bottom
  g.fillStyle = '#16181b'
  g.font = `600 ${f}px system-ui, sans-serif`
  g.textAlign = 'left'
  g.fillText(d.title, x + f * 0.6, y + f * 1.2)

  const x0 = d.x[0]
  const x1 = d.x[d.x.length - 1]
  const X = (v: number) => px + ((v - x0) / (x1 - x0 || 1)) * pw
  const Yof = seriesScales(d, py, ph)

  // Frame, zero line of the first unit, x ticks at the ends.
  g.strokeStyle = '#e6e8eb'
  g.lineWidth = 1
  g.strokeRect(px + 0.5, py + 0.5, pw, ph)
  g.fillStyle = '#6b6f76'
  g.font = `${Math.round(f * 0.85)}px system-ui, sans-serif`
  g.textAlign = 'left'
  g.fillText(fmt(x0), px, py + ph + f * 1.1)
  g.textAlign = 'right'
  g.fillText(`${fmt(x1)} ${d.param}`, px + pw, py + ph + f * 1.1)
  const first = d.series[0]
  if (first) {
    const Y = Yof(0)
    g.fillText(fmt(first.max), px - 3, Y(first.max) + f * 0.35)
    g.fillText(fmt(first.min), px - 3, Y(first.min) + f * 0.35)
  }

  d.series.forEach((s, si) => {
    const Y = Yof(si)
    g.strokeStyle = s.color
    g.lineWidth = Math.max(1.5, f / 7)
    g.beginPath()
    s.y.forEach((v, i) => (i ? g.lineTo(X(d.x[i]), Y(v)) : g.moveTo(X(d.x[i]), Y(v))))
    g.stroke()
  })

  // Legend: one line per series, its value at the cursor (or its span), and its own range when it has its own scale.
  g.textAlign = 'left'
  g.font = `${Math.round(f * 0.85)}px ui-monospace, SFMono-Regular, Menlo, monospace`
  const own = d.series.length > 1 && d.series.some((s, i) => i > 0 && (s.unit !== d.series[0].unit || !sharesScale(d, 0, i)))
  d.series.forEach((s, i) => {
    const v = cursor !== undefined && cursor >= x0 && cursor <= x1 ? chartValueAt(d, i, cursor) : undefined
    const range = own ? `  [${fmt(s.min)}…${fmt(s.max)}]` : ''
    g.fillStyle = s.color
    g.fillText(`■ ${s.label}  ${v !== undefined ? fmt(v) : `Δ${fmt(s.span)}`}${s.unit}${range}`, x + f * 0.6, y + f * 1.7 + f * 1.15 * (i + 0.75))
  })

  if (cursor !== undefined && cursor >= x0 && cursor <= x1) {
    const cx = X(cursor)
    g.strokeStyle = '#16181b'
    g.globalAlpha = 0.5
    g.setLineDash([3, 3])
    g.beginPath()
    g.moveTo(cx, py)
    g.lineTo(cx, py + ph)
    g.stroke()
    g.setLineDash([])
    g.globalAlpha = 1
    d.series.forEach((s, i) => {
      const Y = Yof(i)
      g.fillStyle = s.color
      g.beginPath()
      g.arc(cx, Y(chartValueAt(d, i, cursor)), Math.max(2.5, f / 4), 0, Math.PI * 2)
      g.fill()
    })
  }
  g.textAlign = 'start'
}

/** Charts stacked in the bottom-right corner of an image of size (w, h). */
export function drawChartStack(g: Ctx2D, charts: ChartData[], w: number, h: number, cursor?: number, bottomPad = 0) {
  if (!charts.length) return
  const cw = Math.round(Math.min(w * 0.36, 420))
  const ch = Math.round(Math.min(h * 0.24, 200))
  const gap = 8
  charts.slice(0, 3).forEach((c, i) => {
    drawChart(g, c, w - cw - gap, h - bottomPad - (ch + gap) * (i + 1), cw, ch, cursor)
  })
}

/** A chart alone as a PNG (base64), for the chart query. */
export async function chartImage(d: ChartData, w = 720, h = 300, cursor?: number): Promise<string | undefined> {
  if (typeof OffscreenCanvas === 'undefined') return undefined
  const c = new OffscreenCanvas(w, h)
  const g = c.getContext('2d')!
  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, w, h)
  drawChart(g, d, 0, 0, w, h, cursor, { font: 14, panel: false })
  const blob = await c.convertToBlob({ type: 'image/png' })
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
