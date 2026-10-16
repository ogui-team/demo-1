import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity } from '@engine/1-kernel/core/Entity';

const mocks = vi.hoisted(() => ({
  getEntityManager: vi.fn(),
  getSceneGraph: vi.fn(() => undefined),
  bind: vi.fn(),
  resetController: vi.fn(),
  setRuntimePlayerId: vi.fn(),
  emit: vi.fn(),
  clearPhysics: vi.fn(),
  stopAllAudio: vi.fn(),
}));
// Partial: `ClientWorldRuntimeCoordinator.ts` does `import * as Engine` across
// 1700 lines, so the closed five-getter literal this replaces left
// `getStateManagerInstance`, `getToolbarSystem` and the rest undefined.
vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  getEntityManager: mocks.getEntityManager,
  getSceneGraph: mocks.getSceneGraph,
  getPlayController: () => ({ bind: mocks.bind, reset: mocks.resetController }),
  setRuntimePlayerId: mocks.setRuntimePlayerId,
  getSystemRegistry: () => ({
    getSystem: (id: string) => id === 'physicsSystem'
      ? { clear: mocks.clearPhysics }
      : id === 'audioSystem'
        ? { stopAll: mocks.stopAllAudio }
        : null,
  }),
}));
// PARTIAL MOCKS, via `importOriginal` — the empty `() => ({})` literal this
// replaces was not an isolation device, it was a broken one.
//
// `ClientWorldRuntimeCoordinator.ts` imports roughly thirty five FUNCTIONS as
// VALUES from these twelve modules (lines 43-108): `beginHeightMemo`, the six
// `…Helpers`, `logSpawnDiagnostic`, `resolveEntityMesh`, `registerArenaSpawnPoints`,
// `createDebugActionContext`, `syncCameraToLocalPlayerEntity`, `equipDebugFireball`,
// `createLocalPlayerAuthorityCoordinator`, `ensurePlayerRuntimeState`,
// `buildMinimalTestArena`, and so on. An empty factory made every one of them
// undefined at module-evaluation time, so the suite aborted with
// `No "getControllerGameModeHelper" export is defined on the … mock` and none
// of its three tests ran. One missing name at a time would have been the same
// failure — Vite reports the first, not the list.
//
// `importOriginal` spreads the real module first, so these modules contribute
// their real exports and only the two mocked dependencies below stay pinned.
// That is also what Vite's own error message advises.
// PARTIAL MOCKS, via `importOriginal` — the empty `() => ({})` literals this
// replaces were not an isolation device, they were a broken one.
//
// `ClientWorldRuntimeCoordinator.ts` imports roughly thirty five FUNCTIONS as
// VALUES from these twelve modules (lines 43-108): `beginHeightMemo`, the six
// `…Helpers`, `logSpawnDiagnostic`, `resolveEntityMesh`, `registerArenaSpawnPoints`,
// `createDebugActionContext`, `syncCameraToLocalPlayerEntity`, `equipDebugFireball`,
// `createLocalPlayerAuthorityCoordinator`, `ensurePlayerRuntimeState`,
// `buildMinimalTestArena`, and so on. An empty factory made every one of them
// undefined at module-evaluation time, so the suite aborted with
// `No "getControllerGameModeHelper" export is defined on the … mock` and none of
// its three tests ran.
//
// `importOriginal` spreads the real module first, so these contribute their real
// exports and only the two deliberately pinned collaborators below stay stubbed.
// Verbose, and deliberately so: each is a separate `vi.mock` call because Vitest
// HOISTS those calls above the imports, and a shared wrapper function would not
// be recognised by the hoist — it would register after the imports it is meant to
// intercept, which fails silently rather than loudly.
vi.mock('@engine/1-kernel/core/public-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/1-kernel/core/public-api')>()),
  gameBus: { emit: mocks.emit },
}));
vi.mock('@engine/2-systems/render/ui/GeneratedItemTextures', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/2-systems/gameplay/systems/components/InteractableComponent', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/2-systems/ArchetypeDefinitions', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/foundation/state/hydrateStateManager', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorDebugConsoleManager', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorHelpers', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // A name-pinned spawn test must not inherit a live controller.
  getControllerGameModeHelper: () => null,
}));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorSpawnDiagnostics', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorRenderHelpers', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorSpawnHelpers', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorContextHelpers', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorCameraSync', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorDebugActions', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorRuntimeInitialization', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorPlayerRuntime', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorLevelBuilders', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorCorridor2DScene', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/GlobalWorldLightManager', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/MapGeneratorCleanupService', async (importOriginal) => ({ ...(await importOriginal<object>()) }));

import { ClientWorldRuntimeCoordinator } from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator';
import { PlayerPossessionService } from '@engine/4-runtime/runtime/PlayerPossessionService';

function marker(id: string, type: string, components: Record<string, unknown> = {}): Entity {
  return {
    id, type,
    hasComponent: (name: string) => name in components,
    getComponent: (name: string) => name in components ? { data: components[name] } : undefined,
    getPosition: () => ({ x: 4, y: 0, z: 6 }),
  } as unknown as Entity;
}

function harness(success: boolean) {
  const dependencies = {
    playerPossessionService: {
      releaseToEditorMode: vi.fn(() => success
        ? { success: true, entityId: 'old-player' }
        : { success: false, reason: 'no_player_entity' }),
    },
    stopInputSending: vi.fn(),
    localPlayerBootstrapCoordinator: { reset: vi.fn() },
    playerModelSystem: {
      setLocalPlayerId: vi.fn(), bindLocalPlayerEntity: vi.fn(),
      setLocalAvatarVisible: vi.fn(), clearAll: vi.fn(),
    },
    globalWorldLightManager: { clearFallbackLights: vi.fn() },
    pendingPlayLightingFallbackRequired: true,
    cleanupGeneratedMapArtifacts: vi.fn(),
    vfxMaker: { clear: vi.fn() },
    collisionAuthoritySystem: { clearDynamicColliders: vi.fn(), clearStaticLayout: vi.fn() },
    networkSyncSystem: { resetRuntimeState: vi.fn() },
    // These broad reset operations must NOT run on an editor transition.
    clearActiveLevel: vi.fn(),
    spawnSystem: { clearSpawnPoints: vi.fn() },
    worldObjectAuthorityService: { clear: vi.fn() },
    warnSpawnDiagnostic: vi.fn(),
  };
  const coordinator: ClientWorldRuntimeCoordinator = Object.assign(
    Object.create(ClientWorldRuntimeCoordinator.prototype), dependencies,
  );
  return { coordinator, dependencies };
}

describe('ClientWorldRuntimeCoordinator editor cleanup', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it.each([true, false])('clears stale runtime bindings after release (success: %s)', success => {
    const spawn = marker('authored', 'PlayerSpawnPoint');
    const clear = vi.fn();
    const destroyEntity = vi.fn();
    mocks.getEntityManager.mockReturnValue({ getEntities: () => [spawn], clear, destroyEntity });
    const { coordinator, dependencies: deps } = harness(success);

    expect(coordinator.releasePossessedPlayerToEditor()).toBe(success);
    expect(deps.stopInputSending).toHaveBeenCalledOnce();
    expect(deps.playerPossessionService.releaseToEditorMode.mock.invocationCallOrder[0])
      .toBeLessThan(deps.stopInputSending.mock.invocationCallOrder[0]);
    expect(deps.playerPossessionService.releaseToEditorMode.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.bind.mock.invocationCallOrder[0]);
    expect(mocks.bind).toHaveBeenCalledWith(null);
    expect(mocks.resetController).toHaveBeenCalledOnce();
    expect(mocks.setRuntimePlayerId).toHaveBeenCalledWith(null);
    expect(deps.networkSyncSystem.resetRuntimeState).toHaveBeenCalledOnce();
    expect(deps.localPlayerBootstrapCoordinator.reset).toHaveBeenCalledOnce();
    expect(deps.playerModelSystem.setLocalPlayerId).toHaveBeenCalledWith('');
    expect(deps.playerModelSystem.bindLocalPlayerEntity).toHaveBeenCalledWith(null);
    expect(deps.playerModelSystem.setLocalAvatarVisible).toHaveBeenCalledWith(false);
    expect(deps.playerModelSystem.clearAll).toHaveBeenCalledOnce();
    expect(deps.cleanupGeneratedMapArtifacts).toHaveBeenCalledWith('editor_transition');
    expect(deps.vfxMaker.clear).toHaveBeenCalledOnce();
    expect(mocks.clearPhysics).toHaveBeenCalledOnce();
    expect(mocks.stopAllAudio).toHaveBeenCalledOnce();
    expect(deps.collisionAuthoritySystem.clearDynamicColliders).toHaveBeenCalledOnce();
    expect(deps.collisionAuthoritySystem.clearStaticLayout).toHaveBeenCalledWith('editor_transition');
    expect(deps.globalWorldLightManager.clearFallbackLights).toHaveBeenCalledOnce();
    expect(Reflect.get(coordinator, 'pendingPlayLightingFallbackRequired')).toBe(false);
    expect(mocks.emit).toHaveBeenCalledWith('RUNTIME_RESET', {});
    expect(deps.clearActiveLevel).not.toHaveBeenCalled();
    expect(deps.spawnSystem.clearSpawnPoints).not.toHaveBeenCalled();
    expect(deps.worldObjectAuthorityService.clear).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(destroyEntity).not.toHaveBeenCalled();
    expect(deps.warnSpawnDiagnostic).toHaveBeenCalledTimes(success ? 0 : 1);
  });

  it('restores the editor without creating capsules and retains authored spawn markers', () => {
    const spawn = marker('authored', 'PlayerSpawnPoint');
    let entities = [spawn, marker('legacy', 'EditorPlayerMarker')];
    const createEntity = vi.fn();
    mocks.getEntityManager.mockReturnValue({
      getEntities: () => [...entities], createEntity,
      destroyEntity: (id: string) => { entities = entities.filter(entity => entity.id !== id); },
    });
    const { coordinator } = harness(false);
    // Use the real compatibility cleanup hook, not a mock of marker behavior.
    Object.assign(coordinator, {
      playerPossessionService: new PlayerPossessionService({
        networkSyncSystem: {} as ConstructorParameters<typeof PlayerPossessionService>[0]['networkSyncSystem'],
      }),
    });

    coordinator.onEditorWorldRestored();
    coordinator.onEditorWorldRestored();
    expect(entities).toEqual([spawn]);
    expect(createEntity).not.toHaveBeenCalled();
  });

  it('does not pin transient markers even when they carry spawn metadata', () => {
    const metadata = { metadata: { gameplay: { markerType: 'player_spawn' } } };
    mocks.getEntityManager.mockReturnValue({ getEntities: () => [
      marker('legacy-type', 'EditorPlayerMarker', { prefab: metadata }),
      marker('legacy-component', 'PlayerSpawnPoint', { editorPlayerMarker: {}, prefab: metadata }),
    ] });
    expect(harness(false).coordinator.getPinnedPlayerSpawnPosition()).toBeNull();
  });

  it.each(['PlayerSpawnPoint', 'prefab_PlayerSpawnPoint', 'CustomSpawnMarker'])(
    'pins authored %s rather than a preceding transient marker', type => {
      mocks.getEntityManager.mockReturnValue({ getEntities: () => [
        marker('legacy', 'EditorPlayerMarker'),
        marker('authored', type, {
          prefab: { metadata: { gameplay: { markerType: 'player_spawn' } } },
        }),
      ] });
      expect(harness(false).coordinator.getPinnedPlayerSpawnPosition()).toEqual({ x: 4, y: 0, z: 6 });
    },
  );
});
