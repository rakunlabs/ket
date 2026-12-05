// ISO 286 limits and fits: tolerance grades IT5..IT11 and the fundamental
// deviations of the common hole (D..S) and shaft (d..s) letters, up to
// 500 mm. Values in µm from ISO 286-1/-2 tables.

/** Upper bounds of the main size ranges, mm (0 < size ≤ bound). */
const RANGES = [3, 6, 10, 18, 30, 50, 80, 120, 180, 250, 315, 400, 500]

const IT: Record<number, number[]> = {
  5: [4, 5, 6, 8, 9, 11, 13, 15, 18, 20, 23, 25, 27],
  6: [6, 8, 9, 11, 13, 16, 19, 22, 25, 29, 32, 36, 40],
  7: [10, 12, 15, 18, 21, 25, 30, 35, 40, 46, 52, 57, 63],
  8: [14, 18, 22, 27, 33, 39, 46, 54, 63, 72, 81, 89, 97],
  9: [25, 30, 36, 43, 52, 62, 74, 87, 100, 115, 130, 140, 155],
  10: [40, 48, 58, 70, 84, 100, 120, 140, 160, 185, 210, 230, 250],
  11: [60, 75, 90, 110, 130, 160, 190, 220, 250, 290, 320, 360, 400],
}

/** Shaft upper deviation es (d..h), µm. */
const ES: Record<string, number[]> = {
  d: [-20, -30, -40, -50, -65, -80, -100, -120, -145, -170, -190, -210, -230],
  e: [-14, -20, -25, -32, -40, -50, -60, -72, -85, -100, -110, -125, -135],
  f: [-6, -10, -13, -16, -20, -25, -30, -36, -43, -50, -56, -62, -68],
  g: [-2, -4, -5, -6, -7, -9, -10, -12, -14, -15, -17, -18, -20],
  h: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
}

/** Shaft lower deviation ei (k..p), µm; k for grades 4..7 (0 otherwise). */
const EI: Record<string, number[]> = {
  k: [0, 1, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4, 5],
  m: [2, 4, 6, 7, 8, 9, 11, 13, 15, 17, 20, 21, 23],
  n: [4, 8, 10, 12, 15, 17, 20, 23, 27, 31, 34, 37, 40],
  p: [6, 12, 15, 18, 22, 26, 32, 37, 43, 50, 56, 62, 68],
}

/** r and s change within the larger ranges: [upper bound, ei]. */
const FINE: Record<string, [number, number][]> = {
  r: [[3, 10], [6, 15], [10, 19], [18, 23], [30, 28], [50, 34], [65, 41], [80, 43], [100, 51], [120, 54], [140, 63], [160, 65], [180, 68], [200, 77], [225, 80], [250, 84], [280, 94], [315, 98], [355, 108], [400, 114], [450, 126], [500, 132]],
  s: [[3, 14], [6, 19], [10, 23], [18, 28], [30, 35], [50, 43], [65, 53], [80, 59], [100, 71], [120, 79], [140, 92], [160, 100], [180, 108], [200, 122], [225, 130], [250, 140], [280, 158], [315, 170], [355, 190], [400, 208], [450, 232], [500, 252]],
}

export interface Limits {
  /** Tolerance class as given, e.g. "H7", "g6". */
  class: string
  nominal: number
  /** Upper and lower deviation, mm. */
  upper: number
  lower: number
  /** Smallest and largest allowed size, mm. */
  min: number
  max: number
  /** Middle of the band: the size to model for machined parts. */
  mid: number
}

const LETTERS = 'd e f g h js k m n p r s'
const parse = (cls: string) => /^([A-Za-z]{1,2})(\d{1,2})$/.exec(cls.trim())

/** Limits of a tolerance class (upper case: hole, lower case: shaft) for a nominal size in mm. */
export function limits(cls: string, nominal: number): Limits {
  const m = parse(cls)
  if (!m) throw new Error(`tolerance "${cls}" is not a class like H7 (hole) or g6 (shaft)`)
  const [, letter, g] = m
  const grade = Number(g)
  if (!(nominal > 0 && nominal <= 500)) throw new Error(`nominal size ${nominal} mm is outside ISO 286's 0..500 mm`)
  if (!IT[grade]) throw new Error(`grade IT${grade} is not in the table; use 5..11 (6-7 for precise fits, 8-11 for loose ones)`)
  const r = RANGES.findIndex((b) => nominal <= b)
  const it = IT[grade][r]
  const hole = letter[0] === letter[0].toUpperCase()
  const l = letter.toLowerCase()
  if (!LETTERS.split(' ').includes(l)) throw new Error(`letter "${letter}" is not supported; use ${hole ? LETTERS.toUpperCase() : LETTERS}`)

  const shaftEi = (lt: string, gr: number): number => {
    if (lt === 'k') return gr >= 4 && gr <= 7 ? EI.k[r] : 0
    if (EI[lt]) return EI[lt][r]
    return FINE[lt].find(([b]) => nominal <= b)![1]
  }
  let up: number
  let lo: number
  if (l === 'js') {
    up = it / 2
    lo = -it / 2
  } else if (!hole) {
    if (ES[l]) {
      up = ES[l][r]
      lo = up - it
    } else {
      lo = shaftEi(l, grade)
      up = lo + it
    }
  } else if (ES[l]) {
    // D..H holes mirror the shaft letters: EI = -es.
    lo = -ES[l][r]
    up = lo + it
  } else {
    // K, M, N (≤ IT8) and P, R, S (≤ IT7): ES = -ei + Δ, Δ = IT(n) - IT(n-1) (0 up to 3 mm).
    const maxGrade = 'kmn'.includes(l) ? 8 : 7
    if (grade > maxGrade) throw new Error(`${letter}${grade}: ISO 286's simple rule covers ${letter} up to IT${maxGrade}; use a finer grade or another letter`)
    const delta = nominal <= 3 || !IT[grade - 1] ? 0 : it - IT[grade - 1][r]
    up = -shaftEi(l, grade) + delta
    lo = up - it
  }
  const mm = (u: number) => Math.round(u * 10) / 10000 + 0
  return { class: cls, nominal, upper: mm(up), lower: mm(lo), min: round(nominal + mm(lo)), max: round(nominal + mm(up)), mid: round(nominal + mm((up + lo) / 2)) }
}

const round = (v: number) => Math.round(v * 1e5) / 1e5 + 0

const USES: Record<string, string> = {
  'H11/d11': 'loose running: large tolerances, dirt, hot parts',
  'H9/d9': 'free running: big temperature swings, high speed',
  'H8/f7': 'close running: accurate machine spindles at moderate speed',
  'H7/g6': 'sliding: parts that move and turn freely but locate accurately',
  'H7/h6': 'locational clearance: assembled and taken apart by hand',
  'H7/k6': 'locational transition: accurate location, a light press (bearing inner rings on shafts, couplings)',
  'H7/n6': 'locational transition, tighter: pressed in',
  'H7/p6': 'locational interference: pressed parts that must not move, taken apart again',
  'H7/s6': 'medium drive: shrink or heavy press, permanent (gears on shafts)',
}

/** A hole and a shaft class at one nominal size: their limits, the clearance range and what kind of fit it is. */
export function fit(nominal: number, holeCls: string, shaftCls: string) {
  const hole = limits(holeCls, nominal)
  const shaft = limits(shaftCls, nominal)
  if (holeCls[0] !== holeCls[0].toUpperCase()) throw new Error(`hole class "${holeCls}" must start with a capital letter (e.g. H7)`)
  if (shaftCls[0] !== shaftCls[0].toLowerCase()) throw new Error(`shaft class "${shaftCls}" must start with a small letter (e.g. g6)`)
  const maxClear = round(hole.max - shaft.min)
  const minClear = round(hole.min - shaft.max)
  const kind = minClear >= 0 ? 'clearance' : maxClear <= 0 ? 'interference' : 'transition'
  const use = USES[`${holeCls}/${shaftCls}`]
  return { nominal, hole, shaft, clearance: { min: minClear, max: maxClear }, kind, ...(use ? { use } : {}) }
}

export const COMMON_FITS = Object.entries(USES).map(([f, use]) => ({ fit: f, use }))
