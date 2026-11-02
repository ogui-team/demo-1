// @vitest-environment happy-dom
/**
 * test/client/minigames/EngineFeatureWiring.test.ts
 *
 * Runtime proof for the WAVE-1 wires — the half the static coverage scan
 * cannot see.
 *
 * `EngineFeatureCoverage.test.ts` proves each wired game IMPORTS its module.
 * An import proves nothing about usage: a file can import `ObjectPool` and
 * still call `new Mesh()` per shot, and every test in the tree stays green.
 * That is the PlayerIdAuthority shape — a guard that cannot fail because the
 * capability it names is gone.
 *
 * So each wire gets one assertion that only passes when the module is
 * actually DRIVEN, plus the disposal assertion the catalogue sweep already
 * makes for all 52 games.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { StarEvilGame } from '@engine/2-systems/minigames/quadrants/q1/star-evil/StarEvilGame';
import { FireBreathersGame } from '@engine/2-systems/minigames/quadrants/q1/fire-breathers/FireBreathersGame';
import { IlluminatorGame } from '@engine/2-systems/minigames/quadrants/q1/illuminator/IlluminatorGame';
import { ThrustersGame } from '@engine/2-systems/minigames/quadrants/q1/thrusters/ThrustersGame';
import { VFXMaker } from '@engine/2-systems/gameplay/systems/rendering/VFXMaker';
import { ACCENT_LIGHT_CAP } from '@engine/2-systems/render/AccentLightPool';
import { TraumaShake } from '@engine/2-systems/gameplay/systems/feel/TraumaShake';
import { minigameId, type MinigameContext } from '@engine/2-systems/minigames/types';

interface TestContext extends MinigameContext {
  readonly _teardowns: unknown[];
}

function makeContext(scene: THREE.Group, id: string): TestContext {
  const teardowns: unknown[] = [];
  return {
    id: minigameId(id),
    scene,
    camera: null,
    registerTeardown(target: unknown): () => void {
      teardowns.push(target);
      return () => {};
    },
    addEventListener<K extends keyof WindowEventMap>(
      _type: K,
      _listener: (this: Window, ev: WindowEventMap[K]) => unknown,
    ): () => void {
      return () => {};
    },
    emit: () => {},
    _teardowns: teardowns,
  } as unknown as TestContext;
}

/**
 * Pin `Engine.random.next()` to 0.5 for the whole file.
 *
 * Every minigame places its props with `(Engine.random.next() - 0.5) * span`,
 * so 0.5 puts every one of them at the centre of its span — Star Evil's
 * asteroids all at z = 0, Fire Breathers' targets all at z = 0. The layout a
 * hit test depends on then cannot move between runs. Without this the suite
 * would be at the mercy of `Math.random()` (no engine is running in tests, so
 * the global proxy falls through to it) and would flake exactly like a
 * "chance of a hit" assertion.
 */
beforeEach(() => {
  (globalThis as any).__ENGINE_PROXY__ = { random: { next: () => 0.5 } };
});

afterEach(() => {
  delete (globalThis as any).__ENGINE_PROXY__;
  vi.restoreAllMocks();
});

describe('wave-1 wiring — driven, not merely imported', () => {
  it('Star Evil: shots come from the ObjectPool, recycled instead of allocated', () => {
    const game = new StarEvilGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene, 'q1_star_evil');
    game.setup(ctx);

    const setupRegistrations = ctx._teardowns.length;

    // A shot is a 0.1-radius sphere; the ship is a cone/model and the
    // asteroids are rocks or icosahedra, so this filter cannot match them.
    const isShot = (o: THREE.Object3D): o is THREE.Mesh =>
      o instanceof THREE.Mesh
      && o.geometry instanceof THREE.SphereGeometry
      && o.geometry.parameters.radius === 0.1;

    const identities = new Set<THREE.Object3D>();
    // 3 s at a 0.12 s fire cadence ≈ 22 shots. A per-shot allocator shows ~22
    // distinct meshes; the pool recycles what the lifetime cull returns, so
    // only the concurrent in-flight set (~9, lifetime 1.1 s) ever exists.
    const FRAMES = 180;
    for (let frame = 0; frame < FRAMES; frame++) {
      game.tick(ctx, 1 / 60, { keys: new Set(['Space']), pointerDown: false });
      for (const child of scene.children) if (isShot(child)) identities.add(child);
    }

    expect(
      identities.size,
      'distinct shot meshes over ~22 shots — a fresh Mesh per shot means this '
      + 'climbs to ~22, a pool keeps it at the in-flight set',
    ).toBeLessThanOrEqual(16);

    expect(
      ctx._teardowns.length,
      'teardowns registered while firing: the pool registers its shared '
      + 'geometry/material once in setup, never per shot',
    ).toBe(setupRegistrations);

    game.teardown(ctx);
    expect(scene.children.length, 'container empty after teardown').toBe(0);
  });

  it('Fire Breathers: hits are VFXMaker preset emitters, and VFXMaker is ticked', () => {
    const trigger = vi.spyOn(VFXMaker.prototype, 'triggerPreset');
    const update = vi.spyOn(VFXMaker.prototype, 'update');

    const game = new FireBreathersGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene, 'q1_fire_breathers');
    game.setup(ctx);

    // The breath toggles every 0.15 s while Space is held, which would leave
    // it off half the time — so hold Space only until the first toggle has
    // fired it ON, then release: it stays on for the rest of the run. KeyD
    // then walks the dragon across the target line at x = 3 with the cone lit.
    for (let frame = 0; frame < 600; frame++) {
      const keys = new Set<string>(['KeyD']);
      if (frame < 12) keys.add('Space');
      game.tick(ctx, 1 / 60, { keys, pointerDown: false });
    }

    expect(
      trigger.mock.calls.map((call) => call[1]),
      'a hit must go through VFXMaker.triggerPreset — the pre-wire '
      + 'implementation used the minigame-local spawnBurst helper instead',
    ).toContain('fireballImpactBurst');

    expect(update.mock.calls.length, 'VFXMaker.update must run every tick').toBeGreaterThanOrEqual(600);

    game.teardown(ctx);
    expect(scene.children.length, 'container empty after teardown').toBe(0);
  });

  it('Illuminator: revealed orbs compete for the pool\'s four real point lights', () => {
    const game = new IlluminatorGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene, 'q1_illuminator');
    game.setup(ctx);

    const pointLights = (): THREE.PointLight[] =>
      scene.children.filter((child): child is THREE.PointLight => child instanceof THREE.PointLight);

    // Pinned random puts the player light and all ten orbs at the origin, so
    // every orb is inside the reveal radius: 11 candidates compete for the
    // cap. One light per orb would be 11; no pool at all would be 0.
    for (let frame = 0; frame < 30; frame++) {
      game.tick(ctx, 1 / 60, { keys: new Set<string>(), pointerDown: false });
    }

    expect(
      pointLights().length,
      'promoted lights — the pool caps at ACCENT_LIGHT_CAP regardless of how '
      + 'many candidates compete, and an unwired game promotes none',
    ).toBe(ACCENT_LIGHT_CAP);

    game.teardown(ctx);
    expect(pointLights().length, 'the pool disposes every light it promoted').toBe(0);
    expect(scene.children.length, 'container empty after teardown').toBe(0);
  });

  it('Thrusters: a ring pass reports an impact, and the shake is ticked and destroyed', () => {
    const impact = vi.spyOn(TraumaShake.prototype, 'onImpactMagnitude');
    const update = vi.spyOn(TraumaShake.prototype, 'update');
    const destroy = vi.spyOn(TraumaShake.prototype, 'destroy');

    const game = new ThrustersGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene, 'q1_thrusters');
    game.setup(ctx);

    // No keys: the ship holds the origin, and the pinned random puts every
    // ring — and every respawn after a pass — at (0, 2, 0), inside the ship's
    // bounding box, so passes fire on the early frames of every run.
    for (let frame = 0; frame < 60; frame++) {
      game.tick(ctx, 1 / 60, { keys: new Set<string>(), pointerDown: false });
    }

    expect(
      impact.mock.calls.length,
      'a ring pass must report the impact to TraumaShake — the pre-wire ' +
        'implementation spawned a particle burst and left the camera still',
    ).toBeGreaterThan(0);
    expect(
      impact.mock.calls[0]?.[0],
      'the reported magnitude must clear the module’s minimumImpactMagnitude ' +
        'gate, or the module silently drops every hit',
    ).toBeGreaterThanOrEqual(0.15);

    expect(
      update.mock.calls.length,
      'TraumaShake.update must run every tick so trauma decays and the ' +
        'camera channel is released once it reaches zero',
    ).toBeGreaterThanOrEqual(60);

    game.teardown(ctx);
    expect(
      destroy.mock.calls.length,
      'teardown must destroy the shake, releasing its camera channels',
    ).toBe(1);
    expect(scene.children.length, 'container empty after teardown').toBe(0);
  });
});
