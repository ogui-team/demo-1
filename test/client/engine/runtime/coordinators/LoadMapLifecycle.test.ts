import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { buildMatchLevelHelper, clearActiveLevelHelper } from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorHelpers';

describe('LoadMap lifecycle — build + teardown', () => {
  it('routes aurelia_frontier through the aurelia builder and sets collision layout', () => {
    const buildAureliaFrontier = vi.fn(() => {
      const g = new THREE.Group(); g.name = 'aurelia'; return g;
    });
    const setActiveMapCollisionLayout = vi.fn();
    const context = {
      scriptedLevelSystem: { getLevel: vi.fn(() => undefined) } as unknown,
      setActiveMapCollisionLayout,
      buildAureliaFrontier,
      buildForestArena: vi.fn(),
      buildFlatTestMap: vi.fn(),
      buildRTSTestMap: vi.fn(),
    } as unknown as Parameters<typeof buildMatchLevelHelper>[0];
    const result = buildMatchLevelHelper(context, 'session-x', 'aurelia_frontier');
    expect(setActiveMapCollisionLayout).toHaveBeenCalledWith('aurelia_frontier', 'session-x');
    expect(buildAureliaFrontier).toHaveBeenCalledWith('session-x');
    expect(result.name).toBe('aurelia');
  });

  it('clearActiveLevelHelper removes the group from the engine scene and clears dynamic colliders', async () => {
    const scene = new THREE.Scene();
    const group = new THREE.Group();
    scene.add(group);
    const unregister = vi.fn();
    const clearDynamic = vi.fn();
    const Engine = await import('@engine/4-runtime/runtime/foundation/Engine');
    vi.spyOn(Engine, 'getEngineScene').mockReturnValue(scene as unknown as ReturnType<typeof Engine.getEngineScene>);
    const ctx = {
      activeLevelGroup: group,
      scriptedLevelSystem: null,
      collisionAuthoritySystem: { clearDynamicColliders: clearDynamic },
      unregisterStaticLevelGeometryFromCulling: unregister,
    } as unknown as Parameters<typeof clearActiveLevelHelper>[0];
    const result = clearActiveLevelHelper(ctx);
    expect(result).toBeNull();
    expect(unregister).toHaveBeenCalledWith(group);
    expect(scene.children).not.toContain(group);
    expect(clearDynamic).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('clearActiveLevelHelper unloads scripted level and returns null', () => {
    const unload = vi.fn();
    const clearDynamic = vi.fn();
    const ctx = {
      activeLevelGroup: null,
      scriptedLevelSystem: { getCurrentLevelId: () => 'scripted', unloadCurrent: unload },
      collisionAuthoritySystem: { clearDynamicColliders: clearDynamic },
      unregisterStaticLevelGeometryFromCulling: vi.fn(),
    } as unknown as Parameters<typeof clearActiveLevelHelper>[0];
    const result = clearActiveLevelHelper(ctx);
    expect(result).toBeNull();
    expect(unload).toHaveBeenCalled();
    expect(clearDynamic).toHaveBeenCalled();
  });
});
