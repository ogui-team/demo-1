/**
 * TropicalHorrorEffects — 70s post-processing visual effects.
 *
 * Applies sepia, contrast, letterbox, mirror, VHS glitch, and film grain
 * effects through a fullscreen quad shader. One effect active at a time.
 *
 * Layer: 2-systems (render-adjacent). Uses three.js directly.
 */

import * as THREE from 'three';

const FRAG_SHADER = `
  uniform sampler2D uMap;
  uniform float uTime;
  uniform float uIntensity;
  uniform int uEffect;
  varying vec2 vUv;

  void main() {
    vec4 color = texture2D(uMap, vUv);

    if (uEffect == 1) { // sepia
      vec3 sepia = vec3(
        dot(color.rgb, vec3(0.393, 0.769, 0.189)),
        dot(color.rgb, vec3(0.349, 0.686, 0.168)),
        dot(color.rgb, vec3(0.272, 0.534, 0.131))
      );
      color.rgb = mix(color.rgb, sepia, uIntensity);
    } else if (uEffect == 2) { // contrast
      float contrast = 1.0 + uIntensity * 2.0;
      color.rgb = (color.rgb - 0.5) * contrast + 0.5;
    } else if (uEffect == 3) { // letterbox
      float bar = smoothstep(0.45, 0.55, abs(vUv.y - 0.5));
      color.rgb *= mix(1.0, 0.1, bar * uIntensity);
    } else if (uEffect == 4) { // mirror
      float mirrored = fract(vUv.x * 2.0);
      if (mod(floor(vUv.x * 2.0), 2.0) > 0.5) mirrored = 1.0 - mirrored;
      color = texture2D(uMap, vec2(mirrored, vUv.y));
    } else if (uEffect == 5) { // vhs_glitch
      float glitch = sin(uTime * 60.0 + vUv.y * 50.0) * 0.02 * uIntensity;
      vec2 shifted = vUv + vec2(glitch, 0.0);
      color = texture2D(uMap, shifted);
      color.rgb += sin(uTime * 30.0) * 0.05 * uIntensity;
    } else if (uEffect == 6) { // film_grain
      float noise = random(vUv + uTime) * 0.1 * uIntensity;
      color.rgb += noise;
    }

    gl_FragColor = color;
  }

  float random(vec2 st) {
    return fract(sin(dot(st.xy, vec2(12.9898, 78.233))) * 43758.5453);
  }
`;

const VERT_SHADER = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position, 1.0);
  }
`;

type EffectName = 'none' | 'sepia' | 'contrast' | 'letterbox' | 'mirror' | 'vhs_glitch' | 'film_grain';

const EFFECT_INDEX: Record<EffectName, number> = {
  none: 0,
  sepia: 1,
  contrast: 2,
  letterbox: 3,
  mirror: 4,
  vhs_glitch: 5,
  film_grain: 6,
};

export class TropicalHorrorEffects {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.OrthographicCamera;
  private readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly timeUniform: THREE.Uniform<number>;
  private readonly intensityUniform: THREE.Uniform<number>;
  private readonly effectUniform: THREE.Uniform<number>;
  private currentEffect: EffectName = 'none';

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.timeUniform = { value: 0 } as THREE.Uniform<number>;
    this.intensityUniform = { value: 0 } as THREE.Uniform<number>;
    this.effectUniform = { value: 0 } as THREE.Uniform<number>;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: null },
        uTime: this.timeUniform,
        uIntensity: this.intensityUniform,
        uEffect: this.effectUniform,
      },
      vertexShader: VERT_SHADER,
      fragmentShader: FRAG_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });

    const geometry = new THREE.PlaneGeometry(2, 2);
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.position.z = 0.5;

    this.disableEffect();
  }

  enableEffect(effect: EffectName): void {
    if (this.currentEffect === effect) return;
    this.currentEffect = effect;
    this.effectUniform.value = EFFECT_INDEX[effect];
    this.intensityUniform.value = 0.6;
    if (!this.scene.children.includes(this.mesh)) {
      this.scene.add(this.mesh);
    }
  }

  disableEffect(): void {
    if (this.currentEffect === 'none') return;
    this.currentEffect = 'none';
    this.effectUniform.value = 0;
    this.intensityUniform.value = 0;
    this.scene.remove(this.mesh);
  }

  setEffectIntensity(intensity: number): void {
    this.intensityUniform.value = Math.min(Math.max(intensity, 0), 1);
  }

  update(deltaTime: number): void {
    this.timeUniform.value += deltaTime;
  }

  dispose(): void {
    this.disableEffect();
    (this.material as { map?: THREE.Texture }).map?.dispose();
    this.material.dispose();
    const geom = this.mesh.geometry as THREE.BufferGeometry;
    geom.dispose();
  }
}
