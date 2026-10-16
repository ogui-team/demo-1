import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalPlayerBootstrapCoordinator } from '../../../client/src/2-systems/gameplay/game/LocalPlayerBootstrapCoordinator'

const SPAWN_ZONE = { x: 180, y: 3.9, z: 130 }
const WORLD_ORIGIN = { x: 0, y: 1, z: 0 }

type SnapshotEntity = { id: string; type: string; position: { x: number; y: number; z: number } }

const makeCoordinator = (overrides: {
  snapshotEntities?: SnapshotEntity[]
  localTransformPosition?: { x: number; y: number; z: number }
  connected?: boolean
} = {}) => {
  const forceAuthoritativeState = vi.fn()
  const connected = { value: overrides.connected ?? true }

  const coordinator = new LocalPlayerBootstrapCoordinator({
    getMultiplayerState: () => ({
      playerId: 'player-late',
      connected: connected.value,
      lastSnapshot: {
        tick: 42,
        entities: overrides.snapshotEntities ?? [
          { id: 'player-late', type: 'player', position: { ...SPAWN_ZONE } },
        ],
      },
    }),
    getActiveRuntimePlayerId: () => 'player-late',
    getLocalBindingStatus: () => ({
      playerId: 'player-late',
      entityId: 'entity-late',
      networkEntityId: 'player-late',
      isBound: true,
    }),
    getLocalPlayerEntity: () => null,
    getLocalTransform: () => ({
      position: { ...(overrides.localTransformPosition ?? WORLD_ORIGIN) },
      rotation: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
    }),
    logDiagnostic: vi.fn(),
    emitActualized: vi.fn(),
    authorityCoordinator: { forceAuthoritativeState },
    resetPlayController: vi.fn(),
    stopInputSending: vi.fn(),
    actualizationTimeoutMs: 500,
  } as any)

  return { coordinator, forceAuthoritativeState, connected }
}

describe('LocalPlayerBootstrapCoordinator actualization failsafe', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('actualizes at the SNAPSHOT position, not the entity’s own transform', () => {
    // The regression: the failsafe re-asserted `localTransform.position`. On a
    // late join the entity has just been minted at the world origin, so the
    // failsafe pinned the player to the centre of the Crownspire keep and the
    // gate only promoted once the launch placed him — "snaps to the middle
    // before going to his designated zone".
    const { coordinator, forceAuthoritativeState } = makeCoordinator()

    coordinator.requestAuthoritativeSpawnSync()
    expect(coordinator.isAwaitingAuthoritativeSpawn()).toBe(true)

    vi.advanceTimersByTime(500)

    expect(coordinator.isAwaitingAuthoritativeSpawn()).toBe(false)
    expect(forceAuthoritativeState).toHaveBeenCalledTimes(1)
    const [, , position] = forceAuthoritativeState.mock.calls[0]
    expect(position).toEqual(SPAWN_ZONE)
  })

  it('falls back to the entity transform when the snapshot has no local player', () => {
    const { coordinator, forceAuthoritativeState } = makeCoordinator({
      snapshotEntities: [{ id: 'someone-else', type: 'player', position: { x: 5, y: 5, z: 5 } }],
    })

    coordinator.requestAuthoritativeSpawnSync()
    vi.advanceTimersByTime(500)

    expect(forceAuthoritativeState).toHaveBeenCalledTimes(1)
    const [, , position] = forceAuthoritativeState.mock.calls[0]
    expect(position).toEqual(WORLD_ORIGIN)
  })

  it('does not fire if the client disconnects before the timeout elapses', () => {
    const { coordinator, forceAuthoritativeState, connected } = makeCoordinator()

    coordinator.requestAuthoritativeSpawnSync()
    connected.value = false
    vi.advanceTimersByTime(5000)

    expect(forceAuthoritativeState).not.toHaveBeenCalled()
  })
})
