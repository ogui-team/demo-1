// @vitest-environment happy-dom
//
// The games build three.js geometry and the Cheetahmen binds key listeners through
// the harness context, so this suite needs a DOM for the same reason
// `MinigameRegistry.test.ts` does.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ALL_ACTION_52_GAMES,
  ALL_ACTION_52_GAME_IDS,
  MINIGAME_QUADRANTS,
  createAction52Registry,
} from '@engine/games/minigames/ALL_ACTION_52_GAMES';
import { MinigameHarness } from '@engine/games/minigames/MinigameHarness';
import { installAudioContextStub } from './audioContextStub';

// The games construct an AudioEngine (the audio wiring); happy-dom has no
// Web Audio, so the stub must be installed before any game is constructed.
installAudioContextStub();

describe('the 53-game catalogue', () => {
  it('holds 53 games with 53 unique ids', () => {
    expect(ALL_ACTION_52_GAMES).toHaveLength(53);
    expect(ALL_ACTION_52_GAME_IDS).toHaveLength(53);
    expect(new Set(ALL_ACTION_52_GAME_IDS).size).toBe(53);
  });

  it('keeps each quadrant\u2019s ids inside that quadrant', () => {
    // Two owners of one mapping: the manifests said q2_/q3_ while every Q2 and Q3
    // instance said q1_. Both lists were internally plausible, so nothing failed
    // until something resolved an id. This asserts the two halves agree.
    for (const quadrant of MINIGAME_QUADRANTS) {
      if (quadrant.key === 'flagship') continue;
      for (const game of quadrant.games) {
        expect(game.id.startsWith(`${quadrant.key}_`), game.id).toBe(true);
      }
    }
  });

  it('creates an instance whose own id is the id it is registered under', () => {
    // THE REGRESSION THIS PINS. 26 games (all of Q2 + Q3) were authored with a
    // `q1_` prefix, so a registry lookup by the manifest id threw "Unknown
    // minigame id" for half the catalogue — and the old menu, which used its own
    // hand-written list, could not have noticed either.
    for (const entry of ALL_ACTION_52_GAMES) {
      expect(entry.create().id, entry.id).toBe(entry.id);
    }
  });

  it('gives every game a non-empty, unique player-facing label', () => {
    const labels = ALL_ACTION_52_GAMES.map((entry) => entry.label);
    for (const [index, label] of labels.entries()) {
      expect(label.trim().length, ALL_ACTION_52_GAME_IDS[index]).toBeGreaterThan(0);
    }
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('registers every catalogue id in one registry', () => {
    const registry = createAction52Registry();
    expect(registry.size).toBe(53);
    for (const id of ALL_ACTION_52_GAME_IDS) {
      expect(registry.has(id), id).toBe(true);
      expect(registry.create(id).id).toBe(id);
    }
  });

  it('sets up, ticks and disposes every game, leaving its container empty', () => {
    // Disposal ownership: the harness owns the group, the game owns what it adds
    // to it. A game that leaks a mesh across the 53 swaps is invisible until the
    // player has played enough of them.
    for (const entry of ALL_ACTION_52_GAMES) {
      const group = new THREE.Group();
      const harness = new MinigameHarness(createAction52Registry(), group);

      harness.switchTo(entry.id);
      expect(harness.getActiveId(), entry.id).toBe(entry.id);
      expect(group.children.length, entry.id).toBeGreaterThan(0);

      harness.tick(1 / 60);
      harness.dispose();

      expect(group.children.length, entry.id).toBe(0);
      expect(harness.getActiveId()).toBeNull();
    }
  });

  it('drives every game with movement and fire held down, still leaving the container empty', () => {
    // The idle sweep above never reaches a game's ACTION paths: Star Evil only
    // acquires from its ObjectPool while Space is held, and a wired feature
    // that only runs when the player presses something is exactly the
    // "constructed ≠ wired ≠ ticked" gap. Held keys + pointer for 120 frames
    // (2 s — long enough for a shot to cross the field and be culled by
    // lifetime), then dispose.
    //
    // Deliberately asserts ONLY the deterministic outcome. Asteroid layout is
    // random per run, so "a shot hit something" would be flaky; whether a shot
    // culls at the far plane or on impact, release runs either way.
    const held = ['ArrowRight', 'KeyD', 'Space', 'KeyW'];
    const down = (code: string): void => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true }));
    };
    const up = (code: string): void => {
      window.dispatchEvent(new KeyboardEvent('keyup', { code, key: code, bubbles: true, cancelable: true }));
    };

    try {
      for (const entry of ALL_ACTION_52_GAMES) {
        const group = new THREE.Group();
        const harness = new MinigameHarness(createAction52Registry(), group);
        harness.switchTo(entry.id);
        for (const code of held) down(code);
        window.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }));

        for (let frame = 0; frame < 120; frame++) harness.tick(1 / 60);

        for (const code of held) up(code);
        window.dispatchEvent(new MouseEvent('pointerup', { button: 0, bubbles: true }));
        harness.dispose();

        expect(group.children.length, `${entry.id} leaked a node while input was held`).toBe(0);
        expect(harness.getActiveId()).toBeNull();
      }
    } finally {
      for (const code of held) up(code);
      window.dispatchEvent(new MouseEvent('pointerup', { button: 0, bubbles: true }));
    }
  });
});
