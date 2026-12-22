// Fonts for text features. Text outlines become geometry, so the same font
// must be loaded wherever the kernel runs (worker, tests): the worker loads
// the bundled files by URL, tests read them from disk.

import * as R from 'replicad'

import type { FontName } from './doc'
import type { Lettering, P2, Seg, VLoop } from './vector-files'

export const FONT_FILES: Record<FontName, string> = {
  regular: '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff',
  bold: '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-700-normal.woff',
}

const loaded = new Map<FontName, { capHeight: number }>()

export async function registerFont(name: FontName, data: ArrayBuffer) {
  const font = await R.loadFont(data, name, true)
  const os2 = font.tables.os2 as { sCapHeight?: number } | undefined
  loaded.set(name, { capHeight: (os2?.sCapHeight || font.unitsPerEm * 0.7) / font.unitsPerEm })
}

/** Cap height as a fraction of the font size, or undefined when not loaded. */
export function fontMetrics(name: FontName): { capHeight: number } | undefined {
  return loaded.get(name)
}

/** Text as outlines for drawing profiles (vector-files.ts), in the regular font. */
export const lettering: Lettering = (text) => {
  const font = R.getFont('regular')
  const metrics = loaded.get('regular')
  if (!font || !metrics) throw new Error('the font for letters is not loaded in this kernel')
  const chars = [...text]
  const has = (c: string) => /\s/.test(c) || font.charToGlyph(c).index > 0
  const drawn = chars.filter(has).join('')
  // One unit is the cap height.
  const size = 1 / metrics.capHeight
  const loops: VLoop[] = []
  let segs: Seg[] = []
  let cur: P2 = [0, 0]
  const finish = () => {
    if (segs.length) {
      const first = segs[0].a
      if (Math.hypot(cur[0] - first[0], cur[1] - first[1]) > 1e-9) segs.push({ kind: 'line', a: cur, b: first })
      loops.push({ kind: 'path', segs })
    }
    segs = []
  }
  for (const c of font.getPath(drawn, 0, 0, size).commands) {
    if (c.type === 'Z') {
      finish()
      continue
    }
    const b: P2 = [c.x, -c.y]
    if (c.type === 'M') finish()
    else if (c.type === 'L') segs.push({ kind: 'line', a: cur, b })
    else if (c.type === 'C') segs.push({ kind: 'cubic', a: cur, c1: [c.x1, -c.y1], c2: [c.x2, -c.y2], b })
    else {
      const q: P2 = [c.x1, -c.y1]
      const third = (p: P2): P2 => [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])]
      segs.push({ kind: 'cubic', a: cur, c1: third(cur), c2: third(b), b })
    }
    cur = b
  }
  finish()
  return { loops, advance: font.getAdvanceWidth(drawn, size), capHeight: metrics.capHeight, missing: chars.filter((c) => !has(c)) }
}
