import * as THREE from 'three';
import * as Engine from '@engine/0-foundation/foundation/Engine';
import type { Entity } from '../../../1-kernel/core/Entity';
import { EntityManager } from '../../../1-kernel/core/EntityManager';
import type { LightComponentData } from './components/LightComponent';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';

export interface LightingSystemConfig {
  shadowCastDistance?: number;
  visibilityDistance?: number;
}

interface VolumetricEntry {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  material: THREE.ShaderMaterial;
  geometry: THREE.BufferGeometry;
  initialPhase: number;
}

interface LightMapEntry {
  light: THREE.Light;
  target?: THREE.Object3D;
  type: LightComponentData['type'];
  originalCastShadow: boolean;
  volumetric?: VolumetricEntry;
}

const DEFAULT_VOLUMETRIC_SAMPLES = 12;
const VOLUMETRIC_VERTEX_SHADER = `
  varying vec3 vPosition;
  void main() {
    vPosition = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const VOLUMETRIC_FRAGMENT_SHADER = `
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uDensity;
  uniform float uAttenuation;
  uniform float uTime;
  uniform float uPhase;
  varying vec3 vPosition;

  void main() {
    float distanceRatio = clamp(length(vPosition) / max(0.001, gl_FragCoord.w), 0.0, 1.0);
    float falloff = 1.0 / (1.0 + uAttenuation * distanceRatio * distanceRatio * 4.0);
    float pulse = 1.0 + sin(uTime * 1.4 + uPhase) * 0.08;
    float alpha = uIntensity * uDensity * falloff * pulse;
    alpha *= smoothstep(1.0, 0.3, distanceRatio);
    gl_FragColor = vec4(uColor * alpha, alpha);
  }
`;

export class LightingSystem {
  private readonly entityManager: EntityManager;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly config: Required<LightingSystemConfig>;
  private readonly lightsByEntityId = new Map<string, LightMapEntry>();
  private readonly disposers: Array<() => void> = [];
  private time: number = 0;
  private systemContext: SystemContext | null = null;

  constructor(
    entityManager: EntityManager,
    scene: THREE.Scene,
    camera: THREE.Camera,
    config: LightingSystemConfig = {},
  ) {
    this.entityManager = entityManager;
    this.scene = scene;
    this.camera = camera;
    this.config = {
      shadowCastDistance: config.shadowCastDistance ?? 50,
      visibilityDistance: config.visibilityDistance ?? 100,
    };
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: true,
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  start(): void {
    this.entityManager.getEntitiesWithComponent('light').forEach((entity) => {
      this.ensureLight(entity);
    });

    this.disposers.push(
      this.entityManager.onEntityUpdated((entity) => this.onEntityUpdated(entity)),
      this.entityManager.onEntityDestroyed((entity) => this.disposeLight(entity.id)),
    );
  }

  update(_dt: number): void {
    this.time += _dt;

    for (const [entityId, entry] of this.lightsByEntityId.entries()) {
      const entity = this.entityManager.activeEntities.get(entityId);
      if (!entity || !entity.hasComponent('light')) {
        this.disposeLight(entityId);
        continue;
      }

      this.syncLightWithEntity(entity, entry);
    }
  }

  destroy(): void {
    this.disposers.forEach((dispose) => dispose());
    this.disposers.length = 0;
    for (const key of Array.from(this.lightsByEntityId.keys())) {
      this.disposeLight(key);
    }
  }

  private onEntityUpdated(entity: Entity): void {
    if (entity.hasComponent('light')) {
      this.ensureLight(entity);
      return;
    }

    this.disposeLight(entity.id);
  }

  private ensureLight(entity: Entity): void {
    const component = entity.getComponent('light');
    if (!component) {
      return;
    }

    const data = component.data as LightComponentData;
    const existing = this.lightsByEntityId.get(entity.id);
    if (existing) {
      this.applyLightSettings(existing.light, data);
      existing.originalCastShadow = data.castShadow ?? existing.originalCastShadow;
      this.ensureVolumetricEntry(existing, data);
      this.syncLightWithEntity(entity, existing);
      return;
    }

    const entry = this.createLightEntry(data);
    this.lightsByEntityId.set(entity.id, entry);
    this.scene.add(entry.light);
    if (entry.target) {
      this.scene.add(entry.target);
      (entry.light as THREE.SpotLight).target = entry.target;
    }

    if (entry.volumetric) {
      this.scene.add(entry.volumetric.mesh);
    }

    this.syncLightWithEntity(entity, entry);
  }

  private createLightEntry(data: LightComponentData): LightMapEntry {
    let light: THREE.Light;
    let target: THREE.Object3D | undefined;

    if (data.type === 'spot') {
      const spot = new THREE.SpotLight(
        data.color,
        data.intensity,
        data.distance,
        data.angle ?? Math.PI * 0.34,
        data.penumbra ?? 0.2,
        data.decay ?? 2,
      );
      spot.castShadow = data.castShadow ?? true;
      spot.shadow.mapSize.set(1024, 1024);
      spot.shadow.radius = data.shadowRadius ?? 3;
      spot.shadow.bias = data.shadowBias ?? -0.001;
      target = new THREE.Object3D();
      light = spot;
    } else {
      const point = new THREE.PointLight(
        data.color,
        data.intensity,
        data.distance,
        data.decay ?? 2,
      );
      point.castShadow = data.castShadow ?? true;
      point.shadow.mapSize.set(1024, 1024);
      point.shadow.radius = data.shadowRadius ?? 2;
      point.shadow.bias = data.shadowBias ?? -0.001;
      light = point;
    }

    light.userData.isEntityLight = true;
    light.userData.lightType = data.type;

    const entry: LightMapEntry = {
      light,
      target,
      type: data.type,
      originalCastShadow: data.castShadow ?? true,
    };

    if (data.volumetric?.enabled) {
      entry.volumetric = this.createVolumetricEntry(data);
    }

    return entry;
  }

  private applyLightSettings(light: THREE.Light, data: LightComponentData): void {
    light.color.setHex(data.color);
    light.intensity = data.intensity;

    if (light instanceof THREE.PointLight) {
      light.distance = data.distance ?? light.distance;
      light.decay = data.decay ?? light.decay;
      light.castShadow = data.castShadow ?? light.castShadow;
      light.shadow.radius = data.shadowRadius ?? light.shadow.radius;
      light.shadow.bias = data.shadowBias ?? light.shadow.bias;
    }

    if (light instanceof THREE.SpotLight) {
      light.distance = data.distance ?? light.distance;
      light.decay = data.decay ?? light.decay;
      light.angle = data.angle ?? light.angle;
      light.penumbra = data.penumbra ?? light.penumbra;
      light.castShadow = data.castShadow ?? light.castShadow;
      light.shadow.radius = data.shadowRadius ?? light.shadow.radius;
      light.shadow.bias = data.shadowBias ?? light.shadow.bias;
    }
  }

  private ensureVolumetricEntry(entry: LightMapEntry, data: LightComponentData): void {
    const enabled = Boolean(data.volumetric?.enabled);
    if (enabled && !entry.volumetric) {
      entry.volumetric = this.createVolumetricEntry(data);
      this.scene.add(entry.volumetric.mesh);
      return;
    }

    if (!enabled && entry.volumetric) {
      this.disposeVolumetricEntry(entry.volumetric);
      entry.volumetric = undefined;
    }

    if (enabled && entry.volumetric) {
      this.updateVolumetricUniforms(entry.volumetric, data);
    }
  }

  private createVolumetricEntry(data: LightComponentData): VolumetricEntry {
    const beamRadius = data.volumetric?.beamRadius ?? (data.distance ? data.distance * 0.45 : 1.0);
    const density = data.volumetric?.density ?? 0.08;
    const attenuation = data.volumetric?.attenuation ?? 1.4;
    const samples = data.volumetric?.samples ?? DEFAULT_VOLUMETRIC_SAMPLES;

    const geometry = data.type === 'spot'
      ? new THREE.ConeGeometry(beamRadius, data.distance ?? 12, 12, 1, true)
      : new THREE.SphereGeometry(beamRadius, 12, 8);

    const material = new THREE.ShaderMaterial({
      vertexShader: VOLUMETRIC_VERTEX_SHADER,
      fragmentShader: VOLUMETRIC_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color(data.color) },
        uIntensity: { value: data.intensity },
        uDensity: { value: density },
        uAttenuation: { value: attenuation },
        uTime: { value: this.time },
        uPhase: { value: Engine.random.next() * Math.PI * 2.0 },
        uSamples: { value: samples },
      },
      depthFunc: THREE.LessEqualDepth,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.isVolumetricLight = true;
    mesh.renderOrder = 1000;
    mesh.frustumCulled = false;

    if (data.type === 'spot') {
      mesh.position.set(0, 0, 0);
      mesh.rotateX(Math.PI);
      mesh.translateY(-((data.distance ?? 12) * 0.5));
    }

    return { mesh, material, geometry, initialPhase: material.uniforms.uPhase.value };
  }

  private updateVolumetricUniforms(entry: VolumetricEntry, data: LightComponentData): void {
    entry.material.uniforms.uColor.value.setHex(data.color);
    entry.material.uniforms.uIntensity.value = data.intensity;
    entry.material.uniforms.uDensity.value = data.volumetric?.density ?? entry.material.uniforms.uDensity.value;
    entry.material.uniforms.uAttenuation.value = data.volumetric?.attenuation ?? entry.material.uniforms.uAttenuation.value;
    entry.material.uniforms.uSamples.value = data.volumetric?.samples ?? entry.material.uniforms.uSamples.value;
  }

  private syncVolumetricEntry(entry: LightMapEntry, data: LightComponentData, position: THREE.Vector3): void {
    if (!entry.volumetric) {
      return;
    }

    const volumetric = entry.volumetric;
    volumetric.material.uniforms.uTime.value = this.time;

    if (data.type === 'spot' && entry.target) {
      const direction = new THREE.Vector3().subVectors(entry.target.position, position).normalize();
      volumetric.mesh.position.copy(position);
      volumetric.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
      volumetric.mesh.scale.setScalar((data.distance ?? 12) / (data.distance ?? 12));
      volumetric.mesh.position.add(direction.clone().multiplyScalar((data.distance ?? 12) * 0.5));
    } else {
      volumetric.mesh.position.copy(position);
    }
  }

  private disposeVolumetricEntry(entry: VolumetricEntry): void {
    if (entry.mesh.parent) {
      entry.mesh.parent.remove(entry.mesh);
    }
    entry.geometry.dispose();
    entry.material.dispose();
  }

  private syncLightWithEntity(entity: Entity, entry: LightMapEntry): void {
    const position = entity.getPosition();
    entry.light.position.set(position.x, position.y, position.z);

    if (entry.target && entry.light instanceof THREE.SpotLight) {
      const offset = (entity.getComponent('light')!.data as LightComponentData).targetOffset ?? { x: 0, y: -1, z: 0 };
      entry.target.position.set(position.x + offset.x, position.y + offset.y, position.z + offset.z);
      entry.target.updateMatrixWorld();
    }

    this.syncVolumetricEntry(
      entry,
      entity.getComponent('light')!.data as LightComponentData,
      new THREE.Vector3(position.x, position.y, position.z),
    );
    this.applyDistanceCulling(entry);
  }

  private applyDistanceCulling(entry: LightMapEntry): void {
    const lightPosition = entry.light.position;
    const distanceSq = this.camera.position.distanceToSquared(lightPosition);
    const castShadowDistanceSq = this.config.shadowCastDistance * this.config.shadowCastDistance;
    const visibleDistanceSq = this.config.visibilityDistance * this.config.visibilityDistance;

    const withinVisibility = distanceSq <= visibleDistanceSq;
    const withinShadowRange = distanceSq <= castShadowDistanceSq;

    entry.light.visible = withinVisibility;
    entry.light.castShadow = withinVisibility && withinShadowRange && entry.originalCastShadow;
  }

  private disposeLight(entityId: string): void {
    const entry = this.lightsByEntityId.get(entityId);
    if (!entry) {
      return;
    }

    if (entry.light.parent) {
      entry.light.parent.remove(entry.light);
    }

    if (entry.target && entry.target.parent) {
      entry.target.parent.remove(entry.target);
    }

    if (entry.volumetric) {
      this.disposeVolumetricEntry(entry.volumetric);
    }

    if (typeof (entry.light as any).dispose === 'function') {
      (entry.light as any).dispose();
    }

    this.lightsByEntityId.delete(entityId);
  }
}
