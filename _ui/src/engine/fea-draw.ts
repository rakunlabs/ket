// FEA results as a picture: a von Mises colour map on a plane cut through the
// voxel mesh (usually through the hottest spot), with a colour bar in MPa,
// the maximum marked and, optionally, the deformed outline (displacement
// scaled up). The slice itself is pure data (feaSlice) so it can be tested
// without a canvas; drawFeaSlice needs one (browser main thread or worker).

import { type VoxelGrid, elementIndex, nodeIndex } from './fea'

export type Axis = 'X' | 'Y' | 'Z'

export interface FeaSlice {
  axis: Axis
  /** Plane position along axis, mm (snapped to the middle of an element layer). */
  at: number
  /** In-plane axes: u to the right, v up. */
  axes: [Axis, Axis]
  /** Cells along u, v. */
  n: [number, number]
  h: [number, number]
  origin: [number, number]
  /** 1 where the cell (element of the cut layer) is solid; index i + nu·j. */
  solid: Uint8Array
  /** Nodal von Mises (MPa) at (nu+1)·(nv+1) corners, the cut layer's two node planes averaged. NaN where unused. */
  vm: Float64Array
  /** Nodal in-plane displacement, mm. */
  du: Float64Array
  dv: Float64Array
  /** Largest stress on this plane and where (u, v). */
  sliceMax: { value: number; at: [number, number] }
}

const PLANE: Record<Axis, [number, number, number]> = { X: [1, 2, 0], Y: [0, 2, 1], Z: [0, 1, 2] }
const NAMES: Axis[] = ['X', 'Y', 'Z']

/** The cut of the voxel field at `at` along axis (the element layer containing it). */
export function feaSlice(g: VoxelGrid, vonMises: Float64Array, u: Float64Array, axis: Axis, at: number): FeaSlice {
  const [a, b, c] = PLANE[axis]
  const layers = g.n[c]
  const l = Math.min(layers - 1, Math.max(0, Math.floor((at - g.origin[c]) / g.h[c])))
  const nu = g.n[a]
  const nv = g.n[b]
  const solid = new Uint8Array(nu * nv)
  const idx = [0, 0, 0]
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      idx[a] = i
      idx[b] = j
      idx[c] = l
      solid[i + nu * j] = g.solid[elementIndex(g, idx[0], idx[1], idx[2])]
    }
  const W = nu + 1
  const vm = new Float64Array(W * (nv + 1)).fill(NaN)
  const du = new Float64Array(W * (nv + 1))
  const dv = new Float64Array(W * (nv + 1))
  let best = -1
  let bestAt: [number, number] = [0, 0]
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      let s = 0
      let cnt = 0
      let su = 0
      let sv = 0
      for (const k of [l, l + 1]) {
        idx[a] = i
        idx[b] = j
        idx[c] = k
        const n = nodeIndex(g, idx[0], idx[1], idx[2])
        if (Number.isNaN(vonMises[n])) continue
        s += vonMises[n]
        su += u[3 * n + a]
        sv += u[3 * n + b]
        cnt++
      }
      if (!cnt) continue
      const p = i + W * j
      vm[p] = s / cnt
      du[p] = su / cnt
      dv[p] = sv / cnt
      if (vm[p] > best) {
        best = vm[p]
        bestAt = [g.origin[a] + i * g.h[a], g.origin[b] + j * g.h[b]]
      }
    }
  return {
    axis,
    at: g.origin[c] + (l + 0.5) * g.h[c],
    axes: [NAMES[a], NAMES[b]],
    n: [nu, nv],
    h: [g.h[a], g.h[b]],
    origin: [g.origin[a], g.origin[b]],
    solid,
    vm,
    du,
    dv,
    sliceMax: { value: best, at: bestAt },
  }
}

/** The plane for the picture: normal to the axis that is neither the body's longest direction nor the main displacement, so bending shows in the view. */
export function pictureAxis(g: VoxelGrid, dispVector: [number, number, number]): Axis {
  const ext = [0, 1, 2].map((d) => g.n[d] * g.h[d])
  const long = ext.indexOf(Math.max(...ext))
  const mag = dispVector.map(Math.abs)
  mag[long] = -1
  const bend = mag.indexOf(Math.max(...mag))
  if (Math.max(...mag) > 1e-12) return NAMES[3 - long - bend]
  // Pure stretching along the long axis: look across the thinnest direction.
  const rest = [0, 1, 2].filter((d) => d !== long).sort((p, q) => ext[p] - ext[q])
  return NAMES[rest[0]]
}

/** Blue → cyan → green → yellow → red, t in 0..1. */
export function stressColor(t: number): [number, number, number] {
  const stops: [number, number, number][] = [
    [40, 60, 190],
    [30, 170, 220],
    [60, 190, 90],
    [240, 210, 40],
    [215, 40, 30],
  ]
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1)
  const i = Math.min(stops.length - 2, Math.floor(x))
  const f = x - i
  return [0, 1, 2].map((d) => Math.round(stops[i][d] + (stops[i + 1][d] - stops[i][d]) * f)) as [number, number, number]
}

export interface FeaPictureInfo {
  title: string
  /** Colour scale top (the body's max von Mises), MPa. */
  max: number
  /** The body's max von Mises point in plane coordinates, and whether it lies on this plane. */
  maxAt?: { uv: [number, number]; onPlane: boolean; label: string }
  yieldMPa?: number
  /** Deformed outline scale (× displacement), 0 or undefined for none. */
  deformScale?: number
}

const sigs = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toPrecision(2))

/** PNG (base64) of the slice, size px on its long side; undefined without a canvas. */
export async function drawFeaSlice(s: FeaSlice, info: FeaPictureInfo, size = 900): Promise<string | undefined> {
  if (typeof OffscreenCanvas === 'undefined') return undefined
  const [nu, nv] = s.n
  const W = nu + 1
  const k = info.deformScale ?? 0
  // Extent: the cut plus the deformed outline.
  let [x0, y0, x1, y1] = [s.origin[0], s.origin[1], s.origin[0] + nu * s.h[0], s.origin[1] + nv * s.h[1]]
  if (k)
    for (let p = 0; p < s.vm.length; p++) {
      if (Number.isNaN(s.vm[p])) continue
      const x = s.origin[0] + (p % W) * s.h[0] + k * s.du[p]
      const y = s.origin[1] + Math.floor(p / W) * s.h[1] + k * s.dv[p]
      x0 = Math.min(x0, x)
      y0 = Math.min(y0, y)
      x1 = Math.max(x1, x)
      y1 = Math.max(y1, y)
    }
  const pad = Math.max(x1 - x0, y1 - y0) * 0.04 + 1
  x0 -= pad
  y0 -= pad
  x1 += pad
  y1 += pad
  const w = x1 - x0
  const h = y1 - y0
  const head = 52
  const bar = 110
  const scale = (size - 20 - bar) / Math.max(w, h)
  const pw = Math.ceil(w * scale)
  const ph = Math.ceil(h * scale)
  const cw = pw + 20 + bar
  const ch = Math.max(ph, 260) + 20 + head
  const canvas = new OffscreenCanvas(cw, ch)
  const g = canvas.getContext('2d')!
  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, cw, ch)
  const X = (x: number) => 10 + (x - x0) * scale
  const Y = (y: number) => head + 10 + (y1 - y) * scale
  const max = info.max > 0 ? info.max : 1

  // Colour map: per pixel, bilinear in the cell's four nodal values (undeformed), or flat per cell on the deformed shape.
  if (!k) {
    const img = g.createImageData(pw, ph)
    for (let py = 0; py < ph; py++) {
      const y = y1 - (py + 0.5) / scale
      const fj = (y - s.origin[1]) / s.h[1]
      const j = Math.floor(fj)
      if (j < 0 || j >= nv) continue
      for (let px = 0; px < pw; px++) {
        const x = x0 + (px + 0.5) / scale
        const fi = (x - s.origin[0]) / s.h[0]
        const i = Math.floor(fi)
        if (i < 0 || i >= nu || !s.solid[i + nu * j]) continue
        const a = fi - i
        const b = fj - j
        const p = i + W * j
        const v = (1 - a) * (1 - b) * s.vm[p] + a * (1 - b) * s.vm[p + 1] + (1 - a) * b * s.vm[p + W] + a * b * s.vm[p + W + 1]
        const [r, gg, bb] = stressColor(v / max)
        const o = 4 * (px + pw * py)
        img.data[o] = r
        img.data[o + 1] = gg
        img.data[o + 2] = bb
        img.data[o + 3] = 255
      }
    }
    // putImageData ignores compositing, so draw it on a layer first.
    const layer = new OffscreenCanvas(pw, ph)
    layer.getContext('2d')!.putImageData(img, 0, 0)
    g.drawImage(layer, 10, head + 10)
  }

  // Boundary edges of the cut (cell sides against empty cells), undeformed and deformed.
  const edges: [number, number][] = []
  const solidAt = (i: number, j: number) => i >= 0 && j >= 0 && i < nu && j < nv && s.solid[i + nu * j] === 1
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      if (!solidAt(i, j)) continue
      const p = i + W * j
      if (!solidAt(i, j - 1)) edges.push([p, p + 1])
      if (!solidAt(i, j + 1)) edges.push([p + W, p + W + 1])
      if (!solidAt(i - 1, j)) edges.push([p, p + W])
      if (!solidAt(i + 1, j)) edges.push([p + 1, p + W + 1])
    }
  const at = (p: number, d: number): [number, number] => [s.origin[0] + (p % W) * s.h[0] + d * s.du[p], s.origin[1] + Math.floor(p / W) * s.h[1] + d * s.dv[p]]
  if (k) {
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        if (!solidAt(i, j)) continue
        const p = i + W * j
        const v = (s.vm[p] + s.vm[p + 1] + s.vm[p + W] + s.vm[p + W + 1]) / 4
        const [r, gg, bb] = stressColor(v / max)
        g.fillStyle = `rgb(${r},${gg},${bb})`
        g.strokeStyle = g.fillStyle
        g.lineWidth = 0.6
        g.beginPath()
        for (const [n, q] of [p, p + 1, p + W + 1, p + W].entries()) {
          const [x, y] = at(q, k)
          if (n) g.lineTo(X(x), Y(y))
          else g.moveTo(X(x), Y(y))
        }
        g.closePath()
        g.fill()
        g.stroke()
      }
    g.strokeStyle = '#9aa0a8'
    g.setLineDash([4, 3])
    g.lineWidth = 1
    g.beginPath()
    for (const [p, q] of edges) {
      g.moveTo(X(at(p, 0)[0]), Y(at(p, 0)[1]))
      g.lineTo(X(at(q, 0)[0]), Y(at(q, 0)[1]))
    }
    g.stroke()
    g.setLineDash([])
  }
  g.strokeStyle = '#222'
  g.lineWidth = 1.2
  g.beginPath()
  for (const [p, q] of edges) {
    g.moveTo(X(at(p, k)[0]), Y(at(p, k)[1]))
    g.lineTo(X(at(q, k)[0]), Y(at(q, k)[1]))
  }
  g.stroke()

  // The maximum.
  const mark = info.maxAt?.onPlane ? info.maxAt.uv : s.sliceMax.at
  if (s.sliceMax.value >= 0) {
    const mx = X(mark[0])
    const my = Y(mark[1])
    g.strokeStyle = '#000'
    g.lineWidth = 2
    g.beginPath()
    g.arc(mx, my, 7, 0, 2 * Math.PI)
    g.moveTo(mx - 11, my)
    g.lineTo(mx + 11, my)
    g.moveTo(mx, my - 11)
    g.lineTo(mx, my + 11)
    g.stroke()
    const label = info.maxAt?.onPlane ? `max ${sigs(info.max)} MPa` : `plane max ${sigs(s.sliceMax.value)} MPa`
    g.font = 'bold 12px system-ui, sans-serif'
    const tw = g.measureText(label).width
    const lx = Math.min(mx + 12, 10 + pw - tw - 4)
    const ly = my - 12 < head + 14 ? my + 24 : my - 12
    g.fillStyle = 'rgba(255,255,255,0.85)'
    g.fillRect(lx - 2, ly - 12, tw + 4, 16)
    g.fillStyle = '#000'
    g.fillText(label, lx, ly)
  }

  // Colour bar.
  const bx = 20 + pw + 14
  const by = head + 20
  const bh = Math.max(ph, 260) - 30
  for (let y = 0; y < bh; y++) {
    const [r, gg, bb] = stressColor(1 - y / bh)
    g.fillStyle = `rgb(${r},${gg},${bb})`
    g.fillRect(bx, by + y, 18, 1)
  }
  g.strokeStyle = '#444'
  g.lineWidth = 1
  g.strokeRect(bx, by, 18, bh)
  g.font = '11px system-ui, sans-serif'
  g.fillStyle = '#333'
  for (let t = 0; t <= 5; t++) {
    const y = by + bh - (t / 5) * bh
    g.fillRect(bx + 18, y, 4, 1)
    g.fillText(sigs((max * t) / 5), bx + 24, y + 4)
  }
  g.fillText('von Mises', bx - 4, by - 14)
  g.fillText('MPa', bx - 4, by - 2)
  if (info.yieldMPa !== undefined) {
    if (info.yieldMPa <= max) {
      const y = by + bh - (info.yieldMPa / max) * bh
      g.fillStyle = '#000'
      g.fillRect(bx - 4, y - 1, 26, 2)
      g.fillText('yield', bx + 24, y - 6)
    } else {
      g.fillStyle = '#555'
      g.fillText(`yield ${sigs(info.yieldMPa)}`, bx - 4, by + bh + 16)
    }
  }

  g.fillStyle = '#222'
  g.font = '15px system-ui, sans-serif'
  g.fillText(info.title, 10, 22)
  g.font = '12px system-ui, sans-serif'
  g.fillStyle = '#555'
  const sub = `section ${s.axis} = ${Math.round(s.at * 100) / 100} mm   ${s.axes[0]} →  ${s.axes[1]} ↑${k ? `   deformed ×${sigs(k)} (dashed: unloaded)` : ''}${info.maxAt && !info.maxAt.onPlane ? `   body max ${info.maxAt.label} is off this plane` : ''}`
  g.fillText(sub, 10, 42)

  const blob = await canvas.convertToBlob({ type: 'image/png' })
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let str = ''
  for (let i = 0; i < bytes.length; i += 0x8000) str += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(str)
}
