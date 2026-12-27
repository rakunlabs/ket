// Commands that read fabrication files: verify them against the design, draw
// them as a manufacturer gets them, compare two versions, 1:1 bitmaps.

import { z } from 'zod'

import { MASK_COLORS, boardStyle } from './artwork'
import { type Ctx, define } from '../registry'
import { encodePNG, encodePNG1 } from '../gltf'
import { base64 } from '../mesh-pack'
import { isZip } from '../model-files'
import { requireHealthyHistory } from '../operations'
import type { BoardState } from './state'
import { fabFiles } from './fab'
import { type FabDesign, objectsAt, verifyFab } from './fab-check'
import { compareFab, readPlacement } from './fab-compare'
import { FAB_LAYERS, type FabLayer, type FabPackage, boardArea, drillShape, readFabPackage, unzipFab } from './fab-package'
import { boxOf } from './gerber-read'
import { type Ring, difference, intersect, union, unionRegions } from './poly'
import { type Colour, type Frame, Picture, bits } from './raster'
import { NO_BOARD, pcbOf } from './shared'

export function fabDesign(ctx: Ctx, st: BoardState): FabDesign {
  return { pcb: pcbOf(ctx.doc), board: st.board, zones: st.zones, drops: st.teardrops, unrouted: st.ratsnest.unrouted }
}

async function boardState(ctx: Ctx): Promise<BoardState> {
  const st = await ctx.kernel.board()
  if (!st || !ctx.doc.pcb) throw new Error(NO_BOARD)
  return st
}

const zipUrl = z.string().regex(/^(ket:asset\/|https:\/\/)/, 'give the url of an uploaded zip (ket:asset/..., from upload_asset or list_assets)')

/** The text files of an uploaded package, or what export_fab writes for the design now. */
async function filesFrom(ctx: Ctx, url?: string): Promise<Record<string, string>> {
  if (!url) {
    requireHealthyHistory(ctx)
    const st = await boardState(ctx)
    return fabFiles(ctx.doc.pcb!, st.board, st.zones, st.teardrops)
  }
  if (!ctx.services?.getAsset) throw new Error('reading an uploaded zip needs the Ket server (open the project in Ket)')
  const data = await ctx.services.getAsset(url)
  if (!isZip(data)) throw new Error(`${url} is not a zip; upload the fabrication files as one .zip`)
  return unzipFab(data)
}

function requireLayers(pkg: FabPackage, what: string) {
  if (!pkg.layers.size) throw new Error(`no Gerber layers in ${what}${pkg.skipped.length ? `: ${pkg.skipped.slice(0, 5).join('; ')}` : ''}; it must hold RS-274X files`)
}

const LAYER = z.enum(FAB_LAYERS)

define({
  name: 'verify_fab',
  group: 'pcb',
  kind: 'query',
  description:
    'Read the fabrication files back like a manufacturer does and check them against the design: every copper layer, solder mask openings, stencil, silkscreen, outline, all drilled holes (size, plating, layers), and the copper as an electrical test sees it (shorts between nets, nets in pieces). Without url it checks what export_fab writes now (export_fab and export_manufacturing also run it). With url it checks an uploaded zip, e.g. to see whether an ordered package still is this design. run_drc checks the design; this checks the files.',
  args: z.object({ url: zipUrl.optional().describe('An uploaded fabrication zip of one board (ket:asset/...); default: the files of the current design') }),
  async run(ctx, a) {
    const st = await boardState(ctx)
    const r = verifyFab(await filesFrom(ctx, a.url), fabDesign(ctx, st))
    return {
      ok: r.ok,
      summary: r.ok
        ? `the files match the design: ${r.checked.layers.length} layers, ${r.checked.holes} holes, ${r.checked.nets} nets`
        : `${r.issues.length} difference(s) between the files and the design${a.url ? '; compare_fab shows them as a picture' : ': this is a bug in the export, do not order with these files'}`,
      checked: r.checked,
      issues: r.issues.slice(0, 60),
      truncated: r.issues.length > 60 || undefined,
      warnings: r.warnings.length ? r.warnings : undefined,
      unrouted: st.ratsnest.unrouted.length ? st.ratsnest.unrouted : undefined,
    }
  },
})

// ── Pictures ──────────────────────────────────────────────────────────

const COLOURS: Record<FabLayer, Colour> = {
  'F.Cu': [200, 88, 74], 'In1.Cu': [201, 162, 58], 'In2.Cu': [155, 106, 208], 'In3.Cu': [63, 174, 154], 'In4.Cu': [208, 122, 168], 'B.Cu': [79, 124, 196],
  'F.Mask': [150, 60, 150], 'B.Mask': [40, 140, 140], 'F.Paste': [150, 150, 160], 'B.Paste': [150, 150, 160], 'F.Silk': [225, 225, 210], 'B.Silk': [190, 200, 225],
  Edge: [240, 200, 60], 'V-Cut': [240, 120, 60],
}

const hex = (c: string): Colour => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as Colour

type Area = [number, number, number, number]

function frameOf(pkg: FabPackage, size: number, area?: Area, mirror = false): Frame {
  const all = pkg.layers.get('Edge')?.image ?? [...pkg.layers.values()].flatMap((l) => l.image)
  const b = area ? { x0: Math.min(area[0], area[2]), y0: Math.min(area[1], area[3]), x1: Math.max(area[0], area[2]), y1: Math.max(area[1], area[3]) } : boxOf(all)
  if (!(b.x1 > b.x0 && b.y1 > b.y0)) throw new Error(area ? 'area is empty: give [x0, y0, x1, y1] in board mm with x1 > x0 and y1 > y0' : 'the layers are empty: there is nothing to draw')
  const pad = area ? 0 : Math.max(b.x1 - b.x0, b.y1 - b.y0) * 0.02
  const [w, h] = [b.x1 - b.x0 + 2 * pad, b.y1 - b.y0 + 2 * pad]
  const scale = size / Math.max(w, h)
  return { x: b.x0 - pad, y: b.y1 + pad, scale, w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)), mirror }
}

const png = async (p: Picture) => ({ mime: 'image/png', data: base64(await encodePNG(p.rgba, p.frame.w, p.frame.h)) })

const areaArg = z.array(z.number()).length(4).optional().describe('Zoom: [x0, y0, x1, y1] in board mm (default the whole board)')
const sizeArg = z.number().int().min(256).max(2000).optional().describe('Pixels on the long side, default 1000')

define({
  name: 'render_fab',
  group: 'pcb',
  kind: 'query',
  description:
    'Draw the fabrication files as the manufacturer reads them (render_board draws the design). side top or bottom shows the finished board: mask over copper, bare pads, silkscreen, drilled holes; the bottom is seen from below. layers draws the raw files instead, seen from the top, the first in front, e.g. ["F.Mask", "F.Cu"] to check mask openings; mask files show the openings. area zooms in. With url it draws an uploaded zip.',
  args: z.object({
    side: z.enum(['top', 'bottom']).optional().describe('Finished board from this side (default top)'),
    layers: z.array(LAYER).min(1).optional().describe('Raw layers instead of the finished board'),
    area: areaArg,
    size: sizeArg,
    url: zipUrl.optional().describe('An uploaded fabrication zip (ket:asset/...); default: the files of the current design'),
  }),
  async run(ctx, a) {
    if (a.layers && a.side) throw new Error('give side (finished board) or layers (raw files), not both')
    const pkg = readFabPackage(await filesFrom(ctx, a.url))
    requireLayers(pkg, a.url ?? 'the files')
    const have = [...pkg.layers.keys()]
    const missing = a.layers?.filter((l) => !pkg.layers.has(l))
    if (missing?.length) throw new Error(`no ${missing.join(', ')} in the files; they have ${have.join(', ')}`)
    const bottom = a.side === 'bottom'
    const frame = frameOf(pkg, a.size ?? 1000, a.area as Area | undefined, bottom)
    const holes = union(pkg.drills.flatMap(drillShape))
    const image = (l: FabLayer) => pkg.layers.get(l)?.image ?? []
    let p: Picture
    if (a.layers) {
      p = new Picture(frame, [24, 26, 30])
      for (const l of [...a.layers].reverse()) p.paint(image(l), COLOURS[l], a.layers.length > 1 ? 0.75 : 1)
      p.paint(holes, [24, 26, 30])
      if (!a.layers.includes('Edge')) p.paint(image('Edge'), COLOURS.Edge)
    } else {
      const s = bottom ? 'B' : 'F'
      const style = ctx.doc.pcb && !a.url ? boardStyle(ctx.doc.pcb) : { maskColor: MASK_COLORS.green.color, silkColor: '#f2f2ea' }
      const body = boardArea(pkg)
      const copper = image(`${s}.Cu`)
      const open = image(`${s}.Mask`)
      const covered = difference(body, open)
      p = new Picture(frame, [236, 238, 241])
      p.paint(body, [196, 178, 128])
      p.paint(covered, hex(style.maskColor))
      p.paint(intersect(copper, covered), [255, 255, 255], 0.16)
      p.paint(intersect(copper, open), [222, 186, 92])
      p.paint(intersect(image(`${s}.Silk`), covered), hex(style.silkColor))
      p.paint(holes, [236, 238, 241])
    }
    const note = [...pkg.skipped, ...pkg.warnings]
    return {
      text: `${a.layers ? `Layers ${a.layers.join(', ')} (first in front), seen from the top` : `The finished board from the ${a.side ?? 'top'}`}, drawn from the files; ${Math.round(frame.scale * 10) / 10} px per mm. Files: ${have.join(', ')}, ${pkg.drills.length} holes.${note.length ? ` Notes: ${note.slice(0, 8).join('; ')}.` : ''}`,
      images: [await png(p)],
    }
  },
})

define({
  name: 'compare_fab',
  group: 'pcb',
  kind: 'query',
  description:
    'What changed on the board since an earlier set of fabrication files (from Ket, KiCad, Altium, ...), e.g. the package of the last order: copper, mask, paste, silkscreen and outline per layer with place and size, holes added, removed, moved or resized, and moved or rotated parts when both have a CPL file. Draws the changed layers: grey unchanged, red only in the old files, green only in the new ones. Another origin is found and removed. Upload the old zip with upload_asset; new_url compares two uploads instead of the current design.',
  args: z.object({
    old_url: zipUrl.describe('The earlier fabrication zip (ket:asset/...)'),
    new_url: zipUrl.optional().describe('The later zip; default: the files of the current design'),
    layers: z.array(LAYER).min(1).optional().describe('Layers to draw (default the changed ones, at most 4)'),
    area: areaArg,
    size: sizeArg,
  }),
  async run(ctx, a) {
    const [oldFiles, newFiles] = [await filesFrom(ctx, a.old_url), await filesFrom(ctx, a.new_url)]
    const [was, now] = [readFabPackage(oldFiles), readFabPackage(newFiles)]
    requireLayers(was, a.old_url)
    requireLayers(now, a.new_url ?? 'the current files')
    const places = [readPlacement(oldFiles), readPlacement(newFiles)] as const
    const d = compareFab(was, now, places[0] && places[1] ? [places[0], places[1]] : undefined)
    const design = a.new_url ? undefined : fabDesign(ctx, await boardState(ctx))
    const list = (layer: string, items: (typeof d.layers)[number]['added'], named: boolean) =>
      items.length
        ? {
            count: items.length,
            largest: items.slice(0, 8).map((l) => {
              const objects = named && design && layer.endsWith('.Cu') ? objectsAt(design, layer, l.rings) : []
              return { at: [Math.round(l.at.x * 1000) / 1000, Math.round(l.at.y * 1000) / 1000], size: l.size, ...(objects.length ? { objects } : {}) }
            }),
          }
        : undefined
    const draw = a.layers ?? d.layers.map((l) => l.layer).slice(0, 4)
    const images = []
    for (const layer of draw) {
      const [x, y] = d.offset
      const A = (was.layers.get(layer)?.image ?? []).map((r) => r.map((p) => ({ x: p.x + x, y: p.y + y })))
      const B = now.layers.get(layer)?.image ?? []
      const p = new Picture(frameOf(now, a.size ?? 1000, a.area as Area | undefined), [255, 255, 255])
      p.paint(intersect(A, B), [176, 180, 186])
      p.paint(difference(A, B), [214, 48, 49])
      p.paint(difference(B, A), [30, 150, 80])
      if (layer !== 'Edge') p.paint(now.layers.get('Edge')?.image ?? [], [90, 94, 100])
      images.push(await png(p))
    }
    const same = !d.layers.length && !d.holes.length && !d.parts.length
    return {
      same,
      summary: same ? 'the two sets of files make the same board' : `${d.layers.length} layer(s) changed${d.layers.length ? ` (${d.layers.map((l) => l.layer).join(', ')})` : ''}, ${d.holes.length} hole change(s), ${places[0] && places[1] ? `${d.parts.length} part change(s)` : 'parts not compared (no CPL file in one of them)'}`,
      offset: d.offset[0] || d.offset[1] ? d.offset : undefined,
      layers: d.layers.map((l) => ({ layer: l.layer, ...(l.only ? { only_in: l.only } : {}), removed: list(l.layer, l.removed, false), added: list(l.layer, l.added, true) })),
      holes: d.holes.length ? d.holes.slice(0, 60) : undefined,
      parts: d.parts.length ? d.parts.slice(0, 60) : undefined,
      notes: [...was.skipped, ...was.warnings, ...now.skipped, ...now.warnings].slice(0, 12),
      ...(images.length ? { drawn: draw, images } : {}),
    }
  },
})

// ── Bitmaps ───────────────────────────────────────────────────────────

const MAX_PIXELS = 400e6

define({
  name: 'export_bitmap',
  group: 'pcb',
  kind: 'query',
  description:
    'Download layers as black-and-white PNG at exact 1:1 scale, to make a board at home (toner transfer, photoresist film, laser): one file per layer, the dpi stored in it, so print at 100 % without fitting to the page. Files are seen from the top; mirror flips them. For toner transfer mirror F.Cu and not B.Cu (from the top it is already mirrored). For negative photoresist use invert. Not for ordering: send export_fab to a manufacturer.',
  args: z.object({
    layers: z.array(LAYER).min(1).default(['F.Cu', 'B.Cu']),
    dpi: z.union([z.literal(600), z.literal(1000), z.literal(1200), z.literal(2400)]).default(1200),
    mirror: z.array(LAYER).optional().describe('Layers to mirror, e.g. ["F.Cu"] for toner transfer'),
    invert: z.boolean().optional().describe('Black where the layer is empty'),
    holes: z.enum(['open', 'mark', 'none']).default('open').describe('Holes in copper: open as drilled, mark (a 0.3 mm dot of bare board to center a hand drill) or none'),
    margin: z.number().min(0).max(50).default(5).describe('Around the board, mm'),
    filename: z.string().optional(),
  }),
  async run(ctx, a) {
    const pkg = readFabPackage(await filesFrom(ctx))
    const missing = a.layers.filter((l) => !pkg.layers.has(l))
    if (missing.length) throw new Error(`the board has no ${missing.join(', ')}; it has ${[...pkg.layers.keys()].join(', ')}`)
    const unused = a.mirror?.filter((l) => !a.layers.includes(l))
    if (unused?.length) throw new Error(`mirror names ${unused.join(', ')}, which is not in layers`)
    const b = boxOf(pkg.layers.get('Edge')!.image)
    const scale = a.dpi / 25.4
    const [w, h] = [b.x1 - b.x0 + 2 * a.margin, b.y1 - b.y0 + 2 * a.margin]
    const frame: Frame = { x: b.x0 - a.margin, y: b.y1 + a.margin, scale, w: Math.round(w * scale), h: Math.round(h * scale) }
    if (frame.w * frame.h > MAX_PIXELS) throw new Error(`${frame.w} × ${frame.h} pixels are too many for one image; use a lower dpi`)
    const cut: Ring[] = a.holes === 'none' ? [] : union(pkg.drills.flatMap((d) => drillShape(a.holes === 'mark' ? { ...d, d: Math.min(0.3, d.d) } : d)))
    const files: Record<string, Uint8Array> = {}
    for (const layer of new Set(a.layers)) {
      const image = pkg.layers.get(layer)!.image
      const mirrored = a.mirror?.includes(layer)
      const ink = bits(layer.endsWith('.Cu') && cut.length ? unionRegions(difference(image, cut)) : image, { ...frame, mirror: mirrored })
      // PNG: a set bit is white.
      if (!a.invert) for (let i = 0; i < ink.length; i++) ink[i] ^= 255
      files[`${layer.replace('.', '_')}${mirrored ? '-mirrored' : ''}-${a.dpi}dpi.png`] = await encodePNG1(ink, frame.w, frame.h, a.dpi)
    }
    const names = Object.keys(files)
    const info = { files: names, pixels: [frame.w, frame.h], size_mm: [Math.round(w * 100) / 100, Math.round(h * 100) / 100], dpi: a.dpi, note: 'Print at 100 % (no fit to page) and measure the outline before etching.' }
    if (!ctx.download) return info
    const { zip } = await import('./zip')
    const blob = names.length === 1 ? new Blob([files[names[0]] as BlobPart], { type: 'image/png' }) : zip(files)
    const file = a.filename ?? (names.length === 1 ? names[0] : 'board-bitmaps.zip')
    await ctx.download(file, blob)
    return { ok: true, file, bytes: blob.size, ...info }
  },
})
