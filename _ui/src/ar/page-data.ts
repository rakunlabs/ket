// What the AR page takes from a published viewer page: its data, never its
// code. The published page comes from a browser and is not trusted; the AR
// page runs on Ket's own origin.

import type { PackedBody } from '../engine/mesh-pack'

export interface PageData {
  title: string
  bodies: PackedBody[]
  meshes: string
  /** gzipped JSON (ViewerMotion), base64. */
  motion?: string
}

const START = '<script>window.KET_VIEWER = '

export function readPage(html: string): PageData {
  const from = html.indexOf(START)
  // viewerHtml escapes every "<" of the data, so the next tag ends it.
  const to = from < 0 ? -1 : html.indexOf('</script>', from)
  if (to < 0) throw new Error('This link does not hold a Ket design.')
  const d = JSON.parse(html.slice(from + START.length, to)) as PageData
  if (!Array.isArray(d.bodies) || !d.bodies.length || typeof d.meshes !== 'string') throw new Error('This design has no bodies to show.')
  return d
}

type V3 = [number, number, number]

/** Box of the bodies as designed, mm. */
export function boxOf(bodies: Pick<PackedBody, 'min' | 'max'>[]): { min: V3; max: V3 } {
  const pick = (f: (...v: number[]) => number, k: 'min' | 'max') => [0, 1, 2].map((i) => f(...bodies.map((b) => b[k][i]))) as V3
  return { min: pick(Math.min, 'min'), max: pick(Math.max, 'max') }
}

/** mm with Z up → metres with Y up: where the turned model goes so its bottom centre is the origin. */
export function footOffset({ min, max }: { min: V3; max: V3 }): V3 {
  return [-(min[0] + max[0]) / 2000, -min[2] / 1000, (min[1] + max[1]) / 2000]
}
