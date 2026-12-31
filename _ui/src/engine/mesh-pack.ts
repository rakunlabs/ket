// Packs meshes small for the offline viewer page: positions quantized to
// 16 bits inside each body's box (0.01 mm on a 650 mm part), indices as
// 16 bits where they fit, no normals (the page computes them), and the
// whole buffer gzipped with the browser's CompressionStream. Unpacked by
// the page with DecompressionStream; no library on either side.

export interface PackedBody {
  name: string
  color: string
  opacity: number
  metalness: number
  roughness: number
  explode?: [number, number, number]
  /** Box the positions are quantized in. */
  min: [number, number, number]
  max: [number, number, number]
  /** Byte offsets into the unpacked buffer. */
  pos: number
  count: number
  idx: number
  tris: number
  wide: boolean
  /** Byte offset of the vertex colors (Uint8 sRGB × 3), when the body has more than one color. */
  rgb?: number
}

/** One buffer: per body its quantized positions (Uint16 × 3) then indices (Uint16 or Uint32), 4-byte aligned. */
export function packMeshes(bodies: { name: string; color: string; opacity: number; metalness: number; roughness: number; explode?: [number, number, number]; vertices: Float32Array; triangles: Uint32Array; colors?: Float32Array }[]): { meta: PackedBody[]; buffer: Uint8Array } {
  const meta: PackedBody[] = []
  let size = 0
  const align = (n: number) => (n + 3) & ~3
  for (const b of bodies) {
    const count = b.vertices.length / 3
    const wide = count > 65535
    size = align(size) + count * 6
    size = align(size) + b.triangles.length * (wide ? 4 : 2)
    if (b.colors) size = align(size) + count * 3
  }
  const buffer = new Uint8Array(align(size))
  let o = 0
  for (const b of bodies) {
    const v = b.vertices
    const count = v.length / 3
    const min: [number, number, number] = [Infinity, Infinity, Infinity]
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < v.length; i += 3)
      for (let k = 0; k < 3; k++) {
        if (v[i + k] < min[k]) min[k] = v[i + k]
        if (v[i + k] > max[k]) max[k] = v[i + k]
      }
    if (!count) for (let k = 0; k < 3; k++) min[k] = max[k] = 0
    o = align(o)
    const pos = o
    const q = new Uint16Array(buffer.buffer, o, count * 3)
    for (let i = 0; i < v.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const span = max[k] - min[k]
        q[i + k] = span > 0 ? Math.round(((v[i + k] - min[k]) / span) * 65535) : 0
      }
    o += count * 6
    o = align(o)
    const idx = o
    const wide = count > 65535
    if (wide) new Uint32Array(buffer.buffer, o, b.triangles.length).set(b.triangles)
    else new Uint16Array(buffer.buffer, o, b.triangles.length).set(b.triangles)
    o += b.triangles.length * (wide ? 4 : 2)
    let rgb: number | undefined
    if (b.colors) {
      o = align(o)
      rgb = o
      // -1: this corner has the body's own color.
      const own = /^#[0-9a-f]{6}$/i.test(b.color) ? [1, 3, 5].map((i) => parseInt(b.color.slice(i, i + 2), 16)) : [169, 170, 162]
      for (let i = 0; i < count * 3; i++) buffer[o + i] = b.colors[i - (i % 3)] < 0 ? own[i % 3] : Math.round(b.colors[i] * 255)
      o += count * 3
    }
    meta.push({
      name: b.name,
      color: b.color,
      opacity: b.opacity,
      metalness: b.metalness,
      roughness: b.roughness,
      ...(b.explode ? { explode: b.explode } : {}),
      min,
      max,
      pos,
      count,
      idx,
      tris: b.triangles.length,
      wide,
      ...(rgb !== undefined ? { rgb } : {}),
    })
  }
  return { meta, buffer }
}

/** gzip with the platform's CompressionStream, as base64. */
export async function gzipBase64(data: Uint8Array): Promise<string> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'))
  return base64(new Uint8Array(await new Response(stream).arrayBuffer()))
}

export function base64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** The inverse, in the page: base64 gzip → bytes. */
export async function gunzipBase64(b64: string): Promise<ArrayBuffer> {
  const s = atob(b64)
  const bytes = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i)
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).arrayBuffer()
}

/** Positions of a packed body, back in mm. */
export function unpackPositions(buf: ArrayBuffer, b: PackedBody): Float32Array {
  const q = new Uint16Array(buf, b.pos, b.count * 3)
  const out = new Float32Array(b.count * 3)
  for (let i = 0; i < q.length; i += 3)
    for (let k = 0; k < 3; k++) out[i + k] = b.min[k] + (q[i + k] / 65535) * (b.max[k] - b.min[k])
  return out
}

/** Vertex colors of a packed body as linear RGB 0..1, or undefined. */
export function unpackColors(buf: ArrayBuffer, b: PackedBody): Float32Array | undefined {
  if (b.rgb === undefined) return undefined
  return Float32Array.from(new Uint8Array(buf, b.rgb, b.count * 3), (v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
}

export function unpackIndices(buf: ArrayBuffer, b: PackedBody): Uint16Array | Uint32Array {
  return b.wide ? new Uint32Array(buf, b.idx, b.tris) : new Uint16Array(buf, b.idx, b.tris)
}
