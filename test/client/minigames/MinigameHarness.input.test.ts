// @vitest-environment happy-dom
//
// The harness binds real window listeners, so this file needs a DOM.
//
// WHAT THIS SUITE PINS: all 52 games declare a third `tick` parameter
// (`input`) and every one of them reads it — the shape is
// `const keys = input?.keys ?? new Set<string>()`, which resolves to a
// PERMANENTLY EMPTY set when nothing supplies it. The harness called
// `tick(ctx, dt)`, so for the whole life of the catalogue that `??` fallback
// was the only branch ever taken: the games animated, the keys did nothing, and
// there was no error and no missing-closure warning anywhere. A key that is
// never matched looks exactly like a key the player is not pressing.
//
// So the tests below are not "does the listener fire". They assert the value
// arrives at the game's own read of it.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { MinigameHarness } from '@engine/games/minigames/MinigameHarness';
import { MinigameRegistry } from '@engine/games/minigames/MinigameRegistry';
import { createAction52Registry } from '@engine/games/minigames/ALL_ACTION_52_GAMES';
import { minigameId, type Minigame, type MinigameContext, type MinigameId, type MinigameInput } from '@engine/games/minigames/types';

const FIRST = minigameId('test_first');
const SECOND = minigameId('test_second');

/**
 * A game that records the input it was handed on every tick.
 *
 * `input` is declared OPTIONAL deliberately: that is how all 52 shipped games
 * declare it, and it is what let the missing argument hide.
 */
class RecorderGame implements Minigame {
  readonly id: MinigameId;
  readonly seen: Array<MinigameInput | undefined> = [];

  constructor(id: MinigameId) {
    this.id = id;
  }

  setup(_ctx: MinigameContext): void {}

  getScore(): number {
    return 0;
  }

  tick(_ctx: MinigameContext, _dt: number, input?: MinigameInput): void {
    this.seen.push(input);
  }

  teardown(_ctx: MinigameContext): void {}
}

function harnessWithRecorder(): { harness: MinigameHarness; make: () => RecorderGame } {
  const registry = new MinigameRegistry();
  let last: RecorderGame | null = null;
  const factory = () => {
    last = new RecorderGame(FIRST);
    return last;
  };
  registry.register(FIRST, factory);
  registry.register(SECOND, () => new RecorderGame(SECOND));
  return {
    harness: new MinigameHarness(registry, new THREE.Group()),
    make: () => last as unknown as RecorderGame,
  };
}

const key = (type: 'keydown' | 'keyup', code: string, k = code): KeyboardEvent => {
  const event = new KeyboardEvent(type, { code, key: k, bubbles: true, cancelable: true });
  window.dispatchEvent(event);
  return event;
};

const pointer = (type: 'pointerdown' | 'pointerup' | 'pointercancel', button = 0): PointerEvent => {
  const event = new MouseEvent(type, { button, bubbles: true, cancelable: true }) as unknown as PointerEvent;
  window.dispatchEvent(event);
  return event;
};

let harness: MinigameHarness | null = null;

afterEach(() => {
  harness?.dispose();
  harness = null;
  vi.restoreAllMocks();
});

describe('MinigameHarness input — the snapshot reaches the game', () => {
  it('hands a defined input to every tick, never undefined', () => {
    const withGame = harnessWithRecorder();
    harness = withGame.harness;
    harness.switchTo(FIRST);
    const game = withGame.make();

    harness.tick(1 / 60);
    harness.tick(1 / 60);
    harness.tick(1 / 60);

    expect(game.seen.length).toBe(3);
    // THE BUG THIS PINS: the harness called `tick(ctx, dt)`, so this array was
    // `[undefined, undefined, undefined]` and every game's `??` fallback won.
    for (const input of game.seen) expect(input).toBeDefined();
  });

  it('lets a held key be read by the game on the very next tick', () => {
    const withGame = harnessWithRecorder();
    harness = withGame.harness;
    harness.switchTo(FIRST);
    const game = withGame.make();

    key('keydown', 'ArrowRight');
    harness.tick(1 / 60);

    const input = game.seen.at(-1)!;
    expect(input.keys.has('ArrowRight')).toBe(true);

    key('keyup', 'ArrowRight');
    harness.tick(1 / 60);
    expect(game.seen.at(-1)!.keys.has('ArrowRight')).toBe(false);
  });

  it('records both spellings of one physical key', () => {
    // The 52 games are not consistent: `Space` and `KeyA` exist only as
    // `KeyboardEvent.code`, `ArrowLeft` exists as both, and several files test
    // `'a'`/`'w'` as `event.key`. One convention would leave half the
    // catalogue deaf, and the deafness is invisible.
    const withGame = harnessWithRecorder();
    harness = withGame.harness;
    harness.switchTo(FIRST);
    const game = withGame.make();

    key('keydown', 'KeyA', 'a');
    harness.tick(1 / 60);
    const held = game.seen.at(-1)!.keys;
    expect(held.has('KeyA')).toBe(true);
    expect(held.has('a')).toBe(true);

    // ...and the upper-case form, which is what `event.key` is while shift is
    // down. A game testing `'A'` would otherwise stop working the moment the
    // player held shift for any reason.
    key('keydown', 'KeyW', 'W');
    harness.tick(1 / 60);
    const upper = game.seen.at(-1)!.keys;
    expect(upper.has('W')).toBe(true);
    expect(upper.has('w')).toBe(true);
  });

  it('removes every spelling on keyup, so the set cannot grow without bound', () => {
    const withGame = harnessWithRecorder();
    harness = withGame.harness;
    harness.switchTo(FIRST);
    const game = withGame.make();

    key('keydown', 'KeyA', 'a');
    harness.tick(1 / 60);
    expect(game.seen.at(-1)!.keys.size).toBeGreaterThan(0);

    key('keyup', 'KeyA', 'a');
    harness.tick(1 / 60);
    // Not "the code is gone" — EVERY spelling has to go, or a game testing
    // `'a'` keeps the key down for the rest of the session.
    expect([...game.seen.at(-1)!.keys]).toEqual([]);
  });

  it('keeps a held key held across frames, because the snapshot is not consumed', () => {
    const withGame = harnessWithRecorder();
    harness = withGame.harness;
    harness.switchTo(FIRST);
    const game = withGame.make();

    key('keydown', 'ArrowUp');
    for (let frame = 0; frame < 30; frame++) harness.tick(1 / 60);

    for (const input of game.seen) expect(input!.keys.has('ArrowUp')).toBe(true);
  });

  it('drives a real shipped game from the real catalogue', () => {
    // The leaf of the chain: not a fake game, not a fake registry. Jupiter Scope
    // moves its scope right at 6 units/second while ArrowRight is held, so ten
    // frames at 1/60 must move something right by about one unit.
    harness = new MinigameHarness(createAction52Registry(), new THREE.Group());
    harness.switchTo(minigameId('q1_jupiter_scope'));

    const before = new Map<THREE.Object3D, number>();
    harness.getScene().traverse((object) => {
      if (object !== harness!.getScene()) before.set(object, object.position.x);
    });

    key('keydown', 'ArrowRight');
    for (let frame = 0; frame < 10; frame++) harness.tick(1 / 60);
    key('keyup', 'ArrowRight');

    let movedRight = 0;
    harness.getScene().traverse((object) => {
      const start = before.get(object);
      if (start !== undefined && object.position.x > start + 0.3) movedRight++;
    });

    // With the missing argument this is 0: the game ticks, the planets spin, and
    // the scope never moves because `keys` is an empty fallback set.
    expect(movedRight).toBeGreaterThan(0);
  });
});

describe('MinigameHarness input — the snapshot is emptied when it must be', () => {
  it('clears held keys when switching games, so a stale key cannot reach the next one', () => {
    const withGame = harnessWithRecorder();
    harness = withGame.harness;
    harness.switchTo(FIRST);

    key('keydown', 'ArrowLeft');
    harness.tick(1 / 60);
    expect(harness.getDiagnostics().heldKeyCount).toBeGreaterThan(0);

    harness.switchTo(SECOND);
    // The player let go while the swap was in flight: no keyup for a key the
    // harness stopped listening to. Left in place, the next game starts with a
    // direction already held and the player never pressed anything.
    expect(harness.getDiagnostics().heldKeyCount).toBe(0);

    harness.tick(1 / 60);
    expect(harness.getDiagnostics().heldKeyCount).toBe(0);
  });

  it('clears held keys when the window loses focus', () => {
    const withGame = harnessWithRecorder();
    harness = withGame.harness;
    harness.switchTo(FIRST);

    key('keydown', 'KeyW');
    expect(harness.getDiagnostics().heldKeyCount).toBeGreaterThan(0);

    // A window that loses focus never delivers the keyup for a key the player
    // was holding. That key stays down for every following frame, and the only
    // symptom is a character that will not stop walking.
    window.dispatchEvent(new Event('blur'));
    expect(harness.getDiagnostics().heldKeyCount).toBe(0);
  });

  it('binds no listener until a game is active, and unbinds on dispose', () => {
    const withGame = harnessWithRecorder();
    harness = withGame.harness;

    // Nothing active: the menu is not listening for keys, so a stray press does
    // not accumulate in a set nobody will read.
    expect(harness.getDiagnostics().inputAttached).toBe(false);
    key('keydown', 'KeyE');
    expect(harness.getDiagnostics().heldKeyCount).toBe(0);

    harness.switchTo(FIRST);
    expect(harness.getDiagnostics().inputAttached).toBe(true);

    key('keydown', 'KeyE');
    expect(harness.getDiagnostics().heldKeyCount).toBeGreaterThan(0);

    harness.dispose();
    expect(harness.getDiagnostics().inputAttached).toBe(false);
    expect(harness.getDiagnostics().heldKeyCount).toBe(0);

    // ...and the listener really is gone, not just flagged off.
    key('keydown', 'KeyE');
    expect(harness.getDiagnostics().heldKeyCount).toBe(0);
  });
});

describe('MinigameHarness input — the pointer', () => {
  it('tracks the primary button and ignores the others', () => {
    const withGame = harnessWithRecorder();
    harness = withGame.harness;
    harness.switchTo(FIRST);
    const game = withGame.make();

    pointer('pointerdown', 0);
    harness.tick(1 / 60);
    expect(game.seen.at(-1)!.pointerDown).toBe(true);

    pointer('pointerup', 0);
    harness.tick(1 / 60);
    expect(game.seen.at(-1)!.pointerDown).toBe(false);

    // Right-click opens the browser's context menu over the canvas; treating it
    // as "fire" would make every game fire when the player opens it.
    pointer('pointerdown', 2);
    harness.tick(1 / 60);
    expect(game.seen.at(-1)!.pointerDown).toBe(false);
  });

  it('releases the pointer on pointercancel', () => {
    const withGame = harnessWithRecorder();
    harness = withGame.harness;
    harness.switchTo(FIRST);
    const game = withGame.make();

    pointer('pointerdown', 0);
    harness.tick(1 / 60);
    expect(game.seen.at(-1)!.pointerDown).toBe(true);

    // A cancelled pointer (the OS took it, the tab was backgrounded) never
    // delivers a pointerup, so the button would read as held forever.
    pointer('pointercancel', 0);
    harness.tick(1 / 60);
    expect(game.seen.at(-1)!.pointerDown).toBe(false);
  });
});
