import * as THREE from 'three';
import type { Entity, SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import type { WallOpeningComponent } from '../components/WallOpeningComponent';
import { buildWallOpening } from './wallOpeningBuild';

interface EntityManagerAdapter {
  getEntity(entityId: string): Entity | undefined;
  getEntities(): Entity[];
  onEntityCreated(listener: (entity: Entity) => void): () => void;
  onEntityUpdated(listener: (entity: Entity) => void): () => void;
}

interface EntityRendererAdapter {
  getMeshForEntity?(entityId: string): THREE.Object3D | null | undefined;
}

/**
 * WallOpeningSystem — builds the modular opening for any entity carrying a
 * `wallOpening` component: the solid wall segments (left/right/top/bottom) plus
 * an optional frame, as a child group of the entity's mesh. The prefab's own
 * box placeholder is hidden so only the cut wall shows. Static (no per-frame
 * work); the opening is a spawn-time fact.
 */
export class WallOpeningSystem {
  private readonly entityManager: EntityManagerAdapter;
  private readonly entityRenderer: EntityRendererAdapter;
  private systemContext: SystemContext | null = null;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly tracked = new Set<string>();

  constructor(config: { entityManager: EntityManagerAdapter; entityRenderer: EntityRendererAdapter }) {
    this.entityManager = config.entityManager;
    this.entityRenderer = config.entityRenderer;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.rebindAll();
    this.unsubscribers.push(this.entityManager.onEntityCreated((e) => this.build(e)));
    this.unsubscribers.push(this.entityManager.onEntityUpdated((e) => this.build(e)));
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  private rebindAll(): void {
    for (const entity of this.entityManager.getEntities()) this.build(entity);
  }

  private build(entity: Entity): void {
    const comp = entity.getComponent('wallOpening');
    const woc = comp?.data as WallOpeningComponent | undefined;
    if (!woc || !woc.wall || !woc.opening) {
      this.tracked.delete(entity.id);
      return;
    }
    const root = this.entityRenderer.getMeshForEntity?.(entity.id) ?? null;
    if (!root || root.userData?.wallOpeningBuilt === true) return;

    buildWallOpening(root, woc.wall, woc.opening, woc.frame);

    // Hide the prefab's own box placeholder (the wall the opening replaces) —
    // material.visible = false hides only the box's surface, not the child group.
    const mesh = root as THREE.Mesh;
    if ((mesh as { isMesh?: boolean }).isMesh && mesh.material) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) material.visible = false;
    }

    root.userData.wallOpeningBuilt = true;
    this.tracked.add(entity.id);
  }

  update(_dt: number): void {
    // Static: the opening is built once at spawn. No per-frame work.
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: false,
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return { status: 'active', active: true, metrics: { tracked: this.tracked.size } };
  }

  destroy(): void {
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    this.tracked.clear();
  }
}