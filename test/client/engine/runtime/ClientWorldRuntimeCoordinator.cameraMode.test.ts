// @vitest-environment happy-dom

/**
 * Camera mode resolution: the player's chosen camera mode (firstperson /
 * thirdperson / hybrid) must reach the camera sync path.
 *
 * `resolveLocalCameraMode()` is private, so these tests drive it through the
 * public `syncCameraToLocalPlayerEntity()` path, which branches on the mode.
 * `loadSettingsState()` reads localStorage, so each test seeds it directly.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { ClientWorldRuntimeCoordinator } from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator';
import { loadSettingsState, invalidateSettingsCache } from '@engine/4-runtime/ui/SettingsPanel';
import * as Helpers from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorHelpers';
import { getWeaponPresentationSystem } from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';

type Vec3 = { x: number; y: number; z: number };

/**
 * The two private members this suite has to reach. `resolveLocalCameraMode` and
 * `unifiedCameraSystem` are private on the coordinator, so the test names the
 * narrow shape it actually touches and crosses the boundary through `unknown`
 * rather than widening the production type.
 */
type CameraModeInternals = {
  resolveLocalCameraMode: () => 'firstperson' | 'thirdperson' | 'hybrid';
  unifiedCameraSystem: { update: ReturnType<typeof vi.fn> };
};

function internals(coordinator: ClientWorldRuntimeCoordinator): CameraModeInternals {
  return coordinator as unknown as CameraModeInternals;
}

function makeCoordinator(): ClientWorldRuntimeCoordinator {
  const coordinator = Object.assign(Object.create(ClientWorldRuntimeCoordinator.prototype), {
    engineController: { is: (state: string) => state === 'in_game' },
    networkSyncSystem: {
      getLocalPlayerTransform: () => ({ position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }),
      getLocalResolvedMovementState: () => ({ isCrouching: false }),
    },
    getLocalPlayerEntity: () => null,
    playerModelSystem: {
      setLocalAvatarVisible: vi.fn(),
    },
    unifiedCameraSystem: {
      update: vi.fn(),
      setTerrainHeightProvider: vi.fn(),
      setAds: vi.fn(),
      // A full boom, so the visibility rule keeps the avatar drawn: that is the
      // state this suite was written against (third-person/hybrid body visible).
      getBoomBlend: vi.fn(() => 1),
    },
  }) as unknown as ClientWorldRuntimeCoordinator;

  // Spy on the private helper path via the module-level function is not
  // possible; instead we assert on what the coordinator does for each mode:
  // thirdperson/hybrid call unifiedCameraSystem.update, firstperson calls the
  // helper (which we cannot easily intercept). So we capture the mode by
  // reading the coordinator's own resolution through a cast.
  return coordinator;
}

function readCameraMode(coordinator: ClientWorldRuntimeCoordinator): 'firstperson' | 'thirdperson' | 'hybrid' {
  return internals(coordinator).resolveLocalCameraMode();
}

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  invalidateSettingsCache();
});

function mockWeaponPresentationSystem(): ReturnType<typeof vi.fn> {
  const setViewModelVisible = vi.fn();
  vi.spyOn(require('@engine/4-runtime/runtime/foundation/EngineRuntimeApi'), 'getWeaponPresentationSystem').mockReturnValue({
    setViewModelVisible,
    viewModelRoot: { visible: false },
  } as never);
  return setViewModelVisible;
}

describe('ClientWorldRuntimeCoordinator.resolveLocalCameraMode', () => {
  it('defaults to firstperson when no setting is stored', () => {
    const coordinator = makeCoordinator();
    expect(readCameraMode(coordinator)).toBe('firstperson');
  });

  it('returns thirdperson when the setting is stored', () => {
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({ cameraMode: 'thirdperson' }));
    invalidateSettingsCache();
    const coordinator = makeCoordinator();
    expect(readCameraMode(coordinator)).toBe('thirdperson');
  });

  it('returns hybrid when the setting is stored', () => {
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({ cameraMode: 'hybrid' }));
    invalidateSettingsCache();
    const coordinator = makeCoordinator();
    expect(readCameraMode(coordinator)).toBe('hybrid');
  });

  it('falls back to firstperson for a corrupt stored value', () => {
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({ cameraMode: 'not_a_mode' }));
    invalidateSettingsCache();
    const coordinator = makeCoordinator();
    expect(readCameraMode(coordinator)).toBe('firstperson');
  });

  it('still returns thirdperson for RTS regardless of the setting', () => {
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({ cameraMode: 'firstperson' }));
    invalidateSettingsCache();
    vi.spyOn(Helpers, 'getControllerGameModeHelper').mockReturnValue('rts');
    const coordinator = makeCoordinator();
    expect(readCameraMode(coordinator)).toBe('thirdperson');
  });
});

describe('ClientWorldRuntimeCoordinator.syncCameraToLocalPlayerEntity — camera mode reaches the sync path', () => {
  it('pumps the unified camera for thirdperson mode', () => {
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({ cameraMode: 'thirdperson' }));
    invalidateSettingsCache();
    const coordinator = makeCoordinator();
    const update = vi.spyOn(internals(coordinator).unifiedCameraSystem, 'update');

    coordinator.syncCameraToLocalPlayerEntity();

    expect(update).toHaveBeenCalled();
  });

  it('pumps the unified camera for hybrid mode', () => {
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({ cameraMode: 'hybrid' }));
    invalidateSettingsCache();
    const coordinator = makeCoordinator();
    const update = vi.spyOn(internals(coordinator).unifiedCameraSystem, 'update');

    coordinator.syncCameraToLocalPlayerEntity();

    expect(update).toHaveBeenCalled();
  });

  it('does not pump the unified camera for firstperson mode', () => {
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({ cameraMode: 'firstperson' }));
    invalidateSettingsCache();
    const coordinator = makeCoordinator();
    const update = vi.spyOn(internals(coordinator).unifiedCameraSystem, 'update');

    coordinator.syncCameraToLocalPlayerEntity();

    expect(update).not.toHaveBeenCalled();
  });
});
