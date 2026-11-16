import { EntityRegistry } from './EntityRegistry';
import { ComponentMapper } from './ComponentMapper';
import type { EntityHandle, KernelCommandConsumer } from './types';
import { gameBus } from '../EventBus';
import type { GameEvents } from '../types';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

interface MigrateEntityCommandPayload {
  entityId?: number;
  targetPrefab?: string;
  statePreservationMask?: number;
}

interface EntityMigrationSystemConfig {
  entityRegistry: EntityRegistry;
  componentMapper: ComponentMapper;
  createEntityForPrefab: (prefabName: string) => EntityHandle | null;
  /**
   * How to release an entity.
   *
   * MUST be `SimulationKernel.destroyEntity` whenever the registry handed to this
   * system is the live kernel registry.
   *
   * `EntityRegistry.destroy` is a swap-remove: it keeps the dense indices
   * contiguous by moving whichever entity held the LAST slot into the hole. The
   * registry only stores indices — the per-entity data lives in the kernel's
   * Structure-of-Arrays buffers — so a raw registry destroy leaves the moved
   * entity reading the destroyed one's row. That is how a kill used to drag a
   * neighbouring mob onto the corpse.
   *
   * It is a port rather than a direct kernel import because this system receives
   * the registry as a constructor argument and has no business knowing what else
   * owns buffers behind it.
   */
  destroyEntity?: (handle: EntityHandle) => boolean;
}

export class EntityMigrationSystem {
  private readonly entityRegistry: EntityRegistry;
  private readonly componentMapper: ComponentMapper;
  private readonly createEntityForPrefab: (prefabName: string) => EntityHandle | null;
  private readonly destroyEntity: (handle: EntityHandle) => boolean;

  constructor(config: EntityMigrationSystemConfig) {
    this.entityRegistry = config.entityRegistry;
    this.componentMapper = config.componentMapper;
    this.createEntityForPrefab = config.createEntityForPrefab;
    // Only correct when nothing is attached to this registry. Kept as a fallback
    // so a standalone/test registry with no SoA buffers still works.
    this.destroyEntity = config.destroyEntity ?? ((handle) => this.entityRegistry.destroy(handle));
  }

  readonly consumeCommand: KernelCommandConsumer = (
    _seq,
    _tick,
    _timestamp,
    _source,
    type,
    _playerId,
    payload,
  ) => {
    if (type !== 'MIGRATE_ENTITY_CMD') {
      return;
    }

    const migratePayload = (payload ?? {}) as MigrateEntityCommandPayload;
    const entityId = migratePayload.entityId;
    const targetPrefab = migratePayload.targetPrefab;
    const mask = migratePayload.statePreservationMask ?? 31; // Default all

    if (!entityId || !targetPrefab) {
      getEngineLogger().error('EntityMigrationSystem', 'Missing entityId or targetPrefab');
      return;
    }

    const oldHandle = this.entityRegistry.getHandleByNetworkId(entityId);
    if (!oldHandle) {
      getEngineLogger().error('EntityMigrationSystem', `No handle for entityId ${entityId}`);
      return;
    }

    const oldDense = this.entityRegistry.getDenseIndex(oldHandle);
    if (oldDense < 0) {
      getEngineLogger().error('EntityMigrationSystem', `Invalid old handle for entityId ${entityId}`);
      return;
    }

    // Create new entity
    const newHandle = this.createEntityForPrefab(targetPrefab);
    if (!newHandle) {
      getEngineLogger().error('EntityMigrationSystem', `Failed to create entity for prefab ${targetPrefab}`);
      return;
    }

    const newDense = this.entityRegistry.getDenseIndex(newHandle);
    if (newDense < 0) {
      getEngineLogger().error('EntityMigrationSystem', `Invalid new handle for prefab ${targetPrefab}`);
      return;
    }

    // Copy components
    const success = this.componentMapper.copyComponents(oldDense, newDense, mask);
    if (!success) {
      getEngineLogger().error('EntityMigrationSystem', 'Component copy failed');
      // Destroy new entity
      this.destroyEntity(newHandle);
      return;
    }

    // Set network ID to new handle
    this.entityRegistry.setNetworkId(newHandle, entityId);

    // Destroy old handle
    //
    // Routed through the kernel so the buffers are compacted. This call is not
    // incidental bookkeeping: the new entity holds the LAST dense index, so
    // releasing the old one moves it into `oldDense`. With compaction it lands
    // there carrying the state just copied into it and the migration is
    // correct. Without it the new entity keeps reading a row that is no longer
    // its own.
    this.destroyEntity(oldHandle);

    // Emit event with explicit type assertion
    const eventPayload: GameEvents['MIGRATE_COMPLETE'] = {
      oldEntityId: String(entityId ?? ''),
      newEntityId: String(entityId ?? ''),
      prefabName: String(targetPrefab ?? ''),
      success: true,
    };
    gameBus.emit('MIGRATE_COMPLETE', eventPayload);
  };
}