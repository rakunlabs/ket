// The model as USDZ for AR Quick Look, the AR viewer of iPhones and iPads
// (Safari has no WebXR). The motion goes along as an animation.

import * as THREE from 'three'
import { USDZExporter } from 'three/addons/exporters/USDZExporter.js'

import type { ViewerMotion } from '../engine/viewer-html'

export async function toUSDZ(model: THREE.Group, groups: Map<string, THREE.Group>, motion?: ViewerMotion): Promise<Uint8Array> {
  const tracks: THREE.KeyframeTrack[] = []
  if (motion) {
    const times = motion.values.map((_, i) => i / motion.fps)
    for (const [name, p] of Object.entries(motion.poses)) {
      const g = groups.get(name)
      if (!g) continue
      const part = (from: number, n: number) => times.flatMap((_, i) => p.slice(i * 7 + from, i * 7 + from + n))
      tracks.push(new THREE.VectorKeyframeTrack(`${g.uuid}.position`, times, part(0, 3)), new THREE.QuaternionKeyframeTrack(`${g.uuid}.quaternion`, times, part(3, 4)))
    }
  }
  model.updateMatrixWorld(true)
  const out = await new USDZExporter().parseAsync(model, {
    quickLookCompatible: true,
    animations: tracks.length ? [new THREE.AnimationClip('motion', -1, tracks)] : [],
    animationFrameRate: motion?.fps ?? 60,
  })
  return new Uint8Array(out)
}
