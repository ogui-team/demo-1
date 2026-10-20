// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { Entity } from '@engine/1-kernel/core/Entity';
import { WhiteboxTool } from '@engine/4-runtime/editor/tools/WhiteboxTool';

function makeTool(overrides: {
  hits?: Array<{ entityId: string; point: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } }>;
  camera?: THREE.Camera | null;
  activeTool?: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE';
  withoutPlacementSystem?: boolean;
} = {}) {
  const entities: Entity[] = [];
  const hits = overrides.hits ?? [];
  const finalizePlacedEntity = vi.fn();
  const recordSpawnedEntity = vi.fn();
  const selectPlacedEntity = vi.fn();
  const syncEntityPhysics = vi.fn();
  const scene = new THREE.Scene();
  const beginWhiteboxDrag = vi.fn(() => true);
  const endWhiteboxDrag = vi.fn(() => true);
  const tool = new WhiteboxTool({
    scene,
    toolCoordinator: {
      getActiveTool: () => overrides.activeTool ?? 'WHITEBOX',
      beginWhiteboxDrag,
      endWhiteboxDrag,
    },
    placementSystem: overrides.withoutPlacementSystem
      ? null
      : {
        pickGroundPointFromPointer: vi.fn(() => hits.shift() ?? null),
        finalizePlacedEntity,
        recordSpawnedEntity,
        selectPlacedEntity,
        syncEntityPhysics,
      },
    entityManager: {
      createEntity: vi.fn((type: string, transform: any) => {
        const entity = new Entity(`whitebox-${entities.length + 1}`, type, transform);
        entities.push(entity);
        return entity;
      }),
    },
    entityRenderer: { syncEntity: vi.fn() },
    camera: overrides.camera ?? new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000),
    defaultHeight: 2,
    minDimension: 0.5,
    gridSnap: 0.5,
  });
  return { tool, entities, scene, beginWhiteboxDrag, endWhiteboxDrag, finalizePlacedEntity, recordSpawnedEntity, selectPlacedEntity, syncEntityPhysics };
}

function clickEvent(clientX = 10, clientY = 10, button = 0): MouseEvent {
  return { button, clientX, clientY, preventDefault: vi.fn(), type: 'mousedown' } as unknown as MouseEvent;
}

describe('WhiteboxTool', () => {
  beforeEach(() => gameBus.clear());

  it('stamps a 2x2x2 solid paintable whitebox on a simple click', () => {
    const { tool, entities, finalizePlacedEntity, recordSpawnedEntity, selectPlacedEntity, syncEntityPhysics } = makeTool({
      hits: [
        { entityId: 'ground', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } },
        { entityId: 'ground', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } },
      ],
    });
    const event = { button: 0, clientX: 10, clientY: 10, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(tool.handlePointerDown(event)).toBe(true);
    expect(tool.handlePointerUp(event)).toBe(true);
    const entity = entities[0];
    expect(entity.type).toBe('Whitebox');
    expect(entity.getComponent('render')?.data).toMatchObject({
      meshType: 'box',
      roughness: 0.7,
      metalness: 0.1,
      textureMode: 'prototypeGrid',
      geometry: { width: 2, height: 2, depth: 2 },
    });
    expect(entity.getComponent('collider')?.data).toMatchObject({ isStatic: true, isTrigger: false });
    expect(entity.getComponent('editorPlacement')?.data).toMatchObject({ kind: 'whitebox', isWhitebox: true, paintable: true });
    expect(finalizePlacedEntity).toHaveBeenCalledWith(entity, { entityType: 'Whitebox' });
    expect(recordSpawnedEntity).toHaveBeenCalledWith(entity);
    expect(selectPlacedEntity).toHaveBeenCalledWith(entity);
    expect(syncEntityPhysics).toHaveBeenCalledWith(entity);
    tool.destroy();
  });

  it('snaps dragged width and depth to the 0.5m grid', () => {
    const { tool, entities } = makeTool({
      hits: [
        { entityId: 'ground', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } },
        { entityId: 'ground', point: { x: 3.2, y: 0, z: 2.1 }, normal: { x: 0, y: 1, z: 0 } },
        { entityId: 'ground', point: { x: 3.2, y: 0, z: 2.1 }, normal: { x: 0, y: 1, z: 0 } },
      ],
    });
    expect(tool.handlePointerDown({ button: 0, clientX: 0, clientY: 0, preventDefault: vi.fn() } as unknown as MouseEvent)).toBe(true);
    expect(tool.handlePointerMove({ clientX: 20, clientY: 20 } as unknown as MouseEvent)).toBe(true);
    expect(tool.handlePointerUp({ button: 0, clientX: 20, clientY: 20 } as unknown as MouseEvent)).toBe(true);
    expect(entities[0].getComponent('render')?.data.geometry).toMatchObject({ width: 3, height: 2, depth: 2 });
    tool.destroy();
  });

  it('still stamps on the Y=0 ground plane when the placement raycast returns null', () => {
    // The camera looks down at the ground plane and the shared placement system
    // reports no surface: the tool must fall back to the world ground plane
    // instead of dropping the click on the floor.
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
    camera.position.set(0, 10, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const { tool, entities } = makeTool({ hits: [], camera });

    expect(tool.handlePointerDown(clickEvent())).toBe(true);
    expect(tool.handlePointerUp(clickEvent())).toBe(true);

    expect(entities).toHaveLength(1);
    expect(entities[0].getComponent('render')?.data.geometry).toMatchObject({ width: 2, height: 2, depth: 2 });
    tool.destroy();
  });

  it('stamps without a bound placement system', () => {
    const { tool, entities } = makeTool({ hits: [], withoutPlacementSystem: true });
    expect(tool.handlePointerDown(clickEvent())).toBe(true);
    expect(tool.handlePointerUp(clickEvent())).toBe(true);
    expect(entities).toHaveLength(1);
    expect(entities[0].getComponent('editorPlacement')?.data).toMatchObject({ kind: 'whitebox' });
    tool.destroy();
  });

  it('recovers from an orphaned draft instead of wedging the coordinator', () => {
    // The first press succeeds and its pointerup is swallowed (it landed on a
    // dock panel, so the router short-circuited it to the UI manager). The next
    // click must release the stale draft rather than leave busyOwner pinned.
    const { tool, entities, endWhiteboxDrag, beginWhiteboxDrag } = makeTool({
      hits: [
        { entityId: 'ground', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } },
        { entityId: 'ground', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } },
      ],
    });
    expect(tool.handlePointerDown(clickEvent())).toBe(true);

    expect(tool.handlePointerDown(clickEvent(20, 20))).toBe(true);
    expect(endWhiteboxDrag).toHaveBeenCalledWith('pointerup_lost');
    expect(beginWhiteboxDrag).toHaveBeenCalledTimes(2);

    expect(tool.handlePointerUp(clickEvent(20, 20))).toBe(true);
    expect(entities.length).toBeGreaterThanOrEqual(1);
    tool.destroy();
  });

  it('finalizes the draft on a pointerup whose button does not match the press', () => {
    const { tool, entities, endWhiteboxDrag } = makeTool({
      hits: [
        { entityId: 'ground', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } },
        { entityId: 'ground', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } },
      ],
    });
    expect(tool.handlePointerDown(clickEvent())).toBe(true);
    // button 2 must still commit: the drag must not be left open.
    expect(tool.handlePointerUp(clickEvent(10, 10, 2))).toBe(true);
    expect(endWhiteboxDrag).toHaveBeenCalled();
    expect(entities).toHaveLength(1);
    tool.destroy();
  });

  it('ignores pointer input when another tool is active', () => {
    const { tool, entities } = makeTool({ activeTool: 'SELECT' });
    expect(tool.handlePointerDown(clickEvent())).toBe(false);
    expect(tool.handlePointerMove({ clientX: 5, clientY: 5 } as unknown as MouseEvent)).toBe(false);
    expect(tool.handlePointerUp(clickEvent())).toBe(false);
    expect(entities).toHaveLength(0);
    tool.destroy();
  });
});
