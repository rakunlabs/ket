// The published design as a three.js model for AR: metres, Y up, standing on
// the origin. One group per body, so the motion can move it.

import * as THREE from 'three'

import { type PackedBody, unpackColors, unpackIndices, unpackPositions } from '../engine/mesh-pack'
import { boxOf, footOffset } from './page-data'

export function buildModel(bodies: PackedBody[], meshes: ArrayBuffer): { model: THREE.Group; groups: Map<string, THREE.Group> } {
  const model = new THREE.Group()
  model.rotation.x = -Math.PI / 2
  model.scale.setScalar(0.001)
  model.position.set(...footOffset(boxOf(bodies)))
  const groups = new Map<string, THREE.Group>()
  for (const b of bodies) {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(unpackPositions(meshes, b), 3))
    geo.setIndex(new THREE.BufferAttribute(unpackIndices(meshes, b), 1))
    geo.computeVertexNormals()
    const rgb = unpackColors(meshes, b)
    if (rgb) geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3))
    const see = b.opacity < 1
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: rgb ? 0xffffff : b.color, vertexColors: !!rgb, metalness: b.metalness, roughness: b.roughness, transparent: see, opacity: b.opacity, depthWrite: !see }))
    // Moving bodies leave the box they were built in.
    mesh.frustumCulled = false
    const group = new THREE.Group()
    group.add(mesh)
    model.add(group)
    groups.set(b.name, group)
  }
  return { model, groups }
}
