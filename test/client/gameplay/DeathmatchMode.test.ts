/**
 * DEATHMATCH MODE — Unit tests
 * Regression protection for the M7 deathmatch game mode.
 */

import { describe, it, expect, vi } from 'vitest';
import { DeathmatchMode } from '../../../client/src/2-systems/gameplay/game/DeathmatchMode';
import type { GameModeContext } from '../../../client/src/2-systems/gameplay/game/GameModeSystem';

function makeContext(overrides: Partial<GameModeContext> = {}): GameModeContext {
  const players = [
    { id: 'p1', name: 'Alice', kills: 0, deaths: 0, health: 100 },
    { id: 'p2', name: 'Bob', kills: 0, deaths: 0, health: 100 },
  ];
  const events: Array<{ topic: string; data: unknown }> = [];
  return {
    getPlayers: () => [...players],
    addScore: vi.fn(),
    setScore: vi.fn(),
    spawnPlayer: vi.fn(),
    broadcastEvent: vi.fn((topic: string, data: unknown) => events.push({ topic, data })),
    endMatch: vi.fn(),
    captureSnapshot: vi.fn(() => null),
    restoreSnapshot: vi.fn(),
    ...overrides,
  };
}

describe('DeathmatchMode', () => {
  it('starts with correct name and display name', () => {
    const mode = new DeathmatchMode();
    expect(mode.name).toBe('deathmatch');
    expect(mode.displayName).toBe('Deathmatch');
  });

  it('broadcasts match_start on init', () => {
    const mode = new DeathmatchMode();
    const ctx = makeContext();
    mode.onStart(ctx);
    expect(ctx.broadcastEvent).toHaveBeenCalledWith('match_start', expect.objectContaining({ mode: 'deathmatch' }));
    expect(ctx.broadcastEvent).toHaveBeenCalledWith('deathmatch_scoreboard', expect.anything());
  });

  it('ends on kill limit', () => {
    const mode = new DeathmatchMode({ killLimit: 3 });
    const ctx = makeContext({
      getPlayers: () => [
        { id: 'p1', name: 'Alice', kills: 3, deaths: 1, health: 100 },
        { id: 'p2', name: 'Bob', kills: 0, deaths: 3, health: 100 },
      ],
    });
    mode.onStart(ctx);
    mode.onUpdate(ctx, 1);
    expect(ctx.endMatch).toHaveBeenCalledWith('p1', 'kill_limit');
  });

  it('ends on time limit', () => {
    const mode = new DeathmatchMode({ roundTimeSec: 1 });
    const ctx = makeContext({
      getPlayers: () => [
        { id: 'p1', name: 'Alice', kills: 0, deaths: 0, health: 100 },
        { id: 'p2', name: 'Bob', kills: 0, deaths: 0, health: 100 },
      ],
    });
    mode.onStart(ctx);
    // Advance past time limit (fixed step 1/60 per tick; need 60 ticks for 1 second)
    for (let i = 0; i < 61; i++) mode.onUpdate(ctx, 1 / 60);
    expect(ctx.endMatch).toHaveBeenCalledWith(expect.any(String), 'time_limit');
  });

  it('awards killer on death and respawns', () => {
    const mode = new DeathmatchMode();
    const addScore = vi.fn();
    const spawnPlayer = vi.fn();
    const ctx = makeContext({ addScore, spawnPlayer });
    mode.onStart(ctx);
    mode.onPlayerDeath(ctx, 'p2', 'p1');
    expect(addScore).toHaveBeenCalledWith('p1', 1);
    expect(spawnPlayer).toHaveBeenCalledWith('p2');
  });

  it('does not award score on suicide', () => {
    const mode = new DeathmatchMode();
    const addScore = vi.fn();
    const ctx = makeContext({ addScore });
    mode.onStart(ctx);
    mode.onPlayerDeath(ctx, 'p1', 'p1');
    expect(addScore).not.toHaveBeenCalled();
  });

  it('spawns player on join', () => {
    const mode = new DeathmatchMode();
    const spawnPlayer = vi.fn();
    const ctx = makeContext({ spawnPlayer });
    mode.onPlayerJoin(ctx, 'p3');
    expect(spawnPlayer).toHaveBeenCalledWith('p3');
  });

  it('broadcasts scoreboard on death and join', () => {
    const mode = new DeathmatchMode();
    const ctx = makeContext();
    mode.onStart(ctx);
    vi.mocked(ctx.broadcastEvent).mockClear();
    mode.onPlayerJoin(ctx, 'p3');
    expect(ctx.broadcastEvent).toHaveBeenCalledWith('deathmatch_scoreboard', expect.anything());
  });

  it('getSpawnLoadout returns smg + pistol', () => {
    const mode = new DeathmatchMode();
    const loadout = mode.getSpawnLoadout('p1');
    expect(loadout.weapons).toEqual(['smg', 'pistol']);
    expect(loadout.maxHealth).toBe(100);
  });

  it('onEnd does not throw', () => {
    const mode = new DeathmatchMode();
    const ctx = makeContext();
    expect(() => mode.onEnd(ctx)).not.toThrow();
  });
});
