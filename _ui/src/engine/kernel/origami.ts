// Folded paper as solids: the flat sheet, and each facet extruded by the
// thickness and put where the folds have carried it.

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import type { Feature } from '../doc'
import type { Kernel } from '../kernel'
import { axisAngle, facetOf, facetPose, paperOutline, solveOrigami } from '../origami'

function sheet(points: [number, number][], thickness: number): Shape3D {
  let pen = R.draw(points[0])
  for (const p of points.slice(1)) pen = pen.lineTo(p)
  return pen.close().sketchOnPlane('XY').extrude(thickness) as Shape3D
}

export function makeOrigami(k: Kernel, f: Extract<Feature, { type: 'origami' }>, warnings: string[]): Shape3D {
  const s = solveOrigami(f, k.parameters)
  k.origami.set(f.name, s)
  const have = k.doc?.features.filter((x) => x.type === 'origami_facet' && x.of === f.name).length ?? 0
  if (have !== s.facets.length) warnings.push(`the folds make ${s.facets.length} pieces but the design has ${have}: run origami again with replace: true to make the pieces anew`)
  return sheet(paperOutline(f, k.parameters), s.thickness)
}

export function makeOrigamiFacet(k: Kernel, f: Extract<Feature, { type: 'origami_facet' }>): Shape3D {
  const { state, index } = facetOf(k.doc!, f, k.parameters, k.origami)
  const pose = facetPose(state, index)
  const { axis, angle } = axisAngle(pose.r)
  let s = sheet(state.facets[index].poly, state.thickness)
  if (angle) s = s.rotate(angle, [0, 0, 0], axis)
  return s.translate(pose.t) as Shape3D
}
