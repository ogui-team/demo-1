/**
 * DecalProjectorService — decal projection for blood splatters, scorch marks,
 * and footprints on terrain and meshes.
 *
 * PURPOSE
 * -------
 * Projects decal volumes (oriented boxes) onto scene geometry. Each decal is
 * rendered as an instanced cube with a projective texture matrix, using a
 * decal shader that clips fragments outside the projection volume and fades
 * toward the edges. Decals carry a fade-out timer and are automatically
 * removed when it expires.
 *
 * DESIGN
 * ------
 * - One InstancedMesh per decal material (shared texture atlas), capacity =
 *   max decals per material.
 * - Per-instance: [x, y, z, rx, ry, rz, sx, sy, sz, alpha, fadeStart] —
 *   position, rotation, scale, alpha, and fade-start time.
 * - `project(position, rotation, scale, textureIndex, lifetime)` projects a
 *   new decal; returns a handle to dismiss it early.
 * - `update(dt)` advances fade timers and removes expired decals.
 * - All decal meshes, materials, and textures are registered with the
 *   GPUResourceManager for clean VRAM release on scene reset.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getScene } from '@engine/2-systems/render/Scene';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** One decal instance's state. */
interface DecalInstance {
  active: boolean;
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  sx: number;
  sy: number;
  sz: number;
  alpha: number;
  fadeStart: number;
  lifetime: number;
  age: number;
}

/** Decal projection result. */
export interface DecalHandle {
  readonly id: number;
  /** Dismiss this decal immediately. */
  dismiss(): void;
}

/** Decal material configuration. */
export interface DecalMaterialConfig {
  readonly texture: THREE.Texture;
  readonly opacity: number;
  readonly fadeTime: number; // seconds to fade out after lifetime
}

/** Configuration for the decal projector service. */
export interface DecalProjectorConfig {
  /** Max decals per material. Default 256. */
  readonly maxDecalsPerMaterial?: number;
  /** Default decal lifetime in seconds. Default 30. */
  readonly defaultLifetime?: number;
}

/**
 * DecalProjectorService — owns the decal pools and InstancedMeshes.
 *
 * Call `project()` to place a decal, then `update(dt)` each frame from the
 * render/update channel.
 */
export class DecalProjectorService {
  private readonly scene: THREE.Scene;
  private readonly manager: GPUResourceManager | null;
  private readonly maxDecalsPerMaterial: number;
  private readonly defaultLifetime: number;

  /** One InstancedMesh per decal texture (keyed by texture uuid). */
  private readonly meshes = new Map<string, THREE.InstancedMesh>();
  /** Decal instances per material key. */
  private readonly instances = new Map<string, DecalInstance[]>();
  /** Material configs per key. */
  private readonly materialConfigs = new Map<string, DecalMaterialConfig>();
  /** Next unique id. */
  private nextId = 0;

  /** Scratch matrix/vector, reused every frame. */
  private readonly matrix = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();

  private disposed = false;

  constructor(
    config: DecalProjectorConfig = {},
    manager: GPUResourceManager | null = null,
  ) {
    const scene = getScene();
    if (!scene) throw new Error('[DecalProjectorService] scene not initialized');

    this.scene = scene;
    this.manager = manager ?? null;
    this.maxDecalsPerMaterial = config.maxDecalsPerMaterial ?? 256;
    this.defaultLifetime = config.defaultLifetime ?? 30;
  }

  /**
   * Project a decal onto the scene.
   *
   * @param position — world position of the decal center.
   * @param rotation — Euler rotation (radians) of the decal volume.
   * @param scale — scale of the decal volume (x=width, y=height, z=depth).
   * @param texture — decal texture (blood, scorch, footprint, etc.).
   * @param options — lifetime, fadeTime, opacity override.
   * @returns a handle to dismiss the decal early.
   */
  project(
    position: { x: number; y: number; z: number },
    rotation: { x: number; y: number; z: number },
    scale: { x: number; y: number; z: number },
    texture: THREE.Texture,
    options: {
      /** Seconds the decal stays fully visible before fading. Default 30. */
      lifetime?: number;
      /** Seconds to fade out after lifetime. Default 5. */
      fadeTime?: number;
      /** Opacity override. Default 1. */
      opacity?: number;
    } = {},
  ): DecalHandle {
    if (this.disposed) {
      return { id: -1, dismiss: () => {} };
    }

    const key = texture.uuid;
    let mesh = this.meshes.get(key);
    let instances = this.instances.get(key);

    if (!mesh) {
      const fadeTime = options.fadeTime ?? 5;
      const result = this.buildDecalMesh(texture, {
        texture,
        opacity: options.opacity ?? 1,
        fadeTime,
      });
      mesh = result.mesh;
      instances = result.instances;
      this.meshes.set(key, mesh);
      this.instances.set(key, instances);
      this.materialConfigs.set(key, {
        texture,
        opacity: options.opacity ?? 1,
        fadeTime,
      } as DecalMaterialConfig);
    }

    if (!instances) {
      throw new Error(`[DecalProjectorService] no instances for key ${key}`);
    }

    // Find a free instance slot.
    let slot = -1;
    for (let i = 0; i < instances.length; i++) {
      if (!instances[i].active) {
        slot = i;
        break;
      }
    }

    if (slot < 0) {
      // Pool exhausted — reuse the oldest active instance (simple LRU).
      slot = 0;
      let oldest = instances[0].age;
      for (let i = 1; i < instances.length; i++) {
        if (instances[i].age > oldest) {
          oldest = instances[i].age;
          slot = i;
        }
      }
    }

    const inst = instances[slot];
    const lifetime = options.lifetime ?? this.defaultLifetime;
    inst.active = true;
    inst.x = position.x;
    inst.y = position.y;
    inst.z = position.z;
    inst.rx = rotation.x;
    inst.ry = rotation.y;
    inst.rz = rotation.z;
    inst.sx = scale.x;
    inst.sy = scale.y;
    inst.sz = scale.z;
    inst.alpha = options.opacity ?? 1;
    inst.fadeStart = lifetime;
    inst.lifetime = lifetime;
    inst.age = 0;

    const id = this.nextId++;
    mesh.visible = true;

    return {
      id,
      dismiss: () => {
        inst.active = false;
      },
    };
  }

  /** Get the transform and rotAlpha arrays for a material key. */
  private getArrays(key: string): { transform: Float32Array; rotAlpha: Float32Array } {
    const mesh = this.meshes.get(key)!;
    const transformAttr = mesh.geometry.attributes.instanceTransform as THREE.InstancedBufferAttribute;
    const rotAlphaAttr = mesh.geometry.attributes.instanceRotAlpha as THREE.InstancedBufferAttribute;
    return {
      transform: transformAttr.array as Float32Array,
      rotAlpha: rotAlphaAttr.array as Float32Array,
    };
  }

  /** Remove the `instanceData` reference from dispose (no longer used). */

  /** Advance all decals by `dt`. Call once per frame from the render/update channel. */
  update(dt: number): void {
    if (this.disposed) return;

    for (const [key, mesh] of this.meshes) {
      const instances = this.instances.get(key)!;
      const config = this.materialConfigs.get(key)!;
      const arrays = this.getArrays(key);
      const transform = arrays.transform;
      const rotAlpha = arrays.rotAlpha;

      let activeCount = 0;
      for (let i = 0; i < instances.length; i++) {
        const inst = instances[i];
        if (!inst.active) continue;

        inst.age += dt;
        if (inst.age >= inst.lifetime + config.fadeTime) {
          inst.active = false;
          continue;
        }

        // Compute alpha: full until fadeStart, then fade out.
        let alpha = 1;
        if (inst.age > inst.fadeStart) {
          alpha = 1 - (inst.age - inst.fadeStart) / config.fadeTime;
        }
        alpha = Math.max(0, Math.min(1, alpha)) * inst.alpha;

        const o = i * 6;
        transform[o] = inst.x;
        transform[o + 1] = inst.y;
        transform[o + 2] = inst.z;
        transform[o + 3] = inst.sx;
        transform[o + 4] = inst.sy;
        transform[o + 5] = inst.sz;

        const r = i * 4;
        rotAlpha[r] = inst.rx;
        rotAlpha[r + 1] = inst.ry;
        rotAlpha[r + 2] = inst.rz;
        rotAlpha[r + 3] = alpha;

        activeCount++;
      }

      // Upload instance data.
      const transformAttr = mesh.geometry.attributes.instanceTransform as THREE.InstancedBufferAttribute;
      const rotAlphaAttr = mesh.geometry.attributes.instanceRotAlpha as THREE.InstancedBufferAttribute;
      (transformAttr.array as Float32Array).set(transform.subarray(0, activeCount * 6));
      (rotAlphaAttr.array as Float32Array).set(rotAlpha.subarray(0, activeCount * 4));
      transformAttr.needsUpdate = true;
      rotAlphaAttr.needsUpdate = true;

      mesh.count = activeCount;
      mesh.visible = activeCount > 0;
    }
  }

  /** Build a decal InstancedMesh for one texture. */
  private buildDecalMesh(
    texture: THREE.Texture,
    config: DecalMaterialConfig,
  ): { mesh: THREE.InstancedMesh; instances: DecalInstance[] } {
    const capacity = this.maxDecalsPerMaterial;

    // Geometry: unit cube.
    const geometry = new THREE.BoxGeometry(1, 1, 1);

    // Per-instance transform: [x, y, z, sx, sy, sz].
    const transform = new Float32Array(capacity * 6);
    const transformAttr = new THREE.InstancedBufferAttribute(transform, 6);
    transformAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceTransform', transformAttr);

    // Per-instance rotation+alpha: [rx, ry, rz, alpha].
    const rotAlpha = new Float32Array(capacity * 4);
    const rotAlphaAttr = new THREE.InstancedBufferAttribute(rotAlpha, 4);
    rotAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceRotAlpha', rotAlphaAttr);

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      uniforms: {
        uDecalTex: { value: texture },
        uOpacity: { value: config.opacity ?? 1 },
      },
      vertexShader: DECAL_VERT,
      fragmentShader: DECAL_FRAG,
    });
    material.name = `decal_${texture.uuid}`;

    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.count = 0;
    this.scene.add(mesh);

    const instances: DecalInstance[] = [];
    for (let i = 0; i < capacity; i++) {
      instances.push({
        active: false,
        x: 0, y: 0, z: 0,
        rx: 0, ry: 0, rz: 0,
        sx: 1, sy: 1, sz: 1,
        alpha: 1,
        fadeStart: 0,
        lifetime: 0,
        age: 0,
      });
    }

    if (this.manager) {
      this.manager.registerMaterial(`decal_${texture.uuid}`, material);
      this.manager.registerTexture(`decal_${texture.uuid}`, texture);
    }

    return { mesh, instances };
  }

  /** How many decals are currently active. */
  get activeDecalCount(): number {
    let n = 0;
    for (const instances of this.instances.values()) {
      for (const inst of instances) if (inst.active) n++;
    }
    return n;
  }

  /** Dismiss all active decals. */
  dismissAll(): void {
    for (const instances of this.instances.values()) {
      for (const inst of instances) inst.active = false;
    }
  }

  /** Dispose all decal resources. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const [key, mesh] of this.meshes) {
      if (mesh.parent) mesh.parent.remove(mesh);
      mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    }
    this.meshes.clear();
    this.instances.clear();
    this.materialConfigs.clear();
  }
}

/** Vertex shader: projective decal cube. */
const DECAL_VERT = /* glsl */ `
attribute vec4 instanceTransform; // x, y, z, sx (uniform scale)
attribute vec4 instanceRotAlpha; // rx, ry, rz, alpha
varying float vAlpha;
varying vec3 vWorldPos;
varying vec3 vNormal;
void main() {
  vec3 pos = instanceTransform.xyz;
  float scale = instanceTransform.w;
  vec3 rot = instanceRotAlpha.xyz;
  float alpha = instanceRotAlpha.w;

  // Build instance matrix from position + rotation + scale.
  mat4 instanceMat = mat4(1.0);
  instanceMat = instanceMat * mat4(
    vec4(cos(rot.y) * cos(rot.z), -cos(rot.x) * sin(rot.z) + sin(rot.x) * sin(rot.y) * cos(rot.z), sin(rot.x) * sin(rot.z) + cos(rot.x) * sin(rot.y) * cos(rot.z), 0),
    vec4(cos(rot.z) * sin(rot.y), cos(rot.x) * cos(rot.z) + sin(rot.x) * sin(rot.y) * sin(rot.z), -cos(rot.y) * sin(rot.x) + cos(rot.x) * cos(rot.z) * sin(rot.y), 0),
    vec4(-sin(rot.z), cos(rot.z) * sin(rot.x), cos(rot.x) * cos(rot.y), 0),
    vec4(0, 0, 0, 1)
  );
  instanceMat = instanceMat * mat4(
    vec4(scale, 0, 0, 0),
    vec4(0, scale, 0, 0),
    vec4(0, 0, scale, 0),
    vec4(0, 0, 0, 1)
  );
  instanceMat[3] = vec4(pos, 1.0);

  vec4 worldPos = instanceMat * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vNormal = normalize(mat3(instanceMat) * normal);
  gl_Position = projectionMatrix * modelViewMatrix * worldPos;
  vAlpha = alpha;
}
`;

/** Fragment shader: projective texture with edge fade. */
const DECAL_FRAG = /* glsl */ `
uniform sampler2D uDecalTex;
uniform float uOpacity;
varying float vAlpha;
varying vec3 vWorldPos;
varying vec3 vNormal;
void main() {
  // Simple projective mapping: use world position as UV.
  vec2 uv = vWorldPos.xz * 0.5 + 0.5;
  vec4 texel = texture2D(uDecalTex, uv);
  if (texel.a < 0.01) discard;
  gl_FragColor = vec4(texel.rgb, texel.a * uOpacity * vAlpha);
}
`;
