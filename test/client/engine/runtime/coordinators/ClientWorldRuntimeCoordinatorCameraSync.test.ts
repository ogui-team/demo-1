import { beforeEach, describe, expect, it, vi } from 'vitest'

const { cameraAdapter, engineState, gameBus, playController } = vi.hoisted(() => {
  const listeners = new Map<string, Set<(payload: any) => void>>()
  const gameBus = {
    emit: vi.fn((event: string, payload: any) => {
      for (const listener of listeners.get(event) ?? []) {
        listener(payload)
      }
    }),
    on: vi.fn((event: string, listener: (payload: any) => void) => {
      const registrations = listeners.get(event) ?? new Set<(payload: any) => void>()
      registrations.add(listener)
      listeners.set(event, registrations)
      return () => {
        registrations.delete(listener)
        if (registrations.size === 0) {
          listeners.delete(event)
        }
      }
    }),
    reset: () => {
      listeners.clear()
      gameBus.emit.mockClear()
      gameBus.on.mockClear()
    },
  }

  return {
    cameraAdapter: {
      applySnapshot: vi.fn(),
    },
    engineState: {
      mode: 'play' as 'editor' | 'play',
    },
    gameBus,
    playController: {
      getViewRotation: vi.fn(() => ({ x: 0.9, y: 0.8, z: 0.7 })),
      setViewRotation: vi.fn(),
    },
  }
})

vi.mock('@engine/1-kernel/core/public-api', () => ({
  gameBus,
}))

vi.mock('../../../../../client/src/0-foundation/foundation/Engine', () => ({
  getEngineController: vi.fn(() => ({
    setCameraAuthority: vi.fn(),
  })),
  getEngineMode: vi.fn(() => engineState.mode),
  getPlayController: vi.fn(() => playController),
}))

vi.mock('../../../../../client/src/2-systems/camera/CameraStateAdapter', () => ({
  getCameraStateAdapter: vi.fn(() => cameraAdapter),
}))

import {
  createCameraSyncReconciler,
  syncCameraToLocalPlayerEntity,
} from '../../../../../client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorCameraSync'
import * as Engine from '../../../../../client/src/0-foundation/foundation/Engine'

function createCameraSyncContext(overrides: Record<string, unknown> = {}) {
  const base = {
    engineController: {
      is: vi.fn((state: string) => state === 'in_game'),
    },
    localCrouchCameraOffset: 0.5,
    localStandCameraOffset: 1,
    networkSyncSystem: {
      getLocalPlayerTransform: vi.fn(() => ({
        position: { x: 1, y: 2, z: 3 },
        rotation: { x: 0.1, y: 0.2, z: 0.3 },
      })),
      getLocalResolvedMovementState: vi.fn(() => ({ isCrouching: false })),
    },
  }

  return {
    ...base,
    ...overrides,
    engineController: {
      ...base.engineController,
      ...(overrides.engineController as Record<string, unknown> | undefined),
    },
    networkSyncSystem: {
      ...base.networkSyncSystem,
      ...(overrides.networkSyncSystem as Record<string, unknown> | undefined),
    },
  }
}

describe('ClientWorldRuntimeCoordinatorCameraSync', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    gameBus.reset()
    engineState.mode = 'play'
  })

  it('applies the local camera snapshot only when play mode is active and the engine is in_game', () => {
    const context = createCameraSyncContext()

    syncCameraToLocalPlayerEntity(context as any)

    expect(cameraAdapter.applySnapshot).toHaveBeenCalledWith({
      position: { x: 1, y: 3, z: 3 },
      rotation: { x: 0.9, y: 0.8, z: 0.7 },
    }, 'game')

    cameraAdapter.applySnapshot.mockClear()
    engineState.mode = 'editor'
    syncCameraToLocalPlayerEntity(context as any)

    expect(cameraAdapter.applySnapshot).not.toHaveBeenCalled()
  })

  it('forces game camera authority and retries when camera snapshot is blocked', () => {
    const setCameraAuthority = vi.fn()
    vi.mocked(Engine.getEngineController).mockReturnValue({ setCameraAuthority } as any)
    cameraAdapter.applySnapshot
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)

    const context = createCameraSyncContext()
    syncCameraToLocalPlayerEntity(context as any)

    expect(setCameraAuthority).toHaveBeenCalledWith('game')
    expect(cameraAdapter.applySnapshot).toHaveBeenCalledTimes(2)
  })

  it('reconciles camera sync after actualization if play plus in_game commits later', () => {
    engineState.mode = 'editor'
    let inGame = false
    let localPlayerActualized = false
    const requestRestoreLocalGameplay = vi.fn()
    const syncPlayControllerToLocalRotation = vi.fn()
    const syncCameraToLocalPlayerEntity = vi.fn()
    const dispose = createCameraSyncReconciler({
      engineController: {
        is: vi.fn((state: string) => state === 'in_game' && inGame),
      },
      isLocalPlayerActualized: () => localPlayerActualized,
      localCrouchCameraOffset: 0.5,
      localStandCameraOffset: 1,
      networkSyncSystem: {
        getLocalPlayerTransform: vi.fn(() => null),
        getLocalResolvedMovementState: vi.fn(() => null),
      } as any,
      requestRestoreLocalGameplay,
      syncCameraToLocalPlayerEntity,
      syncPlayControllerToLocalRotation,
    })

    localPlayerActualized = true
    gameBus.emit('LOCAL_PLAYER_ACTUALIZED', { playerId: 'player_1' })
    expect(syncPlayControllerToLocalRotation).not.toHaveBeenCalled()
    expect(syncCameraToLocalPlayerEntity).not.toHaveBeenCalled()

    inGame = true
    gameBus.emit('stateMutation', { source: 'engineController', path: 'engine.appState', changedCount: 1 })
    expect(syncPlayControllerToLocalRotation).not.toHaveBeenCalled()
    expect(syncCameraToLocalPlayerEntity).not.toHaveBeenCalled()

    engineState.mode = 'play'
    gameBus.emit('stateMutation', { source: 'engineController', path: 'mode', changedCount: 1 })

    expect(requestRestoreLocalGameplay).toHaveBeenCalledWith('camera-sync-reconcile:state-commit')
    expect(syncPlayControllerToLocalRotation).toHaveBeenCalledTimes(1)
    expect(syncCameraToLocalPlayerEntity).toHaveBeenCalledTimes(1)

    gameBus.emit('stateMutation', { source: 'engineController', path: 'mode', changedCount: 1 })
    expect(syncPlayControllerToLocalRotation).toHaveBeenCalledTimes(1)
    expect(syncCameraToLocalPlayerEntity).toHaveBeenCalledTimes(1)

    dispose()
  })
})