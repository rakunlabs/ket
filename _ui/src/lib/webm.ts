// A minimal WebM (Matroska) muxer for one video track: EBML header, Info,
// Tracks and Clusters of SimpleBlocks. Enough for frames from WebCodecs'
// VideoEncoder (VP8 / VP9), written in memory so every size is known.

const enc = new TextEncoder()

function idBytes(id: number): number[] {
  const out: number[] = []
  let v = id
  while (v > 0) {
    out.unshift(v & 0xff)
    v = Math.floor(v / 256)
  }
  return out
}

/** Element size as an 8-byte vint (0x01 + 7 bytes): simple and always big enough. */
function sizeBytes(n: number): number[] {
  const out = [0x01]
  for (let i = 6; i >= 0; i--) out.push(Math.floor(n / 2 ** (8 * i)) & 0xff)
  return out
}

type Part = Uint8Array | number[]

function concat(parts: Part[]): Uint8Array {
  const len = parts.reduce((s, p) => s + p.length, 0)
  const out = new Uint8Array(len)
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

function el(id: number, ...body: Part[]): Uint8Array {
  const data = concat(body)
  return concat([idBytes(id), sizeBytes(data.length), data])
}

function uint(id: number, v: number): Uint8Array {
  const b: number[] = []
  let x = v
  do {
    b.unshift(x & 0xff)
    x = Math.floor(x / 256)
  } while (x > 0)
  return el(id, b)
}

function float(id: number, v: number): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setFloat64(0, v)
  return el(id, b)
}

const str = (id: number, s: string) => el(id, enc.encode(s))

export interface WebmFrame {
  data: Uint8Array
  /** Milliseconds from the start. */
  ms: number
  key: boolean
}

/** One WebM file from encoded frames (codec "V_VP8" or "V_VP9"). */
export function muxWebm(o: { codec: 'V_VP8' | 'V_VP9'; width: number; height: number; frames: WebmFrame[]; durationMs: number }): Blob {
  const header = el(0x1a45dfa3, uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), str(0x4282, 'webm'), uint(0x4287, 4), uint(0x4285, 2))
  const info = el(0x1549a966, uint(0x2ad7b1, 1_000_000), float(0x4489, o.durationMs), str(0x4d80, 'Ket'), str(0x5741, 'Ket'))
  const tracks = el(0x1654ae6b, el(0xae, uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), str(0x86, o.codec), el(0xe0, uint(0xb0, o.width), uint(0xba, o.height))))
  // A new cluster at each key frame, and at least every 30 s (block times are int16 ms).
  const clusters: Uint8Array[] = []
  let start = -1
  let blocks: Uint8Array[] = []
  const flush = () => {
    if (start >= 0) clusters.push(el(0x1f43b675, uint(0xe7, start), ...blocks))
    blocks = []
  }
  for (const f of o.frames) {
    const ms = Math.round(f.ms)
    if (start < 0 || f.key || ms - start > 30_000) {
      flush()
      start = ms
    }
    const rel = ms - start
    blocks.push(el(0xa3, [0x81, (rel >> 8) & 0xff, rel & 0xff, f.key ? 0x80 : 0x00], f.data))
  }
  flush()
  const segment = el(0x18538067, info, tracks, ...clusters)
  return new Blob([header as BlobPart, segment as BlobPart], { type: 'video/webm' })
}
