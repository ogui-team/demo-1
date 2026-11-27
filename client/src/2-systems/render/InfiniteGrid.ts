// File: client/src/2-systems/render/InfiniteGrid.ts
//
// Milestone 2 — infinite procedural editor grid.
//
// A single camera-following plane with a fragment shader that draws a world-space
// grid with screen-space anti-aliasing (fwidth), dual-level major/minor lines, and
// a distance fade. No geometry per line, no GridHelper: one draw call, infinite
// extent, crisp at any altitude. The plane is re-centred on the camera each frame
// (snapped to the minor spacing so the lines never swim).

import * as THREE from 'three';

export interface InfiniteGridOptions {
  minorSpacing?: number;
  majorSpacing?: number;
  colorMinor?: number;
  colorMajor?: number;
  /** Distance (m) at which the grid fades out. */
  fadeDistance?: number;
}

const VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
varying vec3 vWorld;
uniform vec3 uCameraPos;
uniform float uMinor;
uniform float uMajor;
uniform vec3 uColorMinor;
uniform vec3 uColorMajor;
uniform float uFade;

// Screen-space anti-aliased grid line: 1.0 on the line, 0.0 between.
float gridLine(vec2 coord, float spacing, float thickness) {
  vec2 c = coord / spacing;
  vec2 g = abs(fract(c - 0.5) - 0.5) / fwidth(c);
  float l = min(g.x, g.y);
  return 1.0 - min(l / thickness, 1.0);
}

void main() {
  vec2 coord = vWorld.xz;
  float minor = gridLine(coord, uMinor, 1.0);
  float major = gridLine(coord, uMajor, 1.6);
  float dist = distance(vWorld.xz, uCameraPos.xz);
  float fade = 1.0 - smoothstep(uFade * 0.5, uFade, dist);
  float alpha = max(minor * 0.45, major) * fade;
  if (alpha < 0.01) discard;
  vec3 color = mix(uColorMinor, uColorMajor, major);
  gl_FragColor = vec4(color, alpha);
}
`;

export class InfiniteGrid {
  readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly minorSpacing: number;

  constructor(options: InfiniteGridOptions = {}) {
    this.minorSpacing = options.minorSpacing ?? 1;
    const majorSpacing = options.majorSpacing ?? this.minorSpacing * 5;

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      extensions: { derivatives: true },
      uniforms: {
        uCameraPos: { value: new THREE.Vector3() },
        uMinor: { value: this.minorSpacing },
        uMajor: { value: majorSpacing },
        uColorMinor: { value: new THREE.Color(options.colorMinor ?? 0x3a3a44) },
        uColorMajor: { value: new THREE.Color(options.colorMajor ?? 0x6a6a78) },
        uFade: { value: options.fadeDistance ?? 400 },
      },
    });

    const geometry = new THREE.PlaneGeometry(2_000_000, 2_000_000);
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
    this.mesh.name = 'infiniteEditorGrid';
  }

  /** Follow the camera (XZ), snapped to the minor spacing so lines don't swim. */
  update(camera: THREE.Camera): void {
    const p = camera.position;
    const s = this.minorSpacing;
    this.mesh.position.set(Math.round(p.x / s) * s, 0, Math.round(p.z / s) * s);
    (this.material.uniforms.uCameraPos.value as THREE.Vector3).copy(p);
  }

  setVisible(visible: boolean): void {
    this.mesh.visible = visible;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}