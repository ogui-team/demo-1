// G3 — seeded spawn variation, risk modifiers, run tracker, leaderboards.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../server/src/collision/CollisionAuthoritySystem', () => ({
  CollisionAuthoritySystem: class {
    mapId: string
    sessionId: string
    constructor(mapId: string, sessionId: string) { this.mapId = mapId; this.sessionId = sessionId }
    getHandshake() { return { version: 1, checksum: 'mock-checksum' } }
    getStaticLayout() { return { boxes: [] } }
    getStaticBoxCount() { return 0 }
    raycast() { return null }
    upsertDynamicCollider() { return undefined }
    removeDynamicCollider() { return undefined }
    clearDynamicColliders() { return undefined }
    captureCollisionHistoryFrame(tick: number, timestamp: number) { return { tick, timestamp, dynamicBoxes: [] } }
    isPositionValid() { return true }
    getDiagnostics() { return { status: 'ok' } }
  },
}))

import { GameSession } from '../../server/src/core/GameSession';
import { LeaderboardStore } from '../../server/src/session/leaderboardStore';

import {
  dungeonRunModifierFor,
  selectSeededSpawnSubset,
  rankForClearTime,
} from '@shared/contracts';

describe('dungeon run modifiers', () => {
  it('normal entry is always NORMAL; risk picks by seed parity deterministically', () => {
    expect(dungeonRunModifierFor(false, 2)).toBe('NORMAL');
    expect(dungeonRunModifierFor(false, 3)).toBe('NORMAL');
    expect(dungeonRunModifierFor(true, 2)).toBe('CURSED_STORM');
    expect(dungeonRunModifierFor(true, 3)).toBe('ELITE_SURGE');
    expect(dungeonRunModifierFor(true, 2)).toBe(dungeonRunModifierFor(true, 2));
  });
});

describe('selectSeededSpawnSubset', () => {
  it('is deterministic for a seed and varies across seeds', () => {
    const a = selectSeededSpawnSubset(8, 42, 0.5);
    const b = selectSeededSpawnSubset(8, 42, 0.5);
    expect(a).toEqual(b);
    expect(a).toHaveLength(4);

    const variants = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      variants.add(selectSeededSpawnSubset(8, seed, 0.5).join(','));
    }
    expect(variants.size).toBeGreaterThan(6);
  });

  it('keeps indices in range, sorted, and at least one when candidates exist', () => {
    for (const seed of [0, 1, 7, 999]) {
      const picked = selectSeededSpawnSubset(5, seed, 0.5);
      expect(picked.length).toBeGreaterThanOrEqual(1);
      for (const i of picked) {
        expect(i).toBeGreaterThanOrEqual(0);
        expect(i).toBeLessThan(5);
      }
      expect([...picked].sort((x, y) => x - y)).toEqual(picked);
    }
    expect(selectSeededSpawnSubset(0, 42, 0.5)).toEqual([]);
  });
});

describe('rankForClearTime', () => {
  it('bands by par fractions', () => {
    // sunwell_catacombs par = 480_000.
    expect(rankForClearTime(200_000, 'sunwell_catacombs')).toBe('S');
    expect(rankForClearTime(300_000, 'sunwell_catacombs')).toBe('A');
    expect(rankForClearTime(470_000, 'sunwell_catacombs')).toBe('B');
    expect(rankForClearTime(900_000, 'sunwell_catacombs')).toBe('C');
    expect(rankForClearTime(100_000, 'unknown_dungeon')).toBe('S');
  });
});

describe('LeaderboardStore', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaderboards-'));
    file = path.join(dir, 'leaderboards.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const entry = (clearTimeMs: number, partySize = 2) => ({
    dungeonId: 'sunwell_catacombs',
    clearTimeMs,
    rank: 'A' as const,
    partySize,
    modifier: 'NORMAL' as const,
    completedAtMs: 1_000,
  });

  it('records first clear as record, slower as non-record, faster as record again', () => {
    const store = new LeaderboardStore(file);
    expect(store.recordClear(entry(600_000))).toEqual({ isServerRecord: true, previousBestMs: null });
    expect(store.recordClear(entry(700_000))).toEqual({ isServerRecord: false, previousBestMs: 600_000 });
    expect(store.recordClear(entry(500_000))).toEqual({ isServerRecord: true, previousBestMs: 600_000 });
    expect(store.getBestMs('sunwell_catacombs', 2)).toBe(500_000);
    expect(store.getBestMs('sunwell_catamodels', 2)).toBeNull();
    expect(store.getBestMs('sunwell_catacombs', 1)).toBeNull();
  });

  it('persists across store instances (server restart)', () => {
    const first = new LeaderboardStore(file);
    first.recordClear(entry(432_100));
    const second = new LeaderboardStore(file);
    expect(second.getBestMs('sunwell_catacombs', 2)).toBe(432_100);
  });
});

describe('dungeon run tracker (GameSession)', () => {
  let session: GameSession;
  const sent: any[] = [];

  const createRoom = (overrides: Record<string, unknown> = {}): any => ({
    id: 'room-run',
    name: 'Run Room',
    players: new Map(),
    selectedMap: 'sunwell_catacombs',
    selectedMode: 'ffa',
    status: 'in_game',
    countdown: 0,
    hostId: 'host-1',
    maxPlayers: 8,
    killLimit: 100,
    roundDurationSec: 1800,
    persistent: false,
    spawnPoints: [{ x: 0, y: 1, z: 0 }, { x: 6, y: 1, z: 0 }],
    stagedWorldObjects: new Map(),
    botCount: 0,
    worldSeed: 777,
    ...overrides,
  });

  const mockWs = () => {
    const ws = {
      readyState: WebSocket.OPEN,
      send: vi.fn((raw: string) => { try { sent.push(JSON.parse(raw)); } catch { /* noop */ } }),
    } as unknown as WebSocket;
    return ws;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    sent.length = 0;
    session = new GameSession(createRoom(), 60, undefined, undefined, {
      onDungeonRunCleared: (record) => ({ isServerRecord: record.clearTimeMs < 480_000, previousBestMs: 480_000 }),
    });
    session.addPlayer(mockWs(), 'player-a', 'Alice');
    session.addPlayer(mockWs(), 'player-b', 'Bob');
    session.setDungeonRunInfo(true, 777);
  });

  afterEach(() => {
    session.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stamps the seeded risk modifier at entry', () => {
    // 777 is odd → ELITE_SURGE.
    expect(session.getDungeonRunModifier()).toBe('ELITE_SURGE');
  });

  it('boss kill completes the run: summary broadcast with stats, rank, MVP', () => {
    const internals = session as unknown as {
      _damageFrontierMob(mobIndex: number, amount: number, sourcePlayerId: string): void;
      _onFrontierMobKilled(death: unknown): void;
    };
    // Damage dealt accumulates even though no pack mob is armed here.
    internals._damageFrontierMob(0, 120, 'player-a');
    internals._damageFrontierMob(0, 30, 'player-b');
    // Simulate the pack's boss death outcome through the kill choke point.
    internals._onFrontierMobKilled({
      died: true, archetypeId: 'boss_sunwell_warden', position: { x: 0, y: 1, z: 0 },
      killedByPlayerId: 'player-a', drops: [],
    });

    const summary = sent.find((m) => m.type === 'DUNGEON_RUN_SUMMARY');
    expect(summary).toBeDefined();
    expect(summary.dungeonId).toBe('sunwell_catacombs');
    expect(summary.modifier).toBe('ELITE_SURGE');
    // Frozen clock: clearTimeMs is 0, which the stub hook calls a record.
    expect(summary.isServerRecord).toBe(true);
    expect(summary.previousBestMs).toBe(480_000);
    const a = summary.players.find((p: any) => p.playerId === 'player-a');
    const b = summary.players.find((p: any) => p.playerId === 'player-b');
    expect(a.kills).toBe(1);
    expect(a.damageDealt).toBe(120);
    expect(a.mvp).toBe(true);
    expect(b.damageDealt).toBe(30);
  });
});
