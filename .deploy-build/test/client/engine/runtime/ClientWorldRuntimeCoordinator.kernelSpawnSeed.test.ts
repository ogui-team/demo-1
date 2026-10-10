import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getEntityManager: vi.fn(() => ({ getEntities: () => [] })),
}));

vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  getEntityManager: mocks.getEntityManager,
}));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorHelpers', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getControllerGameModeHelper: () => null,
}));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorContextHelpers', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorPlayerRuntime', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorRuntimeInitialization', async (importOriginal) => ({ ...(await importOriginal<object>()) }));

import { ClientWorldRuntimeCoordinator } from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator';

const SUNWELL = { x: 178, y: 128, z: 96 };

function harness(options: { connected?: boolean; sessionPlayerId?: string | null; inGame?: boolean } = {}) {
  const setPlayerPosition = vi.fn(() => true);
  const syncLocalPlayerToAuthoritativeSpawn = vi.fn();
  const coordinator = Object.assign(
    Object.create(ClientWorldRuntimeCoordinator.prototype),
    {
      kernelBridge: { setPlayerPosition },
      localPlayerBootstrapCoordinator: { syncLocalPlayerToAuthoritativeSpawn },
      mpClient: {
        connected: options.connected ?? false,
        playerId: options.sessionPlayerId ?? null,
      },
      engineController: { is: (phase: string) => (phase === 'in_game' ? (options.inGame ?? true) : false) },
    },
  );
  return { coordinator, setPlayerPosition, syncLocalPlayerToAuthoritativeSpawn };
}

describe('ClientWorldRuntimeCoordinator kernel spawn seed', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  // The kernel entity is created at the ORIGIN by `reservePlayerHandle` during
  // `bindLocalPlayer`, and nothing in the bind path knows the spawn position. So
  // every launch path has to seed it explicitly, and the only place that all of
  // them share is this method. Skipping it does not fail loudly — the camera
  // follows the entity (which IS positioned correctly) while the player's own
  // capsule is placed from the kernel buffer, so the body silently sits at
  // (0, 0, 0) and then walks away from there once input arrives.
  it('seeds the kernel position store on an offline launch', () => {
    const { coordinator, setPlayerPosition, syncLocalPlayerToAuthoritativeSpawn } = harness();

    coordinator.syncLocalPlayerToAuthoritativeSpawn(SUNWELL, { x: 0, y: 0, z: 0 });

    expect(setPlayerPosition).toHaveBeenCalledWith(
      ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID,
      SUNWELL,
    );
    expect(syncLocalPlayerToAuthoritativeSpawn).toHaveBeenCalledWith(
      SUNWELL,
      { x: 0, y: 0, z: 0 },
      {},
    );
  });

  it('seeds the kernel BEFORE handing off to possession, so the bind cannot overwrite it', () => {
    const { coordinator, setPlayerPosition, syncLocalPlayerToAuthoritativeSpawn } = harness();

    coordinator.syncLocalPlayerToAuthoritativeSpawn(SUNWELL);

    expect(setPlayerPosition).toHaveBeenCalledOnce();
    expect(syncLocalPlayerToAuthoritativeSpawn).toHaveBeenCalledOnce();
    expect(setPlayerPosition.mock.invocationCallOrder[0])
      .toBeLessThan(syncLocalPlayerToAuthoritativeSpawn.mock.invocationCallOrder[0]);
  });

  // The kernel handle is keyed by the id `bindLocalPlayer` registered. Writing
  // the seed under any other key would silently miss that handle — or create a
  // second one — and leave the origin in place, which is the bug all over again.
  it('uses the session player id when connected', () => {
    const { coordinator, setPlayerPosition } = harness({
      connected: true,
      sessionPlayerId: 'session-player-7',
    });

    coordinator.syncLocalPlayerToAuthoritativeSpawn(SUNWELL);

    expect(setPlayerPosition).toHaveBeenCalledWith('session-player-7', SUNWELL);
  });

  it('falls back to the offline id before the session is in game', () => {
    const { coordinator, setPlayerPosition } = harness({ inGame: false });

    coordinator.syncLocalPlayerToAuthoritativeSpawn(SUNWELL);

    expect(setPlayerPosition).toHaveBeenCalledWith(
      ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID,
      SUNWELL,
    );
  });

  it('does not throw when no kernel bridge is installed', () => {
    const { coordinator, syncLocalPlayerToAuthoritativeSpawn } = harness();
    Object.assign(coordinator, { kernelBridge: null });

    expect(() => coordinator.syncLocalPlayerToAuthoritativeSpawn(SUNWELL)).not.toThrow();
    expect(syncLocalPlayerToAuthoritativeSpawn).toHaveBeenCalledOnce();
  });
});