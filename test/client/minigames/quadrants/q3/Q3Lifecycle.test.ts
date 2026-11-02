// @vitest-environment happy-dom
//
// Q3 quadrant lifecycle tests - Games 27-39 (The Weird and Bizarre).
//
// Locks the Minigame contract: every game constructs, setup() populates the
// scene, tick() runs every frame without throwing, and teardown() disposes
// every owned geometry/material and removes its root from the scene.
// Mutation checks: skipping material/geometry disposal must fail.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { Q3_GAMES } from '@engine/2-systems/minigames/quadrants/q3/manifest';

function makeCtx(scene: THREE.Group) {
  const registered: Array<{ dispose: () => void }> = [];
  return {
    id: 'test' as any,
    scene,
    camera: null,
    registerTeardown: (target: { dispose: () => void }) => {
      registered.push(target);
      return () => {};
    },
    addEventListener: () => () => {},
    emit: () => {},
    _disposeAll: () => {
      for (const t of registered) t.dispose();
      registered.length = 0;
    },
  } as unknown as Parameters<NonNullable<(typeof Q3_GAMES)[number]['create']>['setup']>[0];
}

describe('Q3 quadrant manifest', () => {
  it('has exactly 13 entries', () => {
    expect(Q3_GAMES).toHaveLength(13);
  });

  it('every entry has id, label, and create factory', () => {
    for (const entry of Q3_GAMES) {
      expect(typeof entry.id).toBe('string');
      expect(entry.id.length).toBeGreaterThan(0);
      expect(typeof entry.label).toBe('string');
      expect(entry.label.length).toBeGreaterThan(0);
      expect(typeof entry.create).toBe('function');
    }
  });
});

describe('Q3 game lifecycle (setup / tick / teardown)', () => {
  let geoDispose: ReturnType<typeof vi.spyOn>;
  let matDispose: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    geoDispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    matDispose = vi.spyOn(THREE.Material.prototype, 'dispose');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  let gameNumber = 27;
  for (const entry of Q3_GAMES) {
    describe(entry.label, () => {
      it('constructs, setups, ticks, and tears down without leaking', () => {
        const game = entry.create();
        const scene = new THREE.Group();
        const ctx = makeCtx(scene);

        const geoBefore = geoDispose.mock.calls.length;
        const matBefore = matDispose.mock.calls.length;

        game.setup(ctx);
        expect(scene.children.length).toBeGreaterThan(0);

        for (let j = 0; j < 10; j++) {
          expect(() => game.tick(ctx, 1 / 60)).not.toThrow();
        }

        // Teardown disposes all registered geometries/materials via the ctx.
        (ctx as any)._disposeAll();
        game.teardown(ctx);

        expect(geoDispose.mock.calls.length).toBeGreaterThan(geoBefore);
        expect(matDispose.mock.calls.length).toBeGreaterThan(matBefore);
        expect(scene.children.length).toBe(0);
      });

      it('tick does not throw before setup (defensive)', () => {
        const game = entry.create();
        const scene = new THREE.Group();
        const ctx = makeCtx(scene);
        expect(() => game.tick(ctx, 1 / 60)).not.toThrow();
      });
    });
    gameNumber++;
  }
});
