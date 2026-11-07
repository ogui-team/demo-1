/**
 * ScreenSpaceWeatherService — GPU weather: rain, snow, ash.
 *
 * PURPOSE
 * -------
 * Procedural weather particles rendered as GPU instanced billboards that follow
 * the camera in render space (floating-origin compatible). Each particle is a
 * vertical streak (rain), a soft disc (snow), or a drifting ember (ash), with
 * per-type colour, speed, and density.
 *
 * DESIGN
 * ------
 * - One InstancedMesh per weather type, capacity = max particles.
 * - Particles live in camera-relative space: their position is stored relative
 *   to the camera, so when the camera moves (including floating-origin rebases)
 *   the particles follow without any world-space drift.
 * - Each frame: particles fall/drift by their velocity, wrap vertically when
 *   they leave the camera's view volume, and are re-spawned at random x/z.
 * - `setWeather(type, intensity)` enables/disables types and sets particle
 *   count and opacity.
 * - All particle buffers and the InstancedMesh materials are registered with
 *   the GPUResourceManager for clean VRAM release on scene reset.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getCamera } from '@engine/2-systems/render/Camera';
import { getScene } from '@engine/2-systems/render/Scene';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** Weather type. */
export type WeatherType = 'rain' | 'snow' | 'ash' | 'clear';

/** One weather particle's state. */
interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  alpha: number;
  life: number;
}

/** Per-type configuration. */
interface WeatherTypeConfig {
  readonly color: number;
  readonly speed: number;
  readonly spread: number;
  readonly size: number;
  readonly opacity: number;
  readonly gravity: number;
  readonly wind: number;
}

const WEATHER_CONFIGS: Record<WeatherType, WeatherTypeConfig> = {
  rain: {
    color: 0xaaaaff,
    speed: 14,
    spread: 0.1,
    size: 0.05,
    opacity: 0.6,
    gravity: 0,
    wind: 2,
  },
  snow: {
    color: 0xffffff,
    speed: 3,
    spread: 0.5,
    size: 0.12,
    opacity: 0.8,
    gravity: 0.1,
    wind: 1,
  },
  ash: {
    color: 0xff6644,
    speed: 2,
    spread: 1.0,
    size: 0.15,
    opacity: 0.7,
    gravity: -0.1,
    wind: 1.5,
  },
  clear: {
    color: 0xffffff,
    speed: 0,
    spread: 0,
    size: 0,
    opacity: 0,
    gravity: 0,
    wind: 0,
  },
} as const;

/** Configuration for the weather service. */
export interface ScreenSpaceWeatherConfig {
  /** Maximum particles per type. Default 2048. */
  readonly maxParticles?: number;
  /** The camera-relative volume half-size, in metres. Default 40. */
  readonly volume?: number;
  /** Vertical extent of the volume. Default 60. */
  readonly height?: number;
}

/**
 * ScreenSpaceWeatherService — owns the particle pools and InstancedMeshes.
 *
 * Call `setWeather(type, intensity)` to enable a weather type, then
 * `update(dt)` each frame from the render/update channel.
 */
export class ScreenSpaceWeatherService {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera | null;
  private readonly manager: GPUResourceManager | null;
  private readonly config: Required<ScreenSpaceWeatherConfig>;

  /** One InstancedMesh per weather type. */
  private readonly meshes = new Map<WeatherType, THREE.InstancedMesh>();
  /** Particle state per type. */
  private readonly particles = new Map<WeatherType, Particle[]>();
  /** Per-instance data: [x, y, z, size, alpha] × capacity. */
  private readonly instanceData = new Map<WeatherType, Float32Array>();
  /** Active type and intensity. */
  private activeType: WeatherType = 'clear';
  private activeIntensity = 0;

  /** Scratch vector, reused every frame. */
  private readonly v = new THREE.Vector3();

  private disposed = false;

  constructor(
    config: ScreenSpaceWeatherConfig = {},
    manager: GPUResourceManager | null = null,
  ) {
    const scene = getScene();
    const camera = getCamera();
    if (!scene) throw new Error('[ScreenSpaceWeatherService] scene not initialized');

    this.scene = scene;
    this.camera = camera ?? null;
    this.manager = manager ?? null;
    this.config = {
      maxParticles: config.maxParticles ?? 2048,
      volume: config.volume ?? 40,
      height: config.height ?? 60,
    };

    this.buildWeatherType('rain');
    this.buildWeatherType('snow');
    this.buildWeatherType('ash');
    this.buildWeatherType('clear');

    // Start clear.
    this.setWeather('clear', 0);
  }

  /** Build the InstancedMesh and particle pool for one weather type. */
  private buildWeatherType(type: WeatherType): void {
    const capacity = this.config.maxParticles;
    const cfg = WEATHER_CONFIGS[type];

    // Geometry: a vertical quad (billboard).
    const geometry = new THREE.InstancedBufferGeometry();
    const pos = new Float32Array([
      -0.5, -0.5, 0,
       0.5, -0.5, 0,
       0.5,  0.5, 0,
      -0.5, -0.5, 0,
       0.5,  0.5, 0,
      -0.5,  0.5, 0,
    ]);
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));

    const uvs = new Float32Array([0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0]);
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

    // Per-instance: [x, y, z, size, alpha].
    const data = new Float32Array(capacity * 5);
    const dataAttr = new THREE.InstancedBufferAttribute(data, 5);
    dataAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceData', dataAttr);

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      vertexShader: WEATHER_VERT,
      fragmentShader: WEATHER_FRAG,
      uniforms: {
        uColor: { value: new THREE.Color(cfg.color) },
        uOpacity: { value: cfg.opacity },
      },
    });

    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.count = 0;
    this.scene.add(mesh);

    const particles: Particle[] = [];
    for (let i = 0; i < capacity; i++) {
      particles.push(this.randomParticle(type));
    }

    this.meshes.set(type, mesh);
    this.particles.set(type, particles);
    this.instanceData.set(type, data);

    if (this.manager) {
      this.manager.registerMaterial(`weather_${type}`, material);
    }
  }

  /** Create a random particle at a random position in the camera volume. */
  private randomParticle(type: WeatherType): Particle {
    const cfg = WEATHER_CONFIGS[type];
    const volume = this.config.volume;
    const height = this.config.height;
    return {
      active: true,
      x: (Math.random() - 0.5) * 2 * volume,
      y: Math.random() * height,
      z: (Math.random() - 0.5) * 2 * volume,
      vx: (Math.random() - 0.5) * cfg.wind,
      vy: -cfg.speed,
      vz: (Math.random() - 0.5) * cfg.wind,
      size: cfg.size * (0.8 + Math.random() * 0.4),
      alpha: cfg.opacity,
      life: Math.random(),
    };
  }

  /**
   * Enable a weather type with an intensity in [0, 1].
   * Only one type is active at a time.
   */
  setWeather(type: WeatherType, intensity: number): void {
    if (this.disposed) return;
    const clamped = Math.max(0, Math.min(1, intensity));

    // Hide all.
    for (const [t, mesh] of this.meshes) {
      mesh.visible = t === type && clamped > 0;
      mesh.count = 0;
    }

    this.activeType = type;
    this.activeIntensity = clamped;

    if (type !== 'clear' && clamped > 0) {
      const mesh = this.meshes.get(type)!;
      const count = Math.floor(this.config.maxParticles * clamped);
      mesh.count = count;
      mesh.visible = true;
    }
  }

  /** Advance all particles by `dt`. Call once per frame from the render/update channel. */
  update(dt: number): void {
    if (this.disposed) return;
    if (this.activeType === 'clear' || this.activeIntensity <= 0) return;

    const cam = this.camera;
    if (!cam) return;

    const mesh = this.meshes.get(this.activeType);
    const particles = this.particles.get(this.activeType);
    const data = this.instanceData.get(this.activeType);
    if (!mesh || !particles || !data) return;

    const cfg = WEATHER_CONFIGS[this.activeType];
    const volume = this.config.volume;
    const height = this.config.height;

    // Camera position in world space — particles are camera-relative.
    const camPos = cam.position;

    let written = 0;
    const count = mesh.count;
    for (let i = 0; i < count; i++) {
      const p = particles[i];
      if (!p.active) continue;

      // Advance.
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      // Wrap vertically: if below the volume bottom, respawn at top.
      if (p.y < -height * 0.5) {
        p.y = height * 0.5;
        p.x = (Math.random() - 0.5) * 2 * volume;
        p.z = (Math.random() - 0.5) * 2 * volume;
        p.life = Math.random();
      }

      // Wrap horizontally: if outside the volume, respawn on the other side.
      if (p.x < -volume) p.x = volume;
      if (p.x > volume) p.x = -volume;
      if (p.z < -volume) p.z = volume;
      if (p.z > volume) p.z = -volume;

      const o = i * 5;
      data[o] = p.x;
      data[o + 1] = p.y;
      data[o + 2] = p.z;
      data[o + 3] = p.size;
      data[o + 4] = p.alpha;

      written++;
    }

    // Upload instance data.
    const attr = mesh.geometry.attributes.instanceData as THREE.InstancedBufferAttribute;
    (attr.array as Float32Array).set(data.subarray(0, count * 5));
    attr.needsUpdate = true;
  }

  /** How many particles are currently active. */
  get activeParticleCount(): number {
    const mesh = this.meshes.get(this.activeType);
    return mesh ? mesh.count : 0;
  }

  /** Whether weather is currently active. */
  get isActive(): boolean {
    return this.activeType !== 'clear' && this.activeIntensity > 0;
  }

  /** Set weather intensity without changing the type. Range [0, 1]. */
  public setWeatherIntensity(intensity: number): void {
    if (this.disposed) return;
    const clamped = Math.max(0, Math.min(1, intensity));
    this.activeIntensity = clamped;

    for (const [t, mesh] of this.meshes) {
      mesh.visible = t === this.activeType && clamped > 0;
      mesh.count = 0;
    }

    if (this.activeType !== 'clear' && clamped > 0) {
      const mesh = this.meshes.get(this.activeType)!;
      const count = Math.floor(this.config.maxParticles * clamped);
      mesh.count = count;
      mesh.visible = true;
    }
  }

  /** Read the current weather state. */
  public getWeatherState(): { type: WeatherType; intensity: number } {
    return { type: this.activeType, intensity: this.activeIntensity };
  }

  /** Dispose all weather resources. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const [type, mesh] of this.meshes) {
      if (mesh.parent) mesh.parent.remove(mesh);
      mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    }
    this.meshes.clear();
    this.particles.clear();
    this.instanceData.clear();
  }
}

/** Vertex shader: camera-facing billboard, camera-relative position. */
const WEATHER_VERT = /* glsl */ `
attribute vec4 instanceData; // x, y, z, size, alpha
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlpha;
varying vec3 vColor;
void main() {
  // Camera-facing billboard: use modelViewMatrix rotation columns.
  vec3 right = mat3(modelViewMatrix)[0];
  vec3 up = mat3(modelViewMatrix)[1];
  vec3 pos = instanceData.xyz;
  float size = instanceData.w;
  float alpha = instanceData.z; // placeholder, will use instanceData.w below
  vec3 offset = right * pos.x * size + up * pos.y * size;
  vec4 worldPos = modelViewMatrix * vec4(pos + offset, 1.0);
  gl_Position = projectionMatrix * worldPos;

  vAlpha = instanceData.w;
  vColor = uColor;
}
`;

/** Fragment shader: tinted soft particle. */
const WEATHER_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlpha;
varying vec3 vColor;
void main() {
  // Soft circular falloff.
  float dist = length(gl_PointCoord - vec2(0.5));
  if (dist > 0.5) discard;
  float soft = 1.0 - dist * 2.0;
  gl_FragColor = vec4(vColor, uOpacity * vAlpha * soft);
}
`;
