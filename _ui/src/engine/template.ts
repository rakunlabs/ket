// Full-size paper templates: an outline spread over printer pages that are
// trimmed and taped together, then traced onto wood, card or sheet metal.

import type { Line, P2 } from './drawing'

/** Portrait page sizes, mm. */
export const TEMPLATE_PAPER = { A4: [210, 297], Letter: [215.9, 279.4], A3: [297, 420] } as const
export type TemplatePaper = keyof typeof TEMPLATE_PAPER

/** Home printers leave about this much unprinted. */
const EDGE = 10
/** Room for the page label and the check ruler under the drawing. */
const FOOT = 12
/** Pages share this much, so they can be aligned and taped. */
const OVERLAP = 10
export const MAX_PAGES = 60

export interface TemplateDrawing {
  title: string
  cut: Line[]
  /** Drawn dashed (bend lines). */
  fold?: Line[]
}

export interface TemplateLayout {
  paper: TemplatePaper
  page: P2
  cols: number
  rows: number
  /** Drawing area per page and how far the next page moves on. */
  area: P2
  step: P2
  origin: P2
  size: P2
}

export function boxOfLines(lines: Line[]): { min: P2; max: P2 } {
  const min: P2 = [Infinity, Infinity]
  const max: P2 = [-Infinity, -Infinity]
  for (const l of lines) for (const p of l) for (const k of [0, 1] as const) {
    min[k] = Math.min(min[k], p[k])
    max[k] = Math.max(max[k], p[k])
  }
  return { min, max }
}

/** Circles among the loops (drill holes): centre and diameter. */
export function circlesOf(lines: Line[]): { at: P2; d: number }[] {
  const out: { at: P2; d: number }[] = []
  for (const l of lines) {
    if (l.length < 9) continue
    const { min, max } = boxOfLines([l])
    const at: P2 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]
    const r = (max[0] - min[0]) / 2
    if (r > 0 && l.every((p) => Math.abs(Math.hypot(p[0] - at[0], p[1] - at[1]) - r) < Math.max(0.02, r * 0.01))) out.push({ at, d: Math.round(r * 200) / 100 })
  }
  return out
}

export function layoutTemplate(d: TemplateDrawing, paper: TemplatePaper): TemplateLayout {
  const { min, max } = boxOfLines(d.cut)
  if (!Number.isFinite(min[0])) throw new Error('the template has no outline')
  const size: P2 = [max[0] - min[0], max[1] - min[1]]
  const portrait = TEMPLATE_PAPER[paper]
  const layouts = [portrait, [portrait[1], portrait[0]] as const].map((page) => {
    const area: P2 = [page[0] - 2 * EDGE, page[1] - 2 * EDGE - FOOT]
    const step: P2 = [area[0] - OVERLAP, area[1] - OVERLAP]
    const n = (k: 0 | 1) => (size[k] <= area[k] ? 1 : 1 + Math.ceil((size[k] - area[k]) / step[k] - 1e-9))
    const [cols, rows] = [n(0), n(1)]
    // Centred on the sheet of pages.
    const covered: P2 = [area[0] + (cols - 1) * step[0], area[1] + (rows - 1) * step[1]]
    return { paper, page: [page[0], page[1]] as P2, cols, rows, area, step, origin: [min[0] - (covered[0] - size[0]) / 2, min[1] - (covered[1] - size[1]) / 2] as P2, size }
  })
  const best = layouts[1].cols * layouts[1].rows < layouts[0].cols * layouts[0].rows ? layouts[1] : layouts[0]
  if (best.cols * best.rows > MAX_PAGES) throw new Error(`this template is ${Math.round(size[0])} × ${Math.round(size[1])} mm and needs ${best.cols * best.rows} ${paper} pages (at most ${MAX_PAGES}); use a larger paper, or export_dxf for a print shop or a cutter`)
  return best
}

/** Page name: column letter, row number from the top. */
export const pageName = (col: number, row: number, rows: number) => `${String.fromCharCode(65 + (col % 26))}${rows - row}`

const f2 = (v: number) => String(Math.round(v * 100) / 100)

/** The template as a PDF in true size, one page per tile. */
export function templatePDF(d: TemplateDrawing, lay: TemplateLayout): Uint8Array {
  const k = 72 / 25.4
  const P = (v: number) => f2(v * k)
  const text = (x: number, y: number, size: number, t: string) => `BT /F1 ${P(size)} Tf ${P(x)} ${P(y)} Td (${t.replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, (c) => `\\${c}`)}) Tj ET`
  const pages: string[] = []
  const circles = circlesOf(d.cut)
  const seg = (a: P2, b: P2) => `${P(a[0])} ${P(a[1])} m ${P(b[0])} ${P(b[1])} l S`
  for (let row = lay.rows - 1; row >= 0; row--)
    for (let col = 0; col < lay.cols; col++) {
      const [ox, oy] = [lay.origin[0] + col * lay.step[0], lay.origin[1] + row * lay.step[1]]
      const [ax, ay] = [EDGE, EDGE + FOOT]
      const at = (p: P2): P2 => [p[0] - ox + ax, p[1] - oy + ay]
      const o: string[] = ['1 J 1 j', 'q', `${P(ax)} ${P(ay)} ${P(lay.area[0])} ${P(lay.area[1])} re W n`]
      const draw = (ls: Line[], width: number, dash: string) => {
        o.push(`${P(width)} w ${dash} d`)
        for (const l of ls) o.push(l.map((p, i) => { const q = at(p); return `${P(q[0])} ${P(q[1])} ${i ? 'l' : 'm'}` }).join(' ') + ' S')
      }
      draw(d.cut, 0.35, '[] 0')
      if (d.fold?.length) draw(d.fold, 0.25, `[${P(4)} ${P(2)}] 0`)
      o.push(`${P(0.15)} w [] 0 d`)
      for (const c of circles) {
        const [x, y] = at(c.at)
        const r = Math.min(3, c.d / 2 + 1.5)
        o.push(seg([x - r, y], [x + r, y]), seg([x, y - r], [x, y + r]), text(x + c.d / 2 + 1, y + 1, 2.6, `D${c.d}`))
      }
      o.push('Q', `${P(0.15)} w 0.6 G`)
      // Where the next page's drawing starts and this one can be trimmed.
      const [x0, y0, x1, y1] = [ax, ay, ax + lay.area[0], ay + lay.area[1]]
      const dash = `[${P(1)} ${P(1.5)}] 0 d`
      if (col > 0) o.push(dash, seg([x0 + OVERLAP, y0], [x0 + OVERLAP, y1]))
      if (row > 0) o.push(dash, seg([x0, y0 + OVERLAP], [x1, y0 + OVERLAP]))
      o.push('[] 0 d', `${P(x0)} ${P(y0)} ${P(x1 - x0)} ${P(y1 - y0)} re S`, '0 G')
      const name = pageName(col, row, lay.rows)
      const next = [col + 1 < lay.cols ? `right: ${pageName(col + 1, row, lay.rows)}` : '', row > 0 ? `below: ${pageName(col, row - 1, lay.rows)}` : ''].filter(Boolean).join(', ')
      o.push(text(ax, EDGE + 5.5, 4, `${name}  ${d.title.slice(0, 50)}`), text(ax, EDGE + 1, 2.6, `Print at 100% (no "fit to page").${next ? ` Overlap ${OVERLAP} mm, ${next}.` : ''}`))
      // A 50 mm line to check the printer did not scale.
      const [rx, ry] = [x1 - 50, EDGE + 2]
      o.push(`${P(0.25)} w`, seg([rx, ry], [rx + 50, ry]), seg([rx, ry - 1.5], [rx, ry + 1.5]), seg([rx + 50, ry - 1.5], [rx + 50, ry + 1.5]), text(rx + 13, ry + 1.5, 2.6, 'must measure 50 mm'))
      pages.push(o.join('\n'))
    }
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap((c, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${P(lay.page[0])} ${P(lay.page[1])}] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${c.length} >>\nstream\n${c}\nendstream`,
    ]),
  ]
  let out = '%PDF-1.4\n'
  const offsets = objs.map((o, i) => {
    const at = out.length
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
    return at
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(out)
}
