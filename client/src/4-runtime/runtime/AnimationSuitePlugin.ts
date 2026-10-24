/**
 * AnimationSuitePlugin
 *
 * Wires AnimationSuiteBridge into the engine's public SDK surface so the
 * external monster/enemy animation suite ("aistudio") can read the engine's
 * catalog and write animation assignments back into it, without reaching into
 * any internal system directly:
 *
 *   - SDK service `animation_suite` with `exportPayload()` /
 *     `importPayload(payload)` (synchronous, callable through
 *     `window.__gameEngineSdk.services.getService('animation_suite')`).
 *   - Event bus channels `animationSuite:exportRequest` → `animationSuite:exported`
 *     and `animationSuite:import` → `animationSuite:imported`.
 *   - Runtime system `plugin_animation_suite` (disposable, listed in the
 *     public system registry) so the bridge surfaces in debug state like any
 *     other plugin system.
 *
 * Public API first: nothing here touches PrefabSystem internals except through
 * the host adapter the bridge already defines.
 */

import type { GamePlugin, PluginInitContext, IService } from '@shared/contracts';
import {
  exportAnimationSuiteState,
  importAnimationSuitePayload,
  type AnimationSuiteHost,
  ANIMATION_SUITE_SERVICE_ID,
  EVENT_EXPORT_REQUEST,
  EVENT_EXPORTED,
  EVENT_IMPORT,
  EVENT_IMPORTED,
} from './AnimationSuiteBridge';
import type { PrefabSpawnCatalogEntry, PrefabDefinition } from '@engine/2-systems/gameplay/systems/spawning/PrefabSystem';
import { createAnimationComponent } from '@engine/2-systems/gameplay/systems/animation/AnimationComponent';
import type { SystemContext } from '@engine/1-kernel/core/SystemContract';
import type { Entity } from '@engine/1-kernel/core/Entity';

/** Structural view of the prefab system the plugin hands to the bridge. */
interface PrefabCatalogLike {
  getSpawnCatalog(): readonly PrefabSpawnCatalogEntry[];
  getPrefabDefinition(name: string): PrefabDefinition | undefined;
  registerPrefab(name: string, definition: PrefabDefinition): void;
}

interface AnimationSuiteSdkService extends IService {
  exportPayload(): unknown;
  importPayload(payload: unknown): unknown;
}

export class AnimationSuitePlugin implements GamePlugin {
  readonly id = 'plugin_animation_suite';
  readonly name = 'Animation Suite Bridge';
  readonly version = '0.3.2';
  readonly description =
    'Exports the engine prefab catalog and model registry to the animation suite and imports animation assignments back into prefabs.';
  readonly capabilities = {
    hooks: [],
    systems: ['plugin_animation_suite'],
    events: [EVENT_EXPORTED, EVENT_IMPORTED],
  };

  private context: PluginInitContext | null = null;
  private unsubscribeImport: (() => void) | null = null;
  private service: AnimationSuiteSdkService | null = null;

  init(context: PluginInitContext): void | Promise<void> {
    this.context = context;

    const prefabSystem = context.systemRegistry.getSystem('prefab') as PrefabCatalogLike | undefined;
    if (!prefabSystem) {
      context.logger.warn('[AnimationSuite] prefab system not registered; plugin inactive');
      return;
    }

    const systemContext = (context.systemContext as SystemContext | null) ?? null;
    const entityManager = systemContext?.entityManager ?? null;

    const host: AnimationSuiteHost = {
      getSpawnCatalog: () => prefabSystem.getSpawnCatalog(),
      getPrefabDefinition: (name) => prefabSystem.getPrefabDefinition(name),
      registerPrefab: (name, definition) => prefabSystem.registerPrefab(name, definition),
      findEntitiesByPrefab: (prefabName) => {
        const found: string[] = [];
        for (const entity of entityManager?.getEntities() ?? []) {
          const prefabName = entity.getComponent('prefab')?.data?.prefabName;
          if (prefabName === prefabName) found.push(entity.id);
        }
        return found;
      },
      applyAnimationToEntity: (entityId, data) => {
        const entity = entityManager?.getEntity(entityId);
        if (!entity) return false;
        entity.addComponent(createAnimationComponent(data));
        return true;
      },
    };

    this.service = {
      id: ANIMATION_SUITE_SERVICE_ID,
      exportPayload: () => exportAnimationSuiteState(host, context.sdk.version),
      importPayload: (payload) => importAnimationSuitePayload(payload, host, context.sdk.version),
      dispose: () => {
        this.unsubscribeImport?.();
        this.unsubscribeImport = null;
      },
    };
    context.sdk.registerService(ANIMATION_SUITE_SERVICE_ID, this.service);

    // Event-bus channel: suite asks for the export, engine answers on the bus.
    context.eventBus.on(EVENT_EXPORT_REQUEST, () => {
      const payload = exportAnimationSuiteState(host, context.sdk.version);
      context.eventBus.emit(EVENT_EXPORTED, payload);
    });

    // Event-bus channel: suite pushes an import; engine applies and echoes back.
    this.unsubscribeImport = context.eventBus.on(EVENT_IMPORT, (payload) => {
      const result = importAnimationSuitePayload(payload, host, context.sdk.version);
      context.eventBus.emit(EVENT_IMPORTED, { result });
    });

    context.logger.log('[AnimationSuite] plugin active — service registered, event bus channels open');
  }

  onUnload(): void | Promise<void> {
    this.unsubscribeImport?.();
    this.unsubscribeImport = null;
  }

  dispose(): void {
    this.onUnload();
    if (this.context && this.service) {
      try {
        this.context.sdk.unregisterService(ANIMATION_SUITE_SERVICE_ID);
      } catch {
        // Service already gone on a teardown pass; nothing to do.
      }
    }
    this.service = null;
    this.context = null;
  }
}
