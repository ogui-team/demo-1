import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { Entity } from '@engine/1-kernel/core/Entity';
import type { NetworkSyncSystem } from '@engine/3-network/network/NetworkSyncSystem';

const mocks = vi.hoisted(() => ({
  getEntityManager: vi.fn(),
  getEngineCamera: vi.fn(),
  getSystemRegistry: vi.fn(),
  getEntityRenderer: vi.fn(),
  applySnapshot: vi.fn(),
  setCameraAuthority: vi.fn(),
}));
vi.mock('@engine/4-runtime/runtime/foundation/Engine', () => ({
  ...mocks,
  getEngineScene: () => null,
}));
vi.mock('@engine/2-systems/camera/CameraStateAdapter', () => ({
  getCameraStateAdapter: () => ({ applySnapshot: mocks.applySnapshot }),
  setCameraAuthority: mocks.setCameraAuthority,
}));

import { PlayerPossessionService } from '@engine/4-runtime/runtime/PlayerPossessionService';

function entity(id: string, type: string, components: Record<string, unknown> = {}): Entity {
  return {
    id, type,
    hasComponent: (name: string) => name in components,
    getComponent: (name: string) => name in components ? { data: components[name] } : undefined,
    getPosition: () => ({ x: 1, y: 2, z: 3 }),
    getRotation: () => ({ x: 0, y: 0.25, z: 0 }),
    setPosition: vi.fn(),
    setRotation: vi.fn(),
  } as unknown as Entity;
}

describe('PlayerPossessionService editor cleanup', () => {
  let entities: Entity[];
  let service: PlayerPossessionService;
  let destroyEntity: ReturnType<typeof vi.fn>;
  let createEntity: ReturnType<typeof vi.fn>;
  const body = {
    position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
    gravityScale: 0.7, grounded: false, isStatic: false,
  };
  const forceLocalState = vi.fn();
  const authoredSpawn = () => entity('authored-spawn', 'PlayerSpawnPoint', {
    prefab: { id: 'player_spawn_point', metadata: { gameplay: { markerType: 'player_spawn' } } },
    editorPlacement: { serialize: true },
  });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    entities = [];
    body.gravityScale = 0.7;
    body.isStatic = false;
    body.grounded = false;
    destroyEntity = vi.fn((id: string) => { entities = entities.filter(item => item.id !== id); });
    createEntity = vi.fn();
    mocks.getEntityManager.mockReturnValue({
      getEntities: () => [...entities],
      getEntity: (id: string) => entities.find(item => item.id === id),
      destroyEntity, createEntity,
    });
    mocks.getEngineCamera.mockReturnValue(null);
    mocks.getSystemRegistry.mockReturnValue({
      getSystem: () => ({ getBody: () => body, setVelocity: vi.fn() }),
    });
    service = new PlayerPossessionService({
      networkSyncSystem: { forceLocalState } as unknown as NetworkSyncSystem,
    });
  });

  afterEach(() => {
    service.dispose();
    vi.useRealTimers();
  });

  it('removes all runtime pawns after camera handoff without creating a capsule', () => {
    const spawn = authoredSpawn();
    entities = [
      spawn,
      entity('local', 'LocalPlayer', { localPlayer: {} }),
      entity('remote', 'RemotePlayer'),
      entity('prefab-player', 'Avatar', { prefab: { tags: ['runtime', 'player'] } }),
      entity('legacy', 'EditorPlayerMarker'),
    ];
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(7, 8, 9);
    camera.rotation.set(0.1, 0.2, 0.3);
    camera.updateMatrixWorld(true);
    mocks.getEngineCamera.mockReturnValue(camera);

    expect(service.releaseToEditorMode()).toEqual({ success: true, entityId: 'local' });
    expect(mocks.setCameraAuthority).toHaveBeenCalledWith('editor');
    expect(mocks.applySnapshot).toHaveBeenCalledWith({
      position: { x: 7, y: 8, z: 9 }, rotation: { x: 0.1, y: 0.2, z: 0.3 },
    }, 'editor');
    const localDestroyIndex = destroyEntity.mock.calls.findIndex(([id]) => id === 'local');
    expect(mocks.applySnapshot.mock.invocationCallOrder[0])
      .toBeLessThan(destroyEntity.mock.invocationCallOrder[localDestroyIndex]);
    expect(forceLocalState).toHaveBeenCalledWith(
      { x: 7, y: 8, z: 9 }, { x: 0, y: 0.25, z: 0 }, { x: 0, y: 0, z: 0 },
      { clearPendingInputs: true },
    );
    expect(entities).toEqual([spawn]);
    expect(service.materializeEditorMarker()).toBeNull();
    expect(service.materializeEditorMarker()).toBeNull();
    expect(createEntity).not.toHaveBeenCalled();
    expect(mocks.getEntityRenderer).not.toHaveBeenCalled();
  });

  it('cleans legacy markers on restore without deleting the authored spawn point', () => {
    const spawn = authoredSpawn();
    entities = [spawn, entity('legacy-type', 'EditorPlayerMarker'),
      entity('legacy-component', 'Capsule', { editorPlayerMarker: {} })];

    expect(service.materializeEditorMarker()).toBeNull();
    expect(entities).toEqual([spawn]);
    expect(createEntity).not.toHaveBeenCalled();
  });

  it('cleans legacy markers even when release has no runtime player', () => {
    const spawn = authoredSpawn();
    entities = [spawn, entity('legacy', 'EditorPlayerMarker')];

    expect(service.releaseToEditorMode()).toEqual({ success: false, reason: 'no_player_entity' });
    expect(entities).toEqual([spawn]);
    expect(createEntity).not.toHaveBeenCalled();
  });

  it.each([false, true])('cancels pending gravity restoration on release (player missing: %s)', missing => {
    entities = [entity('local', 'LocalPlayer', { localPlayer: {} })];
    expect(service.possessFromEditorCamera().success).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    if (missing) entities = [];

    expect(service.releaseToEditorMode().success).toBe(!missing);
    expect(vi.getTimerCount()).toBe(0);
    // A retained/reused physics body must not be awakened by the old timeout.
    body.isStatic = true;
    body.gravityScale = 0;
    vi.advanceTimersByTime(200);
    expect(body.isStatic).toBe(true);
    expect(body.gravityScale).toBe(0);
  });

  // The editor→play handoff writes the spawn through `forceLocalState`, which
  // only touches the ENTITY store. The kernel buffer that actually places the
  // player's mesh is a second store, and possession used to leave it at the
  // origin — so the pawn rendered at the world origin while the camera stood at
  // the editor camera, and then walked away from (0, 0, 0) on first input.
  describe('kernel position seeding', () => {
    it('seeds the kernel store on a camera-grounded possession', () => {
      const syncKernelPlayerPosition = vi.fn();
      const possessed = new PlayerPossessionService({
        networkSyncSystem: { forceLocalState } as unknown as NetworkSyncSystem,
        syncKernelPlayerPosition,
        getLocalPlayerId: () => 'local_freeplay_player',
      });
      entities = [entity('local', 'LocalPlayer', { localPlayer: {} })];
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(7, 8, 9);
      camera.updateMatrixWorld(true);
      mocks.getEngineCamera.mockReturnValue(camera);

      expect(possessed.possessFromEditorCamera().success).toBe(true);
      expect(syncKernelPlayerPosition).toHaveBeenCalledOnce();
      expect(syncKernelPlayerPosition).toHaveBeenCalledWith(
        'local_freeplay_player',
        expect.objectContaining({ x: expect.any(Number), y: expect.any(Number), z: expect.any(Number) }),
      );
      possessed.dispose();
    });

    it('seeds the kernel store when there is no camera to possess from', () => {
      const syncKernelPlayerPosition = vi.fn();
      const possessed = new PlayerPossessionService({
        networkSyncSystem: { forceLocalState } as unknown as NetworkSyncSystem,
        syncKernelPlayerPosition,
        getLocalPlayerId: () => 'local_freeplay_player',
      });
      entities = [entity('local', 'LocalPlayer', { localPlayer: {} })];
      mocks.getEngineCamera.mockReturnValue(null);

      expect(possessed.possessFromEditorCamera().success).toBe(true);
      expect(syncKernelPlayerPosition).toHaveBeenCalledOnce();
      possessed.dispose();
    });

    it('stays silent when no local player id can be resolved', () => {
      const syncKernelPlayerPosition = vi.fn();
      const possessed = new PlayerPossessionService({
        networkSyncSystem: { forceLocalState } as unknown as NetworkSyncSystem,
        syncKernelPlayerPosition,
        getLocalPlayerId: () => null,
      });
      entities = [entity('local', 'LocalPlayer', { localPlayer: {} })];
      mocks.getEngineCamera.mockReturnValue(null);

      expect(possessed.possessFromEditorCamera().success).toBe(true);
      // The entity is still positioned, so the spawn succeeds — only the kernel
      // seed is skipped. A wrong-keyed write would create a phantom handle.
      expect(forceLocalState).toHaveBeenCalled();
      expect(syncKernelPlayerPosition).not.toHaveBeenCalled();
      possessed.dispose();
    });

    it('degrades to a no-op when constructed without a kernel bridge', () => {
      entities = [entity('local', 'LocalPlayer', { localPlayer: {} })];
      mocks.getEngineCamera.mockReturnValue(null);

      const kernelless = new PlayerPossessionService({
        networkSyncSystem: { forceLocalState } as unknown as NetworkSyncSystem,
      });

      expect(() => kernelless.possessFromEditorCamera()).not.toThrow();
      expect(forceLocalState).toHaveBeenCalled();
      kernelless.dispose();
    });
  });
});
