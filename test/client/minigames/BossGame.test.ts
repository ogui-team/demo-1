// @vitest-environment happy-dom
//
// REGRESSION, two failures in one file.
//
// 1. `new FrontierBossControllerSystem(a, b, c, d)` — the constructor takes ONE
//    config object. The four positional ports were also `as any` mocks, so even
//    the shape was a fiction; the constructor read `config.enemies` off the
//    first mock and produced a controller wired to nothing. Type-check member
//    TS2554 fired, webpack does not type-check, and it shipped.
//
// 2. The game carried its own copy of the affix table and the affix roll,
//    commented as a "mirror" of FrontierBossControllerSystem. The copy indexed a
//    3-element array with a SIGNED hash (`hash % 3`), so ~35% of seeds returned
//    `undefined`; the next line, `BOSS_AFFIXES[affix].healthMultiplier`, threw.
//    The owner's roll is unsigned and uses the documented 40/35/25 split. The
//    copy is gone; these tests pin the call sites that used it.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TeardownRegistry } from '@engine/0-foundation/public-api';
import {
  FRONTIER_BOSS_AFFIXES,
  resolveBossPhase,
} from '../../../client/src/2-systems/gameplay/systems/frontier/FrontierBossControllerSystem';
import { BossGame } from '../../../client/src/games/minigames/quadrants/q4/boss/BossGame';
import {
  minigameId,
  type MinigameContext,
  type MinigameInput,
} from '../../../client/src/games/minigames/types';

function makeContext(scene: THREE.Group): { context: MinigameContext; drain: () => void } {
  const teardowns = new TeardownRegistry();
  const context: MinigameContext = {
    id: minigameId('q4_boss'),
    scene,
    camera: null,
    registerTeardown: (target) => teardowns.register(target),
    addEventListener: () => () => {},
    emit: () => {},
  };
  return { context, drain: () => teardowns.dispose() };
}

const IDLE: MinigameInput = { keys: new Set<string>(), pointerDown: false };
const ACTIVE: MinigameInput = {
  keys: new Set<string>(['Space', 'ArrowRight']),
  pointerDown: false,
};

function run(
  game: BossGame,
  ctx: MinigameContext,
  input: MinigameInput,
  frames: number,
  dt = 0.05,
): void {
  for (let i = 0; i < frames; i += 1) game.tick(ctx, dt, input);
}

describe('BossGame', () => {
  it('sets up and runs a full fight loop without throwing', () => {
    const scene = new THREE.Group();
    const { context } = makeContext(scene);
    const game = new BossGame();
    game.setup(context);

    expect(game['bossMaxHealth']).toBeGreaterThan(0);
    expect(game['healthBar']).not.toBeNull();

    run(game, context, ACTIVE, 120);
    expect(Number.isFinite(game['time'])).toBe(true);

    game.teardown(context);
  });

  it('rolls a real affix on respawn instead of the mirrored signed-hash roll', () => {
    const scene = new THREE.Group();
    const { context } = makeContext(scene);
    const game = new BossGame();
    game.setup(context);

    // `_respawnStronger()` increments first, then rolls
    // (bossLevel, bossLevel + 17, 'q4_boss'). Level 3 is one of the seeds the
    // old copy turned into `undefined` — 352 of the first 1000 handles did — and
    // the line right after the roll indexes the affix table with it.
    game['bossLevel'] = 2;
    expect(() => game['_respawnStronger']()).not.toThrow();
    expect(game['bossLevel']).toBe(3);

    expect(Object.keys(FRONTIER_BOSS_AFFIXES)).toContain(game['bossAffix']);
    expect(Number.isFinite(game['bossMaxHealth'])).toBe(true);
    expect(game['bossMaxHealth']).toBeGreaterThan(0);

    game.teardown(context);
  });

  it('caps the phase at the count the thresholds define', () => {
    // The game reads the owner's resolver now, so this pins the shared
    // contract the phase markers are drawn from.
    expect(resolveBossPhase(1)).toBe(0);
    expect(resolveBossPhase(0.6)).toBe(1);
    expect(resolveBossPhase(0.4)).toBe(2);
    expect(resolveBossPhase(0.1)).toBe(3);
  });

  it('releases every owned object on teardown', () => {
    const scene = new THREE.Group();
    const { context, drain } = makeContext(scene);
    const game = new BossGame();
    game.setup(context);
    run(game, context, IDLE, 5);
    expect(scene.children.length).toBeGreaterThan(0);

    game.teardown(context);
    drain();

    expect(scene.children).toHaveLength(0);
    expect(game['healthBar']).toBeNull();
    expect(game['scene']).toBeNull();
  });
});
