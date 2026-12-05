// @vitest-environment happy-dom
//
// Placement band guard for EVERY raycast source.
//
// The recurring "after the first P-cycle the object I drag in spawns ~270 m in
// the sky, while the ground looks correct" bug: a stale/offset surface left at
// the play origin's height (origin.y) is still hit by the placement raycast,
// and only the FALLBACK plane was band-checked — so the first physics/scene hit
// won and the object was placed at that offset. The camera's floor band must
// reject an out-of-band hit from the physics and scene sources too, and fall
// through to the real ground.
//
// These two cases are the failure and the legitimate case: a hit far above the
// camera is rejected, a real hit inside the band is still accepted.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

const state = vi.hoisted(() => ({
  physicsHit: null as null | { entityId: string; point: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } },
}));

vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  getEngineScene: () => null,
  getEngineRenderer: () => null,
}));

import { PrefabPlacementSystem } from '@engine/4-runtime/editor/tools/PrefabPlacementSystem';

const CAMERA_HEIGHT = 5;

function makeSystem(): PrefabPlacementSystem {
  const canvas = document.createElement('canvas');
  canvas.id = 'canvas';
  canvas.getBoundingClientRect = () => ({
    width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600, x: 0, y: 0,
    toJSON: () => ({}),
  }) as DOMRect;
  document.body.appendChild(canvas);

  const camera = new THREE.PerspectiveCamera(60, 800 / 600, 0.1, 2000);
  camera.position.set(0, CAMERA_HEIGHT, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);

  const system = new PrefabPlacementSystem({
    selectionSystem: {} as never,
    toolCoordinator: {} as never,
    entityManager: {} as never,
    entityRenderer: {} as never,
    camera,
    scene: undefined,
    enableLogging: false,
  });
  system.setRuntimeServices({
    physicsSystem: {
      raycastFirst: () => state.physicsHit,
    } as never,
  });
  return system;
}

describe('PrefabPlacementSystem placement band', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    state.physicsHit = null;
  });

  it('rejects a stale physics hit far above the camera and falls back to the ground', () => {
    // A leftover collider/mesh still sitting at the play origin's height.
    state.physicsHit = { entityId: 'stale', point: { x: 0, y: 270, z: 0 }, normal: { x: 0, y: 1, z: 0 } };

    const system = makeSystem();
    const hit = system.pickGroundPointFromScreen(400, 300);

    expect(hit).not.toBeNull();
    // The +270 hit must NOT win; the placement lands near the camera's floor.
    expect(hit!.point.y).toBeCloseTo(0, 1);
    expect(hit!.point.y).not.toBeCloseTo(270, 0);
  });

  it('still accepts a real hit that is inside the band', () => {
    // A legitimate slightly-raised platform, within 6 m above the camera.
    state.physicsHit = { entityId: 'platform', point: { x: 0, y: 3, z: 0 }, normal: { x: 0, y: 1, z: 0 } };

    const system = makeSystem();
    const hit = system.pickGroundPointFromScreen(400, 300);

    expect(hit).not.toBeNull();
    expect(hit!.point.y).toBeCloseTo(3, 1);
    expect(hit!.entityId).toBe('platform');
  });
});

describe('PrefabPlacementSystem skybox rejection', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    state.physicsHit = null;
  });

  it('rejects a Skybox-typed mesh as a placement surface (the +270 top)', () => {
    // The skybox is a 12000x400x12000 box at y=70 -> top at y=270. Its mesh is
    // named `entity_<id>` with no `noninteractive` layer, so only the entity
    // TYPE can exclude it; without this the ray hits the top and places +270.
    const system = makeSystem();
    const skybox = new THREE.Mesh(new THREE.BoxGeometry(12000, 400, 12000), new THREE.MeshBasicMaterial());
    skybox.position.set(0, 70, 0);
    skybox.userData.entityType = 'Skybox';

    expect((system as unknown as { isPlacementSurface: (o: THREE.Object3D) => boolean }).isPlacementSurface(skybox)).toBe(false);
  });

  it('still accepts a static level ground mesh', () => {
    const system = makeSystem();
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), new THREE.MeshBasicMaterial());
    ground.userData.isStaticLevelGround = true;

    expect((system as unknown as { isPlacementSurface: (o: THREE.Object3D) => boolean }).isPlacementSurface(ground)).toBe(true);
  });
});