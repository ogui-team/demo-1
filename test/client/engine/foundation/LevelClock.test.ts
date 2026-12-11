// @vitest-environment happy-dom
//
// LevelClock imports the GameLoop module (its tick source), which touches
// rAF/performance APIs, so this file needs the browser environment — same
// empirical marker as GameLoop.fixedStep.test.ts.

import { afterEach, describe, expect, it } from 'vitest';

import { gameBus } from '../../../../client/src/1-kernel/core/public-api';
import {
  LevelClock,
  installLevelClock,
  levelClock,
  uninstallLevelClock,
} from '../../../../client/src/4-runtime/runtime/foundation/LevelClock';
import { MAX_FRAME_DELTA_SECONDS } from '../../../../client/src/4-runtime/runtime/foundation/GameLoop';

describe('LevelClock', () => {
  afterEach(() => {
    uninstallLevelClock();
    levelClock.reset();
  });

  it('stays at zero through loading, advances only while running, freezes on pause', () => {
    const clock = new LevelClock();

    // Loading: 3 s of frames arrive before the level mounts. Nothing counts.
    clock.reset();
    for (let i = 0; i < 180; i += 1) clock.tick(1 / 60);
    expect(clock.getElapsedSeconds()).toBe(0);
    expect(clock.isRunning()).toBe(false);

    // WORLD_READY: the level mounts and time starts.
    clock.start();
    for (let i = 0; i < 60; i += 1) clock.tick(1 / 60);
    expect(clock.getElapsedSeconds()).toBeCloseTo(1, 9);

    // Pause (disconnect): 5 s of attempted ticks change nothing, and the
    // elapsed second is RETAINED, not zeroed.
    clock.pause();
    for (let i = 0; i < 300; i += 1) clock.tick(1 / 60);
    expect(clock.getElapsedSeconds()).toBeCloseTo(1, 9);

    // Resume continues from where it froze.
    clock.resume();
    for (let i = 0; i < 120; i += 1) clock.tick(1 / 60);
    expect(clock.getElapsedSeconds()).toBeCloseTo(3, 9);
  });

  it('clamps a tab-switch burst to a single frame delta', () => {
    const clock = new LevelClock();
    clock.start();

    // One 10-second tick (the whole hidden span handed over at once) may
    // advance level time by at most one clamped frame.
    clock.tick(10);
    expect(clock.getElapsedSeconds()).toBe(MAX_FRAME_DELTA_SECONDS);

    // Negative and non-finite inputs advance nothing.
    clock.tick(-5);
    clock.tick(Number.NaN);
    clock.tick(Number.POSITIVE_INFINITY);
    expect(clock.getElapsedSeconds()).toBe(MAX_FRAME_DELTA_SECONDS);
  });

  it('reset zeroes and stops, for explicit level enter / restart only', () => {
    const clock = new LevelClock();
    clock.start();
    clock.tick(0.05);
    clock.reset();
    expect(clock.getElapsedSeconds()).toBe(0);
    expect(clock.isRunning()).toBe(false);
  });

  it('disconnect pauses the installed singleton clock', () => {
    installLevelClock();
    levelClock.reset();
    levelClock.start();
    levelClock.tick(0.05);
    expect(levelClock.isRunning()).toBe(true);

    gameBus.emit('networkLifecycle', { source: 'test', state: 'disconnected' });
    expect(levelClock.isRunning()).toBe(false);
    expect(levelClock.getElapsedSeconds()).toBeCloseTo(MAX_FRAME_DELTA_SECONDS, 9);

    // A reconnect alone does not resume it — the level-mount path decides.
    gameBus.emit('networkLifecycle', { source: 'test', state: 'connected' });
    expect(levelClock.isRunning()).toBe(false);
  });
});
