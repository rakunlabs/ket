// The sketch look: light solids with coloured outlines, and the lines behind
// them faint, like a drawing on paper. The Sketch view draws every body with
// it, and the modules of a plan are drawn with it until they are built.

import * as THREE from 'three'

import type { DrawnModule, DrawnShape } from '../engine/plan'

/** Width of the outline of round shapes, screen px. */
const LINE_PX = 1.4

/** Back faces pushed out by a constant width on screen: the outline of round shapes, which have no edge there. */
function silhouetteMaterial(color: THREE.ColorRepresentation, size: THREE.Vector2, clip: THREE.Plane[], opacity: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide, clippingPlanes: clip, transparent: opacity < 1, opacity })
  m.onBeforeCompile = (s) => {
    s.uniforms.uSize = { value: size }
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform vec2 uSize;').replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      vec3 outward = normalize(normalMatrix * normal);
      vec2 along = (projectionMatrix * vec4(outward, 0.0)).xy * uSize;
      gl_Position.xy += normalize(along + vec2(1e-9)) * ${(LINE_PX * 2).toFixed(2)} / uSize * gl_Position.w;`,
    )
  }
  m.customProgramCacheKey = () => 'ket-silhouette'
  return m
}

/** The solid part: nearly the background, tinted with the line colour. */
export function sketchFill(line: THREE.ColorRepresentation, paper: THREE.ColorRepresentation, clip: THREE.Plane[] = []): THREE.MeshStandardMaterial {
  const tint = new THREE.Color(paper).lerp(new THREE.Color(line), 0.1)
  return new THREE.MeshStandardMaterial({
    // Mostly its own light: sides stay as light as paper, with a hint of shading.
    color: tint.clone().multiplyScalar(0.25),
    emissive: tint,
    emissiveIntensity: 0.78,
    roughness: 1,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    clippingPlanes: clip,
  })
}

/** Outline, edges and the faint edges behind, for a solid already in the scene. */
export function sketchLines(solid: THREE.BufferGeometry, edges: THREE.BufferGeometry, color: THREE.ColorRepresentation, size: THREE.Vector2, clip: THREE.Plane[] = []): THREE.Object3D[] {
  const outline = new THREE.Mesh(solid, silhouetteMaterial(color, size, clip, 1))
  const seen = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color, clippingPlanes: clip }))
  const behind = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color, clippingPlanes: clip, transparent: true, opacity: 0.16, depthTest: false }))
  behind.renderOrder = 3
  for (const o of [outline, seen, behind]) o.userData.overlayLine = true
  return [outline, seen, behind]
}

function solidOf(s: DrawnShape): THREE.BufferGeometry {
  switch (s.kind) {
    case 'box': {
      const g = new THREE.BoxGeometry(...s.size)
      // About X, then Y, then Z, like the engine.
      const r = s.rotate.map((d) => (d * Math.PI) / 180)
      g.rotateX(r[0]).rotateY(r[1]).rotateZ(r[2])
      return g.translate(...s.center)
    }
    case 'cylinder': {
      const a = new THREE.Vector3(...s.from)
      const b = new THREE.Vector3(...s.to)
      const g = new THREE.CylinderGeometry(s.r2, s.r, a.distanceTo(b), 48)
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()))
      const mid = a.add(b).multiplyScalar(0.5)
      return g.translate(mid.x, mid.y, mid.z)
    }
    case 'sphere':
      return new THREE.SphereGeometry(s.r, 40, 24).translate(...s.center)
    case 'outline': {
      const lo = Math.min(s.from, s.to)
      const g = new THREE.ExtrudeGeometry(new THREE.Shape(s.points.map((p) => new THREE.Vector2(...p))), { depth: Math.abs(s.to - s.from), bevelEnabled: false }).translate(0, 0, lo)
      // (u, v, w) of the plane to world; XZ is left-handed, so its triangles turn round.
      if (s.plane === 'YZ') return g.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1))
      if (s.plane === 'XZ') {
        g.applyMatrix4(new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1))
        const p = g.getAttribute('position') as THREE.BufferAttribute
        const flipped = new Float32Array(p.count * 3)
        for (let i = 0; i < p.count; i += 3) for (const [k, j] of [0, 2, 1].entries()) flipped.set([p.getX(i + j), p.getY(i + j), p.getZ(i + j)], (i + k) * 3)
        const out = new THREE.BufferGeometry()
        out.setAttribute('position', new THREE.BufferAttribute(flipped, 3))
        out.computeVertexNormals()
        g.dispose()
        return out
      }
      return g
    }
  }
}

/** A module of the plan as a sketch, in its own colour. */
export function moduleObject(m: DrawnModule, paper: THREE.ColorRepresentation, size: THREE.Vector2, clip: THREE.Plane[] = []): THREE.Group {
  const g = new THREE.Group()
  g.userData.name = `plan:${m.name}`
  for (const s of m.shapes) {
    const solid = solidOf(s)
    const fill = new THREE.Mesh(solid, sketchFill(m.color, paper, clip))
    fill.userData.overlayLine = true
    g.add(fill, ...sketchLines(solid, new THREE.EdgesGeometry(solid, 25), m.color, size, clip))
  }
  return g
}
