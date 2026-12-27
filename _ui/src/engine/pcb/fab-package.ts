// A set of fabrication files read back as a board: which file is which layer,
// each layer's finished picture, and the holes.

import { type P, copperLayersOf } from '../doc'
import { unzip } from '../model-files'
import { type DrillHit, type GerberObject, gerberImage, readExcellon, readGerber } from './gerber-read'
import { type Ring, area, inRegion, overlaps, polygons, stroke } from './poly'

export const FAB_LAYERS = ['F.Silk', 'F.Paste', 'F.Mask', 'F.Cu', 'In1.Cu', 'In2.Cu', 'In3.Cu', 'In4.Cu', 'B.Cu', 'B.Mask', 'B.Paste', 'B.Silk', 'Edge', 'V-Cut'] as const
export type FabLayer = (typeof FAB_LAYERS)[number]

export interface ReadLayer {
  files: string[]
  objects: GerberObject[]
  /** The finished layer: outers counter-clockwise, holes clockwise. */
  image: Ring[]
}

export interface FabPackage {
  layers: Map<FabLayer, ReadLayer>
  drills: DrillHit[]
  /** Files that are not a layer Ket reads, and why. */
  skipped: string[]
  warnings: string[]
}

/** The layer an X2 FileFunction names. */
function layerOfFunction(func: string): FabLayer | undefined {
  const [kind, a, b] = func.split(',')
  const side = (s?: string) => (s === 'Top' ? 'F' : s === 'Bot' ? 'B' : undefined)
  if (kind === 'Copper') {
    if (side(b)) return `${side(b)!}.Cu` as FabLayer
    const n = Number(a?.slice(1)) - 1
    return n >= 1 && n <= 4 ? (`In${n}.Cu` as FabLayer) : undefined
  }
  if (kind === 'Profile') return 'Edge'
  if (kind === 'Vcut') return 'V-Cut'
  const name = { Soldermask: 'Mask', Legend: 'Silk', Paste: 'Paste' }[kind]
  return name && side(a) ? (`${side(a)!}.${name}` as FabLayer) : undefined
}

/** File names of KiCad, Altium/Protel and EAGLE, for files without X2 attributes. */
const NAMES: [RegExp, FabLayer][] = [
  [/F[._]Cu|\.(gtl|cmp)$/i, 'F.Cu'],
  [/B[._]Cu|\.(gbl|sol)$/i, 'B.Cu'],
  [/In1[._]Cu|\.(g1|gp1|g1l|ly2)$/i, 'In1.Cu'],
  [/In2[._]Cu|\.(g2|gp2|g2l|ly3)$/i, 'In2.Cu'],
  [/In3[._]Cu|\.(g3|gp3|g3l|ly4)$/i, 'In3.Cu'],
  [/In4[._]Cu|\.(g4|gp4|g4l|ly5)$/i, 'In4.Cu'],
  [/F[._]Mask|\.(gts|stc)$/i, 'F.Mask'],
  [/B[._]Mask|\.(gbs|sts)$/i, 'B.Mask'],
  [/F[._]Silk|\.(gto|plc)$/i, 'F.Silk'],
  [/B[._]Silk|\.(gbo|pls)$/i, 'B.Silk'],
  [/F[._]Paste|\.(gtp|crc)$/i, 'F.Paste'],
  [/B[._]Paste|\.(gbp|crs)$/i, 'B.Paste'],
  [/Edge[._]Cuts|outline|profile|\.(gko|gm1|dim)$/i, 'Edge'],
]

export function readFabPackage(files: Record<string, string>): FabPackage {
  const pkg: FabPackage = { layers: new Map(), drills: [], skipped: [], warnings: [] }
  for (const [name, text] of Object.entries(files)) {
    const base = name.slice(name.lastIndexOf('/') + 1)
    if (/^\s*(;[^\n]*\n\s*)*M48/.test(text)) {
      const r = readExcellon(text, base)
      pkg.drills.push(...r.hits)
      pkg.warnings.push(...r.warnings.map((w) => `${base}: ${w}`))
      continue
    }
    if (!/%FS|%MO(MM|IN)|%ADD\d/.test(text)) {
      if (!/\.(csv|json|md|txt|gbrjob|rpt|pos)$/i.test(base)) pkg.skipped.push(`${base}: neither Gerber nor Excellon`)
      continue
    }
    const g = readGerber(text)
    const layer = g.func ? layerOfFunction(g.func) : NAMES.find(([re]) => re.test(base))?.[1]
    if (!layer) {
      pkg.skipped.push(`${base}: ${g.func ? `layer function ${g.func}` : 'the file name does not say which layer it is'}`)
      continue
    }
    pkg.warnings.push(...g.warnings.map((w) => `${base}: ${w}`))
    const have = pkg.layers.get(layer)
    if (have) {
      have.files.push(base)
      have.objects.push(...g.objects)
      pkg.warnings.push(`${have.files.join(' and ')} are both ${layer}; they are taken together`)
    } else pkg.layers.set(layer, { files: [base], objects: g.objects, image: [] })
  }
  for (const l of pkg.layers.values()) l.image = gerberImage(l.objects)
  return pkg
}

const MAX_TEXT = 60 * 2 ** 20

/** The text files of a fabrication zip. */
export async function unzipFab(data: ArrayBuffer): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const dec = new TextDecoder()
  for (const [name, read] of unzip(data)) {
    if (name.endsWith('/') || /(^|\/)(__MACOSX|\.)/.test(name) || /\.(png|jpe?g|pdf|zip|step|stp|wrl|xlsx?)$/i.test(name)) continue
    const bytes = await read()
    if (bytes.length > MAX_TEXT) throw new Error(`${name} is larger than ${MAX_TEXT / 2 ** 20} MB`)
    out[name] = dec.decode(bytes)
  }
  return out
}

export const drillShape = (h: DrillHit): Ring[] => stroke(h.from.x === h.to.x && h.from.y === h.to.y ? [h.from] : [h.from, h.to], h.d)

/** The board's area from the lines of its outline layer: the outer contour, less the cut-outs. */
export function boardArea(pkg: FabPackage): Ring[] {
  const edge = pkg.layers.get('Edge')
  if (!edge) return []
  const outers = edge.image.filter((r) => area(r) > 0)
  const inside = (r: Ring, o: Ring) => o !== r && area(o) > area(r) && inRegion(r[0], [o])
  const copper = [...pkg.layers].filter(([l]) => l.endsWith('.Cu')).map(([, l]) => l.image)
  return outers.flatMap((r) => {
    if (!outers.some((o) => inside(r, o))) return [r]
    // A contour inside the board is a cut-out, unless copper lies in it (a board of a panel).
    return copper.some((c) => c.length && overlaps(c, [r])) ? [] : [r.slice().reverse()]
  })
}

// ── What is connected in the files ────────────────────────────────────

export interface CopperIslands {
  /** The conductor a point of a layer is on (a number per connected piece of copper), or undefined for bare board. */
  at(layer: string, p: P): number | undefined
}

/** Copper pieces of the files, joined through the plated holes. */
export function copperIslands(pkg: FabPackage, layers: number): CopperIslands {
  const names: string[] = copperLayersOf(layers as Parameters<typeof copperLayersOf>[0])
  const pieces: { layer: string; rings: Ring[]; x0: number; y0: number; x1: number; y1: number }[] = []
  for (const layer of names) {
    for (const rings of polygons(pkg.layers.get(layer as FabLayer)?.image ?? [])) {
      const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }
      for (const p of rings[0]) {
        b.x0 = Math.min(b.x0, p.x)
        b.y0 = Math.min(b.y0, p.y)
        b.x1 = Math.max(b.x1, p.x)
        b.y1 = Math.max(b.y1, p.y)
      }
      pieces.push({ layer, rings, ...b })
    }
  }
  const byLayer = new Map(names.map((l) => [l, pieces.flatMap((p, i) => (p.layer === l ? [i] : []))]))
  const parent = pieces.map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]]
    return i
  }
  const pieceAt = (layer: string, p: P) =>
    byLayer.get(layer)?.find((i) => {
      const q = pieces[i]
      return p.x >= q.x0 && p.x <= q.x1 && p.y >= q.y0 && p.y <= q.y1 && inRegion(p, q.rings)
    })
  for (const h of pkg.drills) {
    if (!h.plated) continue
    const [a, b] = h.span ?? [1, names.length]
    const touched = names.slice(a - 1, b).flatMap((l) => pieceAt(l, h.from) ?? [])
    for (const t of touched.slice(1)) parent[find(t)] = find(touched[0])
  }
  return {
    at(layer, p) {
      const i = pieceAt(layer, p)
      return i === undefined ? undefined : find(i)
    },
  }
}
