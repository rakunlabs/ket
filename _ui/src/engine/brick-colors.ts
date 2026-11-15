// LDraw colors (LDConfig.ldr, LDraw.org): the common solid, transparent and
// metallic ones. Codes are what LDraw files and inventories use.

export interface BrickColor {
  code: number
  name: string
  hex: string
  alpha?: boolean
}

const TABLE: [number, string, string, boolean?][] = [
  [0, 'Black', '#1B2A34'],
  [1, 'Blue', '#1E5AA8'],
  [2, 'Green', '#00852B'],
  [3, 'Dark_Turquoise', '#069D9F'],
  [4, 'Red', '#B40000'],
  [5, 'Dark_Pink', '#D3359D'],
  [6, 'Brown', '#543324'],
  [7, 'Light_Grey', '#8A928D'],
  [8, 'Dark_Grey', '#545955'],
  [9, 'Light_Blue', '#97CBD9'],
  [10, 'Bright_Green', '#58AB41'],
  [14, 'Yellow', '#FAC80A'],
  [15, 'White', '#F4F4F4'],
  [19, 'Tan', '#D7BA8C'],
  [25, 'Orange', '#D67923'],
  [26, 'Magenta', '#901F76'],
  [27, 'Lime', '#A5CA18'],
  [28, 'Dark_Tan', '#897D62'],
  [29, 'Bright_Pink', '#FF9ECD'],
  [70, 'Reddish_Brown', '#5F3109'],
  [71, 'Light_Bluish_Grey', '#969696'],
  [72, 'Dark_Bluish_Grey', '#646464'],
  [73, 'Medium_Blue', '#7396C8'],
  [84, 'Medium_Nougat', '#AA7D55'],
  [191, 'Bright_Light_Orange', '#FCAC00'],
  [212, 'Bright_Light_Blue', '#9DC3F7'],
  [226, 'Bright_Light_Yellow', '#FFEC6C'],
  [256, 'Rubber_Black', '#212121'],
  [272, 'Dark_Blue', '#19325A'],
  [288, 'Dark_Green', '#00451A'],
  [308, 'Dark_Brown', '#352100'],
  [320, 'Dark_Red', '#720012'],
  [321, 'Dark_Azure', '#469BC3'],
  [322, 'Medium_Azure', '#68C3E2'],
  [326, 'Yellowish_Green', '#E2F99A'],
  [330, 'Olive_Green', '#77774E'],
  [378, 'Sand_Green', '#708E7C'],
  [484, 'Dark_Orange', '#91501C'],
  [33, 'Trans_Dark_Blue', '#0020A0', true],
  [34, 'Trans_Green', '#237841', true],
  [36, 'Trans_Red', '#C91A09', true],
  [40, 'Trans_Black', '#635F52', true],
  [41, 'Trans_Medium_Blue', '#559AB7', true],
  [43, 'Trans_Light_Blue', '#AEE9EF', true],
  [46, 'Trans_Yellow', '#F5CD2F', true],
  [47, 'Trans_Clear', '#FCFCFC', true],
  [57, 'Trans_Orange', '#F08F1C', true],
  [80, 'Metallic_Silver', '#767676'],
  [179, 'Flat_Silver', '#898788'],
  [297, 'Pearl_Gold', '#AA7F2E'],
  [334, 'Chrome_Gold', '#DFC176'],
  [383, 'Chrome_Silver', '#CECECE'],
]

export const BRICK_COLORS: BrickColor[] = TABLE.map(([code, name, hex, alpha]) => ({ code, name, hex, ...(alpha ? { alpha } : {}) }))

const byCode = new Map(BRICK_COLORS.map((c) => [c.code, c]))
const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '')
const byName = new Map(BRICK_COLORS.map((c) => [norm(c.name), c]))
// Common other names (BrickLink, LEGO).
for (const [alias, code] of [
  ['lightgray', 71],
  ['lightbluishgray', 71],
  ['bluishgray', 71],
  ['grey', 71],
  ['gray', 71],
  ['darkgray', 72],
  ['darkbluishgray', 72],
  ['oldgray', 7],
  ['oldlightgray', 7],
  ['brightred', 4],
  ['brightblue', 1],
  ['brightyellow', 14],
  ['tyre', 0],
  ['rubber', 256],
  ['silver', 179],
  ['transclear', 47],
  ['clear', 47],
] as const)
  byName.set(alias, byCode.get(code)!)

/** The default color of a brick without one. */
export const DEFAULT_BRICK_COLOR = 71

/** A color by LDraw code or name ("Red", "light bluish grey"); says which exist when it is unknown. */
export function brickColor(v: number | string | undefined): BrickColor {
  if (v === undefined) return byCode.get(DEFAULT_BRICK_COLOR)!
  const c = typeof v === 'number' || /^\d+$/.test(String(v).trim()) ? byCode.get(Number(v)) : byName.get(norm(String(v)))
  if (!c) throw new Error(`unknown brick color ${JSON.stringify(v)}; use an LDraw color code or one of: ${BRICK_COLORS.map((x) => `${x.name.replace(/_/g, ' ')} (${x.code})`).join(', ')}`)
  return c
}

/** The color of an LDraw code inside a part (a tyre's fixed black), or undefined to take the brick's color. */
export function codeColor(code: number): BrickColor | undefined {
  return byCode.get(code)
}
