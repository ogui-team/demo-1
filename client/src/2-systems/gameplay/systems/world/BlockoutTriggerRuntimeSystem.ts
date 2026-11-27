import {
  gameBus,
  type Entity,
  type SystemCapabilities,
  type SystemContext,
} from '@engine/1-kernel/core/public-api';
import type { PhysicsSystem } from '../physics/PhysicsSystem';
import type { HealthSystem } from '../HealthSystem';
import type { TriggerVolumeComponent, TriggerVolumeType } from '../../game/components/TriggerVolumeComponent';
import type { ScriptingSystem } from '@engine/1-kernel/core/ScriptingSystem';

interface EntityManagerAdapter {
  getEntity(entityId: string): Entity | undefined;
  getEntities(): Entity[];
  onEntityCreated(listener: (entity: Entity) => void): () => void;
  onEntityUpdated(listener: (entity: Entity) => void): () => void;
  onEntityDestroyed(listener: (entity: Entity) => void): () => void;
}

interface StateStoreAdapter {
  set(path: string, value: unknown): void;
}

/** Runtime behavior for serialized level-blockout trigger volumes. */
export class BlockoutTriggerRuntimeSystem {
  private readonly physicsSystem: PhysicsSystem;
  private readonly healthSystem: HealthSystem;
  private readonly stateManager: StateStoreAdapter;
  private readonly configuredTriggerIds = new Set<string>();
  private readonly lifecycleDisposers: Array<() => void> = [];
  private entityManager: EntityManagerAdapter | null = null;
  private scriptingSystem: ScriptingSystem | null = null;

  constructor(
    physicsSystem: PhysicsSystem,
    healthSystem: HealthSystem,
    stateManager: StateStoreAdapter,
  ) {
    this.physicsSystem = physicsSystem;
    this.healthSystem = healthSystem;
    this.stateManager = stateManager;
  }

  init(ctx: SystemContext): void {
    if (this.entityManager) return;
    const entityManager = ctx.entityManager as unknown as EntityManagerAdapter | null;
    if (!entityManager) return;
    this.entityManager = entityManager;
    this.scriptingSystem = ctx.systems?.scriptingSystem as ScriptingSystem | null;
    this.lifecycleDisposers.push(
      entityManager.onEntityCreated((entity) => this.syncTriggerBody(entity)),
      entityManager.onEntityUpdated((entity) => this.syncTriggerBody(entity)),
      entityManager.onEntityDestroyed((entity) => this.removeTriggerBody(entity.id)),
      this.physicsSystem.onTriggerEnter((collision) => this.handleTriggerEnter(
        collision.entityA,
        collision.entityB,
      )),
      // `onTriggerExit` fires once when a trigger pair leaves the physics
      // `activePairs` set (PhysicsSystem.ts), the mirror of enter. Without it a
      // door/pressure-plate/lift can only toggle on enter — there is no way to
      // know the actor left.
      this.physicsSystem.onTriggerExit((collision) => this.handleTriggerExit(
        collision.entityA,
        collision.entityB,
      )),
    );
    entityManager.getEntities().forEach((entity) => this.syncTriggerBody(entity));
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  update(_dt: number): void {
    // Trigger behavior is collision driven.
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: true,
      usesSystemContext: this.entityManager !== null,
      usesNetworkFacade: false,
    };
  }

  destroy(): void {
    for (const triggerId of this.configuredTriggerIds) {
      this.physicsSystem.removeBody(triggerId);
    }
    this.configuredTriggerIds.clear();
    while (this.lifecycleDisposers.length > 0) {
      this.lifecycleDisposers.pop()?.();
    }
    this.entityManager = null;
  }

  private syncTriggerBody(entity: Entity): void {
    const trigger = readTriggerComponent(entity);
    if (!trigger || trigger.enabled === false) {
      if (this.configuredTriggerIds.delete(entity.id)) {
        this.physicsSystem.removeBody(entity.id);
      }
      return;
    }
    this.configuredTriggerIds.add(entity.id);
    this.physicsSystem.addBody(entity.id, {
      shape: 'aabb',
      halfExtents: {
        x: Math.max(0.005, trigger.size.x * 0.5),
        y: Math.max(0.005, trigger.size.y * 0.5),
        z: Math.max(0.005, trigger.size.z * 0.5),
      },
      layer: 'trigger',
      isStatic: true,
      isTrigger: true,
      isSensor: true,
    });
  }

  private removeTriggerBody(triggerId: string): void {
    if (this.configuredTriggerIds.delete(triggerId)) {
      this.physicsSystem.removeBody(triggerId);
    }
  }

  private handleTriggerEnter(entityA: string, entityB: string): void {
    const trigger = this.resolveTrigger(entityA, entityB);
    if (!trigger) return;
    const enteringEntityId = trigger.entity.id === entityA ? entityB : entityA;
    const enteringEntity = this.entityManager?.getEntity(enteringEntityId);
    if (!enteringEntity || enteringEntity.id === trigger.entity.id) return;
    const data = trigger.data;
    const position = { ...enteringEntity.getPosition() };
    const triggerType = data.triggerType ?? 'CustomEvent';
    const customEvent = triggerType === 'CustomEvent' ? data.customEvent ?? 'trigger.custom' : undefined;
    gameBus.emit('BLOCKOUT_TRIGGER_ENTERED', {
      triggerId: trigger.entity.id,
      entityId: enteringEntity.id,
      triggerType,
      customEvent,
      impulse: triggerType === 'JumpPad' ? Math.max(0.01, Number(data.impulse ?? 12)) : undefined,
      position,
      timestamp: Date.now(),
    });
    if (customEvent) {
      const emitNamedEvent = gameBus.emit as unknown as (eventName: string, payload: Record<string, unknown>) => void;
      emitNamedEvent(customEvent, {
        triggerId: trigger.entity.id,
        entityId: enteringEntity.id,
        position,
        timestamp: Date.now(),
      });
    }
    if (this.scriptingSystem) {
      this.scriptingSystem.dispatch(trigger.entity.id, 'trigger.enter', {
        entityId: enteringEntity.id,
        triggerType,
        customEvent,
        position,
        timestamp: Date.now(),
      });
    }
    this.applyTriggerBehavior(trigger.entity.id, triggerType, enteringEntity, data, position);
  }

  /**
   * Mirror of {@link handleTriggerEnter} for the leaving actor. The trigger
   * entity still exists (only the other body left), so the component resolves;
   * the leaving entity is not dereferenced (it may already be gone).
   */
  private handleTriggerExit(entityA: string, entityB: string): void {
    const trigger = this.resolveTrigger(entityA, entityB);
    if (!trigger) return;
    const leavingEntityId = trigger.entity.id === entityA ? entityB : entityA;
    if (!leavingEntityId || leavingEntityId === trigger.entity.id) return;
    this.scriptingSystem?.dispatch(trigger.entity.id, 'trigger.exit', {
      entityId: leavingEntityId,
      triggerType: trigger.data.triggerType ?? 'CustomEvent',
      timestamp: Date.now(),
    });
  }

  private resolveTrigger(entityA: string, entityB: string): { entity: Entity; data: TriggerVolumeComponent } | null {
    const manager = this.entityManager;
    if (!manager) return null;
    for (const entityId of [entityA, entityB]) {
      const entity = manager.getEntity(entityId);
      const data = entity ? readTriggerComponent(entity) : undefined;
      if (entity && data && data.enabled !== false) return { entity, data };
    }
    return null;
  }

  private applyTriggerBehavior(
    triggerId: string,
    triggerType: TriggerVolumeType,
    entity: Entity,
    trigger: TriggerVolumeComponent,
    position: { x: number; y: number; z: number },
  ): void {
    if (triggerType === 'Checkpoint') {
      this.stateManager.set(`blockout.checkpoints.${entity.id}`, { ...position });
      return;
    }
    if (triggerType === 'KillZone') {
      this.healthSystem.applyDamage(entity.id, {
        amount: Number.MAX_SAFE_INTEGER,
        type: 'generic',
        sourceId: triggerId,
      });
      return;
    }
    if (triggerType === 'JumpPad') {
      const velocity = this.physicsSystem.getVelocity(entity.id);
      this.physicsSystem.addVelocity(entity.id, {
        x: velocity.x,
        y: Math.max(0.01, Number(trigger.impulse ?? 12)),
        z: velocity.z,
      });
    }
  }
}

function readTriggerComponent(entity: Entity): TriggerVolumeComponent | null {
  const data = entity.getComponent('triggerVolume')?.data as TriggerVolumeComponent | undefined;
  if (!data || !data.size) return null;
  return {
    ...data,
    size: {
      x: Math.max(0.01, Number(data.size.x)),
      y: Math.max(0.01, Number(data.size.y)),
      z: Math.max(0.01, Number(data.size.z)),
    },
  };
}
