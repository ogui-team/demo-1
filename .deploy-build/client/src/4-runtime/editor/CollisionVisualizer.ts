import * as THREE from 'three';
import type { Entity } from '@engine/1-kernel/core/Entity';
import { gameBus } from '@engine/1-kernel/core/public-api';

const ROOT_NAME = 'editor_collision_visualizer_root';
const SOLID_COLOR = 0x00ff00;
const TRIGGER_COLOR = 0x00e5ff;
const KILL_ZONE_COLOR = 0xff0055;

interface ColliderData {
  shape?: 'box' | 'sphere' | 'capsule' | string;
  size?: {
    width?: number;
    height?: number;
    depth?: number;
    radius?: number;
    capsuleRadius?: number;
    capsuleHeight?: number;
  };
  offset?: { x?: number; y?: number; z?: number };
  isTrigger?: boolean;
}

interface TriggerData {
  triggerType?: 'Checkpoint' | 'KillZone' | 'JumpPad' | 'CustomEvent' | string;
  enabled?: boolean;
}

interface EntityManagerAdapter {
  getEntities(): Entity[];
  onEntityCreated(listener: (entity: Entity) => void): () => void;
  onEntityUpdated(listener: (entity: Entity) => void): () => void;
  onEntityDestroyed(listener: (entity: Entity) => void): () => void;
}

interface WorldEnvironmentServiceOptions {
  scene: THREE.Scene;
  entityManager: EntityManagerAdapter;
}

/** Editor-only, allocation-conscious collider wireframe overlay. */
export class CollisionVisualizer {
  private readonly scene: THREE.Scene;
  private readonly entityManager: EntityManagerAdapter;
  private readonly root = new THREE.Group();
  private readonly meshes = new Map<string, THREE.Mesh>();
  private readonly materials = new Map<number, THREE.MeshBasicMaterial>();
  private readonly disposers: Array<() => void> = [];
  private enabled = false;

  constructor(options: WorldEnvironmentServiceOptions) {
    this.scene = options.scene;
    this.entityManager = options.entityManager;
    this.root.name = ROOT_NAME;
    this.root.renderOrder = 1000;
    this.root.visible = false;
    this.scene.add(this.root);
    this.disposers.push(
      this.entityManager.onEntityCreated((entity) => this.rebuildEntity(entity)),
      this.entityManager.onEntityUpdated((entity) => this.rebuildEntity(entity)),
      this.entityManager.onEntityDestroyed((entity) => this.removeEntity(entity.id)),
      gameBus.on('persistenceLifecycle', ({ action }) => {
        if (action === 'deserialize' || action === 'serialize') this.rebuildAll();
      }),
    );
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.root.visible = enabled;
    if (enabled) this.rebuildAll();
    else this.clearMeshes();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  toggle(): boolean {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }

  setVisible(visible: boolean): void {
    this.root.visible = this.enabled && visible;
  }

  destroy(): void {
    this.enabled = false;
    this.root.visible = false;
    for (const disposer of this.disposers.splice(0)) disposer();
    this.clearMeshes();
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
    this.scene.remove(this.root);
  }

  private rebuildAll(): void {
    if (!this.enabled) return;
    this.clearMeshes();
    for (const entity of this.entityManager.getEntities()) this.rebuildEntity(entity);
  }

  private rebuildEntity(entity: Entity): void {
    if (!this.enabled) return;
    this.removeEntity(entity.id);
    const collider = entity.getComponent('collider')?.data as ColliderData | undefined;
    if (!collider) return;
    const trigger = entity.getComponent('triggerVolume')?.data as TriggerData | undefined;
    if (trigger?.enabled === false) return;
    const mesh = this.createMesh(collider, trigger?.triggerType);
    if (!mesh) return;
    const transform = entity.getTransform();
    mesh.position.set(
      transform.position.x + (collider.offset?.x ?? 0),
      transform.position.y + (collider.offset?.y ?? 0),
      transform.position.z + (collider.offset?.z ?? 0),
    );
    mesh.rotation.set(transform.rotation.x, transform.rotation.y, transform.rotation.z);
    mesh.scale.set(transform.scale?.x ?? 1, transform.scale?.y ?? 1, transform.scale?.z ?? 1);
    mesh.userData.colliderEntityId = entity.id;
    mesh.userData.collisionDebug = true;
    mesh.frustumCulled = false;
    this.root.add(mesh);
    this.meshes.set(entity.id, mesh);
  }

  private createMesh(collider: ColliderData, triggerType?: string): THREE.Mesh | null {
    const color = collider.isTrigger
      ? triggerType === 'KillZone' ? KILL_ZONE_COLOR : TRIGGER_COLOR
      : SOLID_COLOR;
    const material = this.getMaterial(color);
    const size = collider.size ?? {};
    const geometry = collider.shape === 'sphere'
      ? new THREE.SphereGeometry(Math.max(0.01, Number(size.radius ?? 0.5)), 16, 10)
      : collider.shape === 'capsule'
        ? new THREE.CapsuleGeometry(Math.max(0.01, Number(size.capsuleRadius ?? 0.4)), Math.max(0.01, Number(size.capsuleHeight ?? 1.2)), 4, 12)
        : new THREE.BoxGeometry(
          Math.max(0.01, Number(size.width ?? 1)),
          Math.max(0.01, Number(size.height ?? 1)),
          Math.max(0.01, Number(size.depth ?? 1)),
        );
    return new THREE.Mesh(geometry, material);
  }

  private getMaterial(color: number): THREE.MeshBasicMaterial {
    let material = this.materials.get(color);
    if (!material) {
      material = new THREE.MeshBasicMaterial({
        color,
        wireframe: true,
        transparent: true,
        opacity: 0.85,
        depthTest: true,
        depthWrite: false,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      this.materials.set(color, material);
    }
    return material;
  }

  private removeEntity(entityId: string): void {
    const mesh = this.meshes.get(entityId);
    if (!mesh) return;
    this.root.remove(mesh);
    mesh.geometry.dispose();
    this.meshes.delete(entityId);
  }

  private clearMeshes(): void {
    for (const entityId of [...this.meshes.keys()]) this.removeEntity(entityId);
  }
}
