import * as THREE from 'three';

/** Minimal 3-component vector used by VFX emitter configs. */
export type Vec3 = { x: number; y: number; z: number };

export interface NumberRange {
  min: number;
  max: number;
}

export interface VectorRange {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}

export interface ParticleEmitterConfig {
  label: string;
  capacity: number;
  spawnRate: number;
  loop?: boolean;
  burstCount?: number;
  origin: Vec3;
  volume?: Vec3;
  lifetime: NumberRange;
  startSize: NumberRange;
  endSize: NumberRange;
  velocity: VectorRange;
  gravity?: number;
  colorStart: number;
  colorEnd: number;
  additive?: boolean;
  billboard?: boolean;
}

export interface VFXRendererConfig {
  additive?: boolean;
  billboard?: boolean;
  opacity?: number;
}

export interface VFXEmitterDefinition {
  label: string;
  capacity: number;
  origin: Vec3;
  loop?: boolean;
  modules: {
    spawn: VFXSpawnModule[];
    update: VFXUpdateModule[];
  };
  render?: VFXRendererConfig;
}

export type VFXEmitterDefinitionInput = ParticleEmitterConfig | VFXEmitterDefinition;

export type VFXSpawnModule =
  | { type: 'burst'; count: number }
  | { type: 'continuous'; rate: number }
  | { type: 'volume'; box: Vec3 }
  | { type: 'lifetime'; range: NumberRange }
  | { type: 'velocity'; range: VectorRange }
  | { type: 'size'; start: NumberRange; end: NumberRange }
  | { type: 'color'; start: number; end: number };

export type VFXUpdateModule =
  | { type: 'gravity'; strength: number }
  | { type: 'drag'; coefficient: number }
  | { type: 'sizeOverLife' }
  | { type: 'colorOverLife' };

interface ParticleState {
  active: boolean;
  age: number;
  lifetime: number;
  sizeStart: number;
  sizeEnd: number;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  colorStart: THREE.Color;
  colorEnd: THREE.Color;
}

interface EmitterRuntime {
  id: string;
  definition: VFXEmitterDefinition;
  mesh: THREE.InstancedMesh;
  particles: ParticleState[];
  accumulator: number;
  continuousRate: number;
  burstCount: number;
  volume: Vec3;
  lifetimeRange: NumberRange;
  velocityRange: VectorRange;
  sizeStartRange: NumberRange;
  sizeEndRange: NumberRange;
  colorStart: number;
  colorEnd: number;
  gravity: number;
  dragCoefficient: number;
  renderConfig: VFXRendererConfig;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function randomRange(range: NumberRange, randomFn: () => number): number {
  return range.min + randomFn() * (range.max - range.min);
}

function randomVectorInto(range: VectorRange, target: THREE.Vector3, randomFn: () => number): THREE.Vector3 {
  target.set(
    randomRange({ min: range.min.x, max: range.max.x }, randomFn),
    randomRange({ min: range.min.y, max: range.max.y }, randomFn),
    randomRange({ min: range.min.z, max: range.max.z }, randomFn),
  );
  return target;
}

function isLegacyConfig(config: VFXEmitterDefinitionInput): config is ParticleEmitterConfig {
  return !('modules' in config);
}

function findSpawnModule<T extends VFXSpawnModule['type']>(
  modules: VFXSpawnModule[],
  type: T,
): Extract<VFXSpawnModule, { type: T }> | undefined {
  return modules.find((module): module is Extract<VFXSpawnModule, { type: T }> => module.type === type);
}

function findUpdateModule<T extends VFXUpdateModule['type']>(
  modules: VFXUpdateModule[],
  type: T,
): Extract<VFXUpdateModule, { type: T }> | undefined {
  return modules.find((module): module is Extract<VFXUpdateModule, { type: T }> => module.type === type);
}

function stableLegacyConfigKey(config: ParticleEmitterConfig): string {
  return [
    config.label,
    config.capacity,
    config.spawnRate,
    config.loop ?? false,
    config.burstCount ?? 0,
    config.origin.x,
    config.origin.y,
    config.origin.z,
    config.volume?.x ?? 0,
    config.volume?.y ?? 0,
    config.volume?.z ?? 0,
    config.lifetime.min,
    config.lifetime.max,
    config.startSize.min,
    config.startSize.max,
    config.endSize.min,
    config.endSize.max,
    config.velocity.min.x,
    config.velocity.min.y,
    config.velocity.min.z,
    config.velocity.max.x,
    config.velocity.max.y,
    config.velocity.max.z,
    config.gravity ?? 0,
    config.colorStart,
    config.colorEnd,
    config.additive ?? false,
    config.billboard ?? false,
  ].join('|');
}

function lerpColorInto(
  source: THREE.Color,
  target: THREE.Color,
  t: number,
  output: THREE.Color,
): THREE.Color {
  return output.copy(source).lerp(target, clamp01(t));
}

export const VFX_PRESETS: Record<string, Omit<ParticleEmitterConfig, 'origin'>> = {
  pistolMuzzleFlash: {
    label: 'Pistol Muzzle Flash',
    capacity: 18,
    spawnRate: 0,
    loop: false,
    burstCount: 12,
    lifetime: { min: 0.04, max: 0.09 },
    startSize: { min: 0.1, max: 0.22 },
    endSize: { min: 0.01, max: 0.05 },
    velocity: {
      min: { x: -0.3, y: -0.12, z: -1.2 },
      max: { x: 0.3, y: 0.12, z: -0.35 },
    },
    gravity: -0.1,
    colorStart: 0xfff2a6,
    colorEnd: 0xff7a2b,
    additive: true,
    billboard: true,
    volume: { x: 0.06, y: 0.06, z: 0.06 },
  },
  spiritCastPulse: {
    label: 'Spirit Cast Pulse',
    capacity: 24,
    spawnRate: 0,
    loop: false,
    burstCount: 16,
    lifetime: { min: 0.08, max: 0.18 },
    startSize: { min: 0.08, max: 0.16 },
    endSize: { min: 0.02, max: 0.05 },
    velocity: {
      min: { x: -0.45, y: -0.1, z: -0.45 },
      max: { x: 0.45, y: 0.35, z: 0.45 },
    },
    gravity: -0.08,
    colorStart: 0xdff7d9,
    colorEnd: 0x78c7a6,
    additive: true,
    billboard: true,
    volume: { x: 0.12, y: 0.12, z: 0.12 },
  },
  bulletImpactSpark: {
    label: 'Bullet Impact Spark',
    capacity: 20,
    spawnRate: 0,
    loop: false,
    burstCount: 14,
    lifetime: { min: 0.08, max: 0.18 },
    startSize: { min: 0.03, max: 0.08 },
    endSize: { min: 0.01, max: 0.03 },
    velocity: {
      min: { x: -0.8, y: 0.05, z: -0.8 },
      max: { x: 0.8, y: 1.2, z: 0.8 },
    },
    gravity: -2.8,
    colorStart: 0xffd37a,
    colorEnd: 0x8a4c18,
    additive: true,
    billboard: true,
    volume: { x: 0.08, y: 0.08, z: 0.08 },
  },
  spiritImpactBloom: {
    label: 'Spirit Impact Bloom',
    capacity: 28,
    spawnRate: 0,
    loop: false,
    burstCount: 20,
    lifetime: { min: 0.12, max: 0.24 },
    startSize: { min: 0.04, max: 0.1 },
    endSize: { min: 0.01, max: 0.04 },
    velocity: {
      min: { x: -0.9, y: 0.05, z: -0.9 },
      max: { x: 0.9, y: 1.0, z: 0.9 },
    },
    gravity: -1.2,
    colorStart: 0xbef0cb,
    colorEnd: 0x2f5b47,
    additive: true,
    billboard: true,
    volume: { x: 0.1, y: 0.1, z: 0.1 },
  },
  fireballImpactBurst: {
    label: 'Fireball Impact Burst',
    capacity: 36,
    spawnRate: 0,
    loop: false,
    burstCount: 24,
    lifetime: { min: 0.14, max: 0.3 },
    startSize: { min: 0.05, max: 0.14 },
    endSize: { min: 0.01, max: 0.05 },
    velocity: {
      min: { x: -1.1, y: 0.08, z: -1.1 },
      max: { x: 1.1, y: 1.35, z: 1.1 },
    },
    gravity: -1.6,
    colorStart: 0xffd27a,
    colorEnd: 0x8f1c08,
    additive: true,
    billboard: true,
    volume: { x: 0.12, y: 0.12, z: 0.12 },
  },
  ambientDust: {
    label: 'Ambient Dust',
    capacity: 96,
    spawnRate: 22,
    loop: true,
    burstCount: 6,
    lifetime: { min: 1.6, max: 2.8 },
    startSize: { min: 0.15, max: 0.45 },
    endSize: { min: 0.05, max: 0.2 },
    velocity: {
      min: { x: -0.1, y: 0.15, z: -0.1 },
      max: { x: 0.1, y: 0.4, z: 0.1 },
    },
    gravity: -0.02,
    colorStart: 0xf3d8a0,
    colorEnd: 0x6b5d49,
    additive: false,
    billboard: true,
    volume: { x: 1.8, y: 0.8, z: 1.8 },
  },
  emberTorch: {
    label: 'Ember Torch',
    capacity: 72,
    spawnRate: 30,
    loop: true,
    burstCount: 4,
    lifetime: { min: 0.8, max: 1.6 },
    startSize: { min: 0.08, max: 0.22 },
    endSize: { min: 0.01, max: 0.1 },
    velocity: {
      min: { x: -0.18, y: 0.35, z: -0.18 },
      max: { x: 0.18, y: 0.85, z: 0.18 },
    },
    gravity: -0.06,
    colorStart: 0xffc36b,
    colorEnd: 0x8a1f0a,
    additive: true,
    billboard: true,
    volume: { x: 0.25, y: 0.1, z: 0.25 },
  },
  spawnBurst: {
    label: 'Spawn Burst',
    capacity: 48,
    spawnRate: 0,
    loop: false,
    burstCount: 36,
    lifetime: { min: 0.4, max: 0.8 },
    startSize: { min: 0.14, max: 0.3 },
    endSize: { min: 0.01, max: 0.08 },
    velocity: {
      min: { x: -1.6, y: 0.4, z: -1.6 },
      max: { x: 1.6, y: 1.6, z: 1.6 },
    },
    gravity: -1.2,
    colorStart: 0xb3ff8a,
    colorEnd: 0x2d4210,
    additive: true,
    billboard: true,
    volume: { x: 0.2, y: 0.2, z: 0.2 },
  },
};

export const legacyDefinitionCache = new Map<string, VFXEmitterDefinition>();
const legacyDefinitionConfigCache = new WeakMap<ParticleEmitterConfig, VFXEmitterDefinition>();
const LEGACY_DEFINITION_CACHE_LIMIT = 128;
const LEGACY_DEFINITION_KEY_SYMBOL = Symbol('legacyDefinitionKey');

export class VFXMaker {
  private static sharedQuadGeometry: THREE.PlaneGeometry | null = null;

  private readonly scene: THREE.Scene;
  private camera: THREE.Camera | null;
  private readonly emittersMap = new Map<string, EmitterRuntime>();
  private readonly activeEmitters: EmitterRuntime[] = [];
  private readonly materialCache = new Map<string, THREE.Material>();
  private scratchMatrix = new THREE.Matrix4();
  private scratchQuaternion = new THREE.Quaternion();
  private scratchScale = new THREE.Vector3();
  private scratchColor = new THREE.Color();

  constructor(scene: THREE.Scene, camera: THREE.Camera | null = null) {
    this.scene = scene;
    this.camera = camera;
    if (!VFXMaker.sharedQuadGeometry) {
      VFXMaker.sharedQuadGeometry = new THREE.PlaneGeometry(1, 1);
    }
  }

  setCamera(camera: THREE.Camera | null): void {
    this.camera = camera;
  }

  private getSharedGeometry(): THREE.PlaneGeometry {
    if (!VFXMaker.sharedQuadGeometry) {
      VFXMaker.sharedQuadGeometry = new THREE.PlaneGeometry(1, 1);
    }
    return VFXMaker.sharedQuadGeometry;
  }

  private getMaterial(renderConfig: VFXRendererConfig): THREE.Material {
    const key = `${renderConfig.additive ?? false}_${renderConfig.opacity ?? 0.85}_${renderConfig.billboard ?? true}`;
    let material = this.materialCache.get(key);
    if (material) {
      return material;
    }

    material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: renderConfig.opacity,
      depthWrite: false,
      vertexColors: true,
      blending: renderConfig.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      side: THREE.DoubleSide,
    });

    this.materialCache.set(key, material);
    return material;
  }

  createEmitter(id: string, configInput: VFXEmitterDefinitionInput, randomFn: () => number = () => Engine.random.next()): string {
    this.removeEmitter(id);
    const definition = isLegacyConfig(configInput) ? this.convertLegacyConfig(configInput) : configInput;
    const renderConfig: VFXRendererConfig = {
      additive: false,
      billboard: true,
      opacity: 0.85,
      ...definition.render,
    };

    const material = this.getMaterial(renderConfig);
    const geometry = this.getSharedGeometry();
    const mesh = new THREE.InstancedMesh(geometry, material, definition.capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.userData.isVfxEmitter = true;
    mesh.name = `vfx_${id}`;

    const particles: ParticleState[] = Array.from({ length: definition.capacity }, () => ({
      active: false,
      age: 0,
      lifetime: 0,
      sizeStart: 0,
      sizeEnd: 0,
      position: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      colorStart: new THREE.Color(0xffffff),
      colorEnd: new THREE.Color(0xffffff),
    }));

    const volumeModule = findSpawnModule(definition.modules.spawn, 'volume');
    const lifetimeModule = findSpawnModule(definition.modules.spawn, 'lifetime');
    const velocityModule = findSpawnModule(definition.modules.spawn, 'velocity');
    const sizeModule = findSpawnModule(definition.modules.spawn, 'size');
    const colorModule = findSpawnModule(definition.modules.spawn, 'color');
    const continuousModule = findSpawnModule(definition.modules.spawn, 'continuous');
    const burstModule = findSpawnModule(definition.modules.spawn, 'burst');
    const gravityModule = findUpdateModule(definition.modules.update, 'gravity');
    const dragModule = findUpdateModule(definition.modules.update, 'drag');

    const emitter: EmitterRuntime = {
      id,
      definition,
      mesh,
      particles,
      accumulator: 0,
      continuousRate: continuousModule?.rate ?? 0,
      burstCount: burstModule?.count ?? 0,
      volume: volumeModule?.box ?? { x: 0, y: 0, z: 0 },
      lifetimeRange: lifetimeModule?.range ?? { min: 1, max: 1 },
      velocityRange: velocityModule?.range ?? { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
      sizeStartRange: sizeModule?.start ?? { min: 1, max: 1 },
      sizeEndRange: sizeModule?.end ?? { min: 1, max: 1 },
      colorStart: colorModule?.start ?? 0xffffff,
      colorEnd: colorModule?.end ?? 0xffffff,
      gravity: gravityModule?.strength ?? 0,
      dragCoefficient: dragModule?.coefficient ?? 0,
      renderConfig,
    };

    this.scene.add(mesh);
    this.emittersMap.set(id, emitter);
    this.activeEmitters.push(emitter);

    if (!definition.loop && emitter.burstCount > 0) {
      this._emitBurst(emitter, emitter.burstCount, randomFn);
    }

    return id;
  }

  triggerPreset(id: string, preset: keyof typeof VFX_PRESETS, origin: { x: number; y: number; z: number }, randomFn?: () => number): string {
    return this.createEmitter(id, { ...VFX_PRESETS[preset], origin }, randomFn);
  }

  removeEmitter(id: string): void {
    const emitter = this.emittersMap.get(id);
    if (!emitter) return;

    this.scene.remove(emitter.mesh);
    this.emittersMap.delete(id);

    const index = this.activeEmitters.findIndex((item) => item.id === id);
    if (index !== -1) {
      this.activeEmitters.splice(index, 1);
    }
  }

  clear(): void {
    for (const emitter of this.activeEmitters) {
      this.scene.remove(emitter.mesh);
    }
    this.emittersMap.clear();
    this.activeEmitters.length = 0;
  }

  dispose(): void {
    this.clear();
    for (const material of this.materialCache.values()) {
      material.dispose();
    }
    this.materialCache.clear();
  }

  hasEmitter(id: string): boolean {
    return this.emittersMap.has(id);
  }

  getEmitterCount(): number {
    return this.emittersMap.size;
  }

  getEmitterMesh(id: string): THREE.InstancedMesh | null {
    return this.emittersMap.get(id)?.mesh ?? null;
  }

  getEmitterDebugState(id: string): { count: number; particles: ParticleState[]; mesh: THREE.InstancedMesh } | null {
    const emitter = this.emittersMap.get(id);
    if (!emitter) {
      return null;
    }

    return {
      count: emitter.mesh.count,
      particles: emitter.particles,
      mesh: emitter.mesh,
    };
  }

  update(dt: number, randomFn: () => number = () => Engine.random.next()): void {
    const emittersToRemove: string[] = [];

    for (let index = 0; index < this.activeEmitters.length; index += 1) {
      const emitter = this.activeEmitters[index];

      if (emitter.definition.loop && emitter.continuousRate > 0) {
        emitter.accumulator += dt * emitter.continuousRate;
        while (emitter.accumulator >= 1) {
          emitter.accumulator -= 1;
          this._spawnParticle(emitter, randomFn);
        }
      }

      const gravity = emitter.gravity;
      const dragCoefficient = emitter.dragCoefficient;
      const renderBillboard = emitter.renderConfig.billboard ?? true;
      let activeCount = 0;

      for (const particle of emitter.particles) {
        if (!particle.active) continue;

        particle.age += dt;
        if (particle.age >= particle.lifetime) {
          particle.active = false;
          continue;
        }

        if (gravity !== 0) {
          particle.velocity.y += gravity * dt;
        }

        if (dragCoefficient !== 0) {
          particle.velocity.multiplyScalar(Math.max(0, 1 - dragCoefficient * dt));
        }

        particle.position.addScaledVector(particle.velocity, dt);

        const t = clamp01(particle.age / particle.lifetime);
        const scale = THREE.MathUtils.lerp(particle.sizeStart, particle.sizeEnd, t);
        const color = lerpColorInto(particle.colorStart, particle.colorEnd, t, this.scratchColor);

        this._writeParticle(emitter, activeCount, particle.position, scale, color, renderBillboard);
        activeCount += 1;
      }

      emitter.mesh.count = activeCount;
      emitter.mesh.instanceMatrix.needsUpdate = true;
      if (emitter.mesh.instanceColor) {
        emitter.mesh.instanceColor.needsUpdate = true;
      }

      if (!emitter.definition.loop && activeCount === 0) {
        emittersToRemove.push(emitter.id);
      }
    }

    for (const id of emittersToRemove) {
      this.removeEmitter(id);
    }
  }

  private _emitBurst(emitter: EmitterRuntime, count: number, randomFn: () => number): void {
    for (let index = 0; index < count; index += 1) {
      this._spawnParticle(emitter, randomFn);
    }
  }

  private _spawnParticle(emitter: EmitterRuntime, randomFn: () => number): void {
    const slot = emitter.particles.find((particle) => !particle.active);
    if (!slot) return;

    slot.active = true;
    slot.age = 0;
    slot.lifetime = randomRange(emitter.lifetimeRange, randomFn);
    slot.sizeStart = randomRange(emitter.sizeStartRange, randomFn);
    slot.sizeEnd = randomRange(emitter.sizeEndRange, randomFn);
    slot.position.set(
      emitter.definition.origin.x + (randomFn() - 0.5) * emitter.volume.x,
      emitter.definition.origin.y + (randomFn() - 0.5) * emitter.volume.y,
      emitter.definition.origin.z + (randomFn() - 0.5) * emitter.volume.z,
    );
    randomVectorInto(emitter.velocityRange, slot.velocity, randomFn);
    slot.colorStart.setHex(emitter.colorStart);
    slot.colorEnd.setHex(emitter.colorEnd);
  }

  private _writeParticle(
    emitter: EmitterRuntime,
    index: number,
    position: THREE.Vector3,
    scale: number,
    color: THREE.Color,
    billboard: boolean,
  ): void {
    if (billboard && this.camera) {
      this.camera.getWorldQuaternion(this.scratchQuaternion);
    } else {
      this.scratchQuaternion.identity();
    }

    this.scratchScale.set(scale, scale, scale);
    this.scratchMatrix.compose(position, this.scratchQuaternion, this.scratchScale);
    emitter.mesh.setMatrixAt(index, this.scratchMatrix);
    emitter.mesh.setColorAt(index, color);
  }

  private convertLegacyConfig(config: ParticleEmitterConfig): VFXEmitterDefinition {
    const cachedBySource = legacyDefinitionConfigCache.get(config);
    if (cachedBySource) {
      return cachedBySource;
    }

    const key = stableLegacyConfigKey(config);
    const cachedByKey = legacyDefinitionCache.get(key);
    if (cachedByKey) {
      legacyDefinitionConfigCache.set(config, cachedByKey);
      return cachedByKey;
    }

    const converted: VFXEmitterDefinition = {
      label: config.label,
      capacity: config.capacity,
      origin: config.origin,
      loop: config.loop,
      modules: {
        spawn: [
          { type: 'volume' as const, box: config.volume ?? { x: 0, y: 0, z: 0 } },
          { type: 'lifetime' as const, range: config.lifetime },
          { type: 'velocity' as const, range: config.velocity },
          { type: 'size' as const, start: config.startSize, end: config.endSize },
          { type: 'color' as const, start: config.colorStart, end: config.colorEnd },
          ...(config.loop && config.spawnRate > 0 ? [{ type: 'continuous' as const, rate: config.spawnRate }] : []),
          ...(!config.loop ? [{ type: 'burst' as const, count: config.burstCount ?? config.capacity }] : []),
        ],
        update: [
          ...(config.gravity !== undefined ? [{ type: 'gravity' as const, strength: config.gravity }] : []),
          { type: 'drag' as const, coefficient: 0 },
          { type: 'sizeOverLife' as const },
          { type: 'colorOverLife' as const },
        ],
      },
      render: {
        additive: config.additive,
        billboard: config.billboard,
        opacity: 0.85,
      },
    };

    Object.defineProperty(converted, LEGACY_DEFINITION_KEY_SYMBOL, {
      value: key,
      writable: false,
      enumerable: false,
    });

    legacyDefinitionCache.set(key, converted);
    legacyDefinitionConfigCache.set(config, converted);

    if (legacyDefinitionCache.size > LEGACY_DEFINITION_CACHE_LIMIT) {
      const oldestKey = legacyDefinitionCache.keys().next().value;
      if (oldestKey !== undefined) {
        legacyDefinitionCache.delete(oldestKey);
      }
    }

    return converted;
  }
}