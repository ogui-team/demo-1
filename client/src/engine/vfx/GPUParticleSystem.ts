/**
 * GPUParticleSystem — high-performance GPU particle engine for spell FX.
 *
 * PURPOSE
 * -------
 * Instanced particle system for spell effects and elemental impacts:
 * fire explosions, ice shards, lightning sparks, poison clouds. Particles
 * are simulated on the CPU (simple Euler integration) but rendered as a
 * single InstancedMesh draw call per emitter type, with per-instance
 * position, size, color, and alpha.
 *
 * DESIGN
 * ------
 * - Burst emitters: fire N particles once at spawn (explosions, impacts).
 * - Continuous emitters: spawn particles at a rate over time (poison clouds,
 *   lingering fire).
 * - Per-particle: lifetime, position, velocity, gravity, size, color ramp,
 *   alpha fade-out over lifetime.
 * - Color/alpha ramps: particles interpolate between start and end color
 *   based on normalized age.
 * - All particle buffers and InstancedMesh materials are registered with
 *   the GPUResourceManager for clean VRAM release on scene reset.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getScene } from '@engine/2-systems/render/Scene';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** Particle emitter kind. */
export type EmitterKind = 'burst' | 'continuous';

/** Particle visual preset. */
export type ParticlePreset = 'fire' | 'ice' | 'lightning' | 'poison';

/** Per-particle state. */
interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  lifetime: number;
  size: number;
  startSize: number;
  endSize: number;
  startR: number;
  startG: number;
  startB: number;
  endR: number;
  endG: number;
  endB: number;
  startAlpha: number;
  endAlpha: number;
  gravity: number;
  drag: number;
}

/** Preset definitions. */
const PRESETS: Record<ParticlePreset, {
  colorStart: number;
  colorEnd: number;
  alphaStart: number;
  alphaEnd: number;
  sizeStart: number;
  sizeEnd: number;
  gravity: number;
  drag: number;
  speed: number;
  lifetime: number;
}> = {
  fire: {
    colorStart: 0xffaa00,
    colorEnd: 0xff0000,
    alphaStart: 1.0,
    alphaEnd: 0.0,
    sizeStart: 0.4,
    sizeEnd: 0.05,
    gravity: -0.5,
    drag: 0.98,
    speed: 6,
    lifetime: 0.8,
  },
  ice: {
    colorStart: 0xccffff,
    colorEnd: 0x99ccff,
    alphaStart: 0.9,
    alphaEnd: 0.1,
    sizeStart: 0.3,
    sizeEnd: 0.1,
    gravity: -0.2,
    drag: 0.99,
    speed: 4,
    lifetime: 1.2,
  },
  lightning: {
    colorStart: 0xaaaaff,
    colorEnd: 0x5555ff,
    alphaStart: 1.0,
    alphaEnd: 0.0,
    sizeStart: 0.15,
    sizeEnd: 0.02,
    gravity: 0,
    drag: 1.0,
    speed: 12,
    lifetime: 0.3,
  },
  poison: {
    colorStart: 0x66ff66,
    colorEnd: 0x336633,
    alphaStart: 0.6,
    alphaEnd: 0.0,
    sizeStart: 0.5,
    sizeEnd: 0.8,
    gravity: -0.1,
    drag: 0.995,
    speed: 2,
    lifetime: 2.0,
  },
} as const;

/** Emitter configuration. */
export interface EmitterConfig {
  /** Kind: burst (fire once) or continuous (spawn over time). */
  readonly kind: EmitterKind;
  /** Particle preset. */
  readonly preset: ParticlePreset;
  /** Burst count (for burst emitters). */
  readonly count?: number;
  /** Spawn rate per second (for continuous emitters). */
  readonly rate?: number;
  /** Max particles. Default 512. */
  readonly maxParticles?: number;
  /** Spawn position (world space). */
  readonly position: { x: number; y: number; z: number };
  /** Initial velocity spread (m/s). */
  readonly speed?: number;
  /** Gravity multiplier. Default 1. */
  readonly gravity?: number;
  /** Emitter lifetime (0 = infinite). Default 0. */
  readonly emitterLifetime?: number;
}

/** Result of spawning an emitter. */
export interface EmitterHandle {
  readonly id: number;
  /** Stop spawning new particles (burst: no-op, continuous: stop rate). */
  stop(): void;
  /** Kill all particles immediately. */
  kill(): void;
}

/**
 * GPUParticleSystem — owns the particle pools and InstancedMeshes.
 *
 * Call `spawn(config)` to create an emitter, then `update(dt)` each frame
 * from the render/update channel.
 */
export class GPUParticleSystem {
  private readonly scene: THREE.Scene;
  private readonly manager: GPUResourceManager | null;

  /** One InstancedMesh per emitter. */
  private readonly meshes = new Map<number, THREE.InstancedMesh>();
  /** Particle state per emitter. */
  private readonly particles = new Map<number, Particle[]>();
  /** Per-instance transform: [x, y, z, size] × capacity. */
  private readonly instanceTransform = new Map<number, Float32Array>();
  /** Per-instance color+alpha: [r, g, b, alpha] × capacity. */
  private readonly instanceColorAlpha = new Map<number, Float32Array>();
  /** Emitter configs. */
  private readonly emitters = new Map<number, EmitterConfig & { active: boolean; elapsed: number }>();
  /** Next unique id. */
  private nextId = 0;

  /** Scratch vector, reused every frame. */
  private readonly v = new THREE.Vector3();

  private disposed = false;

  constructor(
    config: {
      /** Default max particles per emitter. Default 512. */
      readonly defaultMaxParticles?: number;
    } = {},
    manager: GPUResourceManager | null = null,
  ) {
    const scene = getScene();
    if (!scene) throw new Error('[GPUParticleSystem] scene not initialized');

    this.scene = scene;
    this.manager = manager ?? null;
  }

  /**
   * Spawn a new particle emitter.
   * @returns an EmitterHandle to stop or kill the emitter.
   */
  spawn(config: EmitterConfig): EmitterHandle {
    if (this.disposed) {
      return { id: -1, stop: () => {}, kill: () => {} };
    }

    const id = this.nextId++;
    const maxParticles = config.maxParticles ?? 512;
    const preset = PRESETS[config.preset];

    const particles: Particle[] = [];
    for (let i = 0; i < maxParticles; i++) {
      particles.push(this.makeParticle(preset, config.position));
    }

    // Geometry: one unit quad, instanced.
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

    // Per-instance transform: [x, y, z, size].
    const transform = new Float32Array(maxParticles * 4);
    const transformAttr = new THREE.InstancedBufferAttribute(transform, 4);
    transformAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceTransform', transformAttr);

    // Per-instance color+alpha: [r, g, b, alpha].
    const colorAlpha = new Float32Array(maxParticles * 4);
    const colorAlphaAttr = new THREE.InstancedBufferAttribute(colorAlpha, 4);
    colorAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceColorAlpha', colorAlphaAttr);

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
    });
    material.name = `particle_emitter_${id}`;

    const mesh = new THREE.InstancedMesh(geometry, material, maxParticles);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.count = 0;
    this.scene.add(mesh);

    const emitter: EmitterConfig & { active: boolean; elapsed: number } = {
      ...config,
      active: true,
      elapsed: 0,
    };

    this.meshes.set(id, mesh);
    this.particles.set(id, particles);
    this.instanceTransform.set(id, transform);
    this.instanceColorAlpha.set(id, colorAlpha);
    this.emitters.set(id, emitter);

    if (this.manager) {
      this.manager.registerMaterial(`particle_${id}`, material);
    }

    // Burst: emit immediately.
    if (config.kind === 'burst') {
      this.emitBurst(id, config.count ?? 16, preset);
    }

    return {
      id,
      stop: () => {
        const e = this.emitters.get(id);
        if (e) e.active = false;
      },
      kill: () => {
        this.retire(id);
      },
    };
  }

  /** Advance all particles by `dt`. Call once per frame from the render/update channel. */
  update(dt: number): void {
    if (this.disposed) return;

    for (const [id, emitter] of this.emitters) {
      if (!emitter.active) continue;

      emitter.elapsed += dt;
      if (emitter.emitterLifetime !== undefined && emitter.elapsed > emitter.emitterLifetime) {
        emitter.active = false;
        continue;
      }

      const particles = this.particles.get(id)!;
      const transform = this.instanceTransform.get(id)!;
      const colorAlpha = this.instanceColorAlpha.get(id)!;
      const mesh = this.meshes.get(id)!;
      const preset = PRESETS[emitter.preset];

      // Continuous emit: spawn new particles.
      if (emitter.kind === 'continuous' && emitter.rate) {
        const spawnInterval = 1 / emitter.rate;
        const toSpawn = Math.floor(emitter.elapsed / spawnInterval);
        if (toSpawn > 0) {
          emitter.elapsed -= toSpawn * spawnInterval;
          this.emitBurst(id, Math.min(toSpawn, particles.length), preset);
        }
      }

      let activeCount = 0;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (!p.active) continue;

        p.age += dt;
        if (p.age >= p.lifetime) {
          p.active = false;
          continue;
        }

        // Euler integration.
        p.vx *= p.drag;
        p.vz *= p.drag;
        p.vy += p.gravity * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;

        // Normalized age [0,1].
        const t = p.age / p.lifetime;

        // Interpolate size and color.
        const size = p.startSize + (p.endSize - p.startSize) * t;
        const r = p.startR + (p.endR - p.startR) * t;
        const g = p.startG + (p.endG - p.startG) * t;
        const b = p.startB + (p.endB - p.startB) * t;
        const alpha = p.startAlpha + (p.endAlpha - p.startAlpha) * t;

        const o = i * 4;
        transform[o] = p.x;
        transform[o + 1] = p.y;
        transform[o + 2] = p.z;
        transform[o + 3] = size;

        colorAlpha[o] = r;
        colorAlpha[o + 1] = g;
        colorAlpha[o + 2] = b;
        colorAlpha[o + 3] = alpha;

        activeCount++;
      }

      // Upload instance data.
      const transformAttr = mesh.geometry.attributes.instanceTransform as THREE.InstancedBufferAttribute;
      const colorAttr = mesh.geometry.attributes.instanceColorAlpha as THREE.InstancedBufferAttribute;
      (transformAttr.array as Float32Array).set(transform.subarray(0, activeCount * 4));
      (colorAttr.array as Float32Array).set(colorAlpha.subarray(0, activeCount * 4));
      transformAttr.needsUpdate = true;
      colorAttr.needsUpdate = true;

      mesh.count = activeCount;
      mesh.visible = activeCount > 0;

      if (activeCount === 0 && !emitter.active) {
        this.retire(id);
      }
    }
  }

  /** Emit a burst of particles from the emitter's position. */
  private emitBurst(id: number, count: number, preset: (typeof PRESETS)[ParticlePreset]): void {
    const particles = this.particles.get(id);
    const emitter = this.emitters.get(id);
    if (!particles || !emitter) return;

    const pos = emitter.position;
    let emitted = 0;
    for (let i = 0; i < particles.length && emitted < count; i++) {
      const p = particles[i];
      if (p.active) continue;

      const speed = preset.speed * (0.7 + Math.random() * 0.6);
      const angle = Math.random() * Math.PI * 2;
      const elevation = -Math.PI / 4 + Math.random() * (Math.PI / 2);

      p.active = true;
      p.age = 0;
      p.lifetime = preset.lifetime * (0.8 + Math.random() * 0.4);
      p.x = pos.x;
      p.y = pos.y;
      p.z = pos.z;
      p.vx = Math.cos(angle) * Math.cos(elevation) * speed;
      p.vy = Math.sin(elevation) * speed;
      p.vz = Math.sin(angle) * Math.cos(elevation) * speed;
      p.size = preset.sizeStart;
      p.startSize = preset.sizeStart;
      p.endSize = preset.sizeEnd;
      const startColor = new THREE.Color(preset.colorStart);
      const endColor = new THREE.Color(preset.colorEnd);
      p.startR = startColor.r;
      p.startG = startColor.g;
      p.startB = startColor.b;
      p.endR = endColor.r;
      p.endG = endColor.g;
      p.endB = endColor.b;
      p.startAlpha = preset.alphaStart;
      p.endAlpha = preset.alphaEnd;
      p.gravity = preset.gravity * (emitter.gravity ?? 1);
      p.drag = preset.drag;

      emitted++;
    }
  }

  /** Create a dead particle. */
  private makeParticle(preset: (typeof PRESETS)[ParticlePreset], pos: { x: number; y: number; z: number }): Particle {
    return {
      active: false,
      x: pos.x, y: pos.y, z: pos.z,
      vx: 0, vy: 0, vz: 0,
      age: 0, lifetime: 0,
      size: 0, startSize: 0, endSize: 0,
      startR: 0, startG: 0, startB: 0,
      endR: 0, endG: 0, endB: 0,
      startAlpha: 0, endAlpha: 0,
      gravity: 0, drag: 1,
    };
  }

  /** Retire an emitter. */
  private retire(id: number): void {
    const mesh = this.meshes.get(id);
    if (!mesh) return;
    this.emitters.delete(id);
    this.particles.delete(id);
    this.instanceTransform.delete(id);
    this.instanceColorAlpha.delete(id);
    this.meshes.delete(id);
    if (mesh.parent) mesh.parent.remove(mesh);
    mesh.geometry.dispose();
    const mat = mesh.material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat.dispose();
  }

  /** How many emitters are currently active. */
  get activeEmitterCount(): number {
    let n = 0;
    for (const e of this.emitters.values()) if (e.active) n++;
    return n;
  }

  /** Dispose all emitters. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const id of this.meshes.keys()) {
      this.retire(id);
    }
  }
}

/** Vertex shader: billboard quad with per-instance color/alpha. */
const PARTICLE_VERT = /* glsl */ `
attribute vec4 instanceTransform; // x, y, z, size
attribute vec4 instanceColorAlpha; // r, g, b, alpha
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec3 right = mat3(modelViewMatrix)[0];
  vec3 up = mat3(modelViewMatrix)[1];
  vec3 pos = instanceTransform.xyz;
  float size = instanceTransform.w;
  vec3 offset = right * position.x * size + up * position.y * size;
  vec4 worldPos = modelViewMatrix * vec4(pos + offset, 1.0);
  gl_Position = projectionMatrix * worldPos;

  vAlpha = instanceColorAlpha.w;
  vColor = instanceColorAlpha.rgb;
}
`;

/** Fragment shader: soft particle with tint. */
const PARTICLE_FRAG = /* glsl */ `
varying float vAlpha;
varying vec3 vColor;
void main() {
  float dist = length(gl_PointCoord - vec2(0.5));
  if (dist > 0.5) discard;
  float soft = 1.0 - dist * 2.0;
  gl_FragColor = vec4(vColor, vAlpha * soft);
}
`;
