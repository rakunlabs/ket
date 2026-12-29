// The floor of the CAD view: a grid without an edge that fades out toward the
// horizon, with the X and Y axes drawn right across it. The spacing follows
// the zoom in steps of ten, and the levels blend so that nothing pops.

import * as THREE from 'three'

const vertex = /* glsl */ `
varying vec2 vPos;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vPos = world.xy;
  gl_Position = projectionMatrix * viewMatrix * world;
}`

const fragment = /* glsl */ `
varying vec2 vPos;
uniform float uStep;
uniform float uBlend;
uniform float uReach;
uniform vec2 uCenter;
uniform vec3 uMinor;
uniform vec3 uMajor;
uniform vec3 uAxis;

float lines(float spacing) {
  vec2 q = vPos / spacing;
  vec2 w = max(fwidth(q), vec2(1e-6));
  vec2 d = abs(fract(q - 0.5) - 0.5) / w;
  // Lines closer than a few pixels would turn into a moiré: fade them.
  vec2 a = (1.0 - min(d, 1.0)) * (1.0 - smoothstep(0.15, 0.45, w));
  return max(a.x, a.y);
}

// across: distance from the axis; along: position on it.
float axis(float across, float along) {
  float px = max(fwidth(across), 1e-6);
  float line = 1.0 - smoothstep(0.3, 1.1, abs(across) / px);
  float q = along / (uStep * 10.0);
  float w = max(fwidth(q), 1e-6);
  float tick = (1.0 - min(abs(fract(q - 0.5) - 0.5) / w, 1.0)) * (1.0 - smoothstep(0.03, 0.12, w));
  return max(line, tick * (1.0 - smoothstep(3.0, 4.0, abs(across) / px)));
}

void main() {
  float fade = 1.0 - smoothstep(0.15, 1.0, distance(vPos, uCenter) / uReach);
  float a = lines(uStep) * (1.0 - uBlend);
  float b = lines(uStep * 10.0);
  float c = lines(uStep * 100.0) * uBlend;
  vec3 color = mix(uMinor, mix(uMajor, uMinor, uBlend), step(a, b));
  float alpha = max(a, b);
  color = mix(color, uMajor, c);
  alpha = max(alpha, c);
  float x = max(axis(vPos.y, vPos.x), axis(vPos.x, vPos.y));
  color = mix(color, uAxis, x);
  alpha = max(alpha, x) * fade;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(color, alpha);
  #include <colorspace_fragment>
}`

/** Spacing of the fine lines for a camera distance, and how far it is on the way to the next step of ten (0..1). */
export function gridLevel(distance: number): { step: number; blend: number } {
  const level = Math.log10(Math.max(distance, 1e-3) / 25)
  const whole = Math.floor(level)
  return { step: 10 ** whole, blend: level - whole }
}

export class GroundGrid extends THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  constructor() {
    super(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uStep: { value: 10 },
          uBlend: { value: 0 },
          uReach: { value: 1000 },
          uCenter: { value: new THREE.Vector2() },
          uMinor: { value: new THREE.Color() },
          uMajor: { value: new THREE.Color() },
          uAxis: { value: new THREE.Color() },
        },
      }),
    )
    this.frustumCulled = false
    this.renderOrder = -1
  }

  setColors(minor: number, major: number, axis: number) {
    const u = this.material.uniforms
    u.uMinor.value.set(minor)
    u.uMajor.value.set(major)
    u.uAxis.value.set(axis)
  }

  /** How far from the point looked at the grid is drawn, for a camera distance. */
  static reach(distance: number) {
    return distance * 5
  }

  /** Centres the grid under what the camera looks at and picks its spacing. */
  follow(target: THREE.Vector3, distance: number) {
    const u = this.material.uniforms
    const reach = GroundGrid.reach(distance)
    const { step, blend } = gridLevel(distance)
    this.position.set(target.x, target.y, 0)
    this.scale.set(reach, reach, 1)
    u.uCenter.value.set(target.x, target.y)
    u.uReach.value = reach
    u.uStep.value = step
    u.uBlend.value = blend
  }

  dispose() {
    this.geometry.dispose()
    this.material.dispose()
  }
}
