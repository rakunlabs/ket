// Where a boolean went wrong: the boxes of tool and target, the gap between
// them, faces that lie in one plane, and a concrete move or size change that
// fixes it. Box arithmetic only (cheap); the exact distance is passed in when
// the caller has it.

import type { BBox } from './types'

const AX = ['X', 'Y', 'Z'] as const
const f2 = (v: number) => String(Math.round(v * 1000) / 1000)
const boxText = (b: BBox) => `[${b[0].map(f2).join(', ')}]..[${b[1].map(f2).join(', ')}]`
const EPS = 1e-6

/** Faces of the two boxes that share a plane: axis, coordinate, and which sides. */
export function coplanarFaces(tool: BBox, target: BBox): { axis: number; at: number; tool: 'min' | 'max'; target: 'min' | 'max' }[] {
  const out: { axis: number; at: number; tool: 'min' | 'max'; target: 'min' | 'max' }[] = []
  for (let k = 0; k < 3; k++) {
    for (const ts of ['min', 'max'] as const) {
      for (const gs of ['min', 'max'] as const) {
        const a = tool[ts === 'min' ? 0 : 1][k]
        const b = target[gs === 'min' ? 0 : 1][k]
        if (Math.abs(a - b) <= EPS) out.push({ axis: k, at: b, tool: ts, target: gs })
      }
    }
  }
  return out
}

/**
 * One sentence on where a tool sits against its target and how to fix it.
 * op: what the boolean does; distance: the exact nearest distance when known.
 */
export function booleanWhere(op: 'cut' | 'union' | 'intersect', toolName: string, tool: BBox, targetName: string, target: BBox, distance?: number): string {
  const parts = [`"${toolName}" spans ${boxText(tool)}, "${targetName}" ${boxText(target)}`]
  // Per axis: positive = gap between the boxes, negative = overlap depth.
  const gaps = [0, 1, 2].map((k) => Math.max(tool[0][k] - target[1][k], target[0][k] - tool[1][k]))
  const apart = gaps.some((g) => g > EPS)
  if (distance !== undefined && Number.isFinite(distance)) parts.push(`nearest distance ${f2(distance)} mm`)
  const fixes: string[] = []
  if (apart) {
    // Move along the axis with the largest gap, so the tool reaches 0.5 mm into the target.
    const k = gaps.indexOf(Math.max(...gaps))
    const toward = tool[0][k] > target[1][k] ? -1 : 1
    const move = gaps[k] + 0.5
    if (distance === undefined) parts.push(`the boxes are ${f2(gaps[k])} mm apart along ${AX[k]}`)
    fixes.push(`move "${toolName}" ${f2(move)} mm along ${toward < 0 ? '-' : '+'}${AX[k]} so it overlaps "${targetName}" by 0.5 mm`)
  }
  const touching = gaps.map((g, k) => (Math.abs(g) <= EPS ? k : -1)).filter((k) => k >= 0)
  for (const c of coplanarFaces(tool, target)) {
    const side = c.tool === 'max' ? '+' : '-'
    const at = `${AX[c.axis].toLowerCase()} = ${f2(c.at)}`
    if (touching.includes(c.axis) && c.tool !== c.target) {
      // Face to face: they only touch.
      parts.push(`its ${side}${AX[c.axis]} face only touches the ${c.target === 'max' ? '+' : '-'}${AX[c.axis]} face of "${targetName}" at ${at}`)
      if (op !== 'union') fixes.push(`move "${toolName}" 0.5 mm along ${c.tool === 'max' ? '+' : '-'}${AX[c.axis]} into "${targetName}"`)
      else fixes.push(`overlap them by 0.3 mm (move "${toolName}" 0.3 mm along ${c.tool === 'max' ? '+' : '-'}${AX[c.axis]}) so the union is one solid`)
    } else if (c.tool === c.target) {
      parts.push(`its ${side}${AX[c.axis]} face is coplanar with the ${side}${AX[c.axis]} face of "${targetName}" at ${at}`)
      if (op === 'cut') fixes.push(`make "${toolName}" 1 mm longer past ${at} (along ${side}${AX[c.axis]}) so it cuts clean through that face`)
    }
  }
  if (!apart && !fixes.length && distance !== undefined && distance > EPS) {
    parts.push(`the boxes overlap but the solids do not: "${toolName}" sits in an empty space of "${targetName}" (a cavity or beside a curved face)`)
    fixes.push(`move it ${f2(distance + 0.5)} mm toward the material, or check its position with measure_between`)
  }
  return `${parts.join('; ')}${fixes.length ? `. Fix: ${[...new Set(fixes)].join(', or ')}` : ''}`
}
