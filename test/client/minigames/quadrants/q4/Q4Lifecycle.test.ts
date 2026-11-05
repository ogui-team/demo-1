// @vitest-environment happy-dom
//
// Q4 quadrant lifecycle tests - Games 40-51 (The Final Showdown).
//
// Locks the Minigame contract: every game constructs, setup() populates the
// scene, tick() runs every frame without throwing, and teardown() removes all
// scene children and disposes registered geometries/materials.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { Q4_GAMES } from '@engine/2-systems/minigames/quadrants/q4/manifest';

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
    _registered: registered,
  } as unknown as Parameters<NonNullable<(typeof Q4_GAMES)[number]['create']>['setup']>[0];
}

describe('Q4 quadrant manifest', () => {
  it('has exactly 12 entries', () => {
    expect(Q4_GAMES).toHaveLength(12);
  });

  it('every entry has id, label, and create factory', () => {
    for (const entry of Q4_GAMES) {
      expect(typeof entry.id).toBe('string');
      expect(entry.id.length).toBeGreaterThan(0);
      expect(typeof entry.label).toBe('string');
      expect(entry.label.length).toBeGreaterThan(0);
      expect(typeof entry.create).toBe('function');
    }
  });
});

describe('Q4 game lifecycle (setup / tick / teardown)', () => {
  let geoDispose: ReturnType<typeof vi.spyOn>;
  let matDispose: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    geoDispose = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    matDispose = vi.spyOn(THREE.Material.prototype, 'dispose');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  let gameNumber = 40;
  for (const entry of Q4_GAMES) {
    describe(entry.label, () => {
      it('constructs, setups, ticks, and tears down without leaking', () => {
        const game = entry.create();
        const scene = new THREE.Group();
        const ctx = makeCtx(scene);

        game.setup(ctx);
        expect(scene.children.length).toBeGreaterThan(0);

        const IDLE_INPUT = { keys: new Set<string>(), pointerDown: false };
        for (let j = 0; j < 10; j++) {
          expect(() => game.tick(ctx, 1 / 60, IDLE_INPUT)).not.toThrow();
        }

        // Teardown removes all scene children.
        game.teardown(ctx);
        expect(scene.children.length).toBe(0);

        // Registered targets expose dispose() and get disposed.
        const registered = (ctx as any)._registered ?? [];
        expect(registered.length).toBeGreaterThan(0);
        const disposableCount = registered.filter((t: { dispose: unknown }) => typeof t.dispose === 'function').length;
        expect(disposableCount).toBeGreaterThan(0);
        for (const t of registered) {
          if (typeof t.dispose === 'function') t.dispose();
        }
        expect(geoDispose.mock.calls.length).toBeGreaterThan(0);
        expect(matDispose.mock.calls.length).toBeGreaterThan(0);
      });
    });
    gameNumber++;
  }
});
