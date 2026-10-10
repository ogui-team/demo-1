import type { EntityManager, Entity, SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import type { FoliageInstanceData } from './FoliageSystem';
import { FoliageSystem } from './FoliageSystem';
import { FOLIAGE_ENTITY_COMPONENT, type FoliageEntityComponentData, buildFoliageRevision } from './FoliageTypes';

export class FoliageEntityBridgeSystem {
  private systemContext: SystemContext | null = null;
  private readonly foliageSystem: FoliageSystem;
  private lastRevision: string = '';

  constructor(foliageSystem: FoliageSystem) {
    this.foliageSystem = foliageSystem;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  dispose(): void {
    this.systemContext = null;
    this.lastRevision = '';
  }

  update(): void {
    const entityManager = this.systemContext?.systems.entityManager as EntityManager | undefined;
    if (!entityManager) return;

    const entities = entityManager.getEntitiesWithComponent(FOLIAGE_ENTITY_COMPONENT);
    const instanceEntries: FoliageInstanceData[] = [];
    const revisionEntries = [] as Array<ReturnType<typeof this.buildRevisionEntry>>;

    for (const entity of entities) {
      const component = entity.getComponent(FOLIAGE_ENTITY_COMPONENT)?.data as FoliageEntityComponentData | undefined;
      if (!component) continue;

      const position = entity.getPosition();
      instanceEntries.push({
        x: position.x,
        y: position.y,
        atlasId: component.atlasId,
        frame: component.frame,
        width: component.width,
        height: component.height,
        tint: component.tint,
      });

      revisionEntries.push(this.buildRevisionEntry(entity, component, position));
    }

    const revision = buildFoliageRevision(revisionEntries);
    if (revision === this.lastRevision) return;

    this.lastRevision = revision;
    this.foliageSystem.setFoliageInstances(instanceEntries);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  private buildRevisionEntry(entity: Entity, component: FoliageEntityComponentData, position: { x: number; y: number; z: number }) {
    return {
      id: entity.id,
      x: position.x,
      y: position.y,
      z: position.z,
      atlasId: component.atlasId,
      frame: component.frame,
      width: component.width,
      height: component.height,
      tint: component.tint,
      rotation: entity.getRotation(),
      scale: entity.getScale(),
    };
  }
}
