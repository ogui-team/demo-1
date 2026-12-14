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
import { inventoryManager } from '../../server/src/system/InventoryManager';
import { PERK_ITEM_IDS } from '@shared/contracts';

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

describe('authored pack spawns (G3-T1 activation)', () => {
  let session: GameSession;

  const createRoom = (overrides: Record<string, unknown> = {}): any => ({
    id: 'room-pack',
    name: 'Pack Room',
    players: new Map(),
    selectedMap: 'windmill_crypt',
    selectedMode: 'ffa',
    status: 'in_game',
    countdown: 0,
    hostId: 'host-1',
    maxPlayers: 8,
    killLimit: 100,
    roundDurationSec: 1800,
    persistent: false,
    spawnPoints: [{ x: 0, y: 1, z: 0 }],
    stagedWorldObjects: new Map(),
    botCount: 0,
    worldSeed: 42,
    ...overrides,
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(4_000_000);
    session = new GameSession(createRoom(), 60);
  });

  afterEach(() => {
    session.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('arms the dungeon pack authored spawns + boss at run start', async () => {
    const { getDungeonPack } = await import('@shared/contracts');
    const pack = getDungeonPack('windmill_crypt')!;
    expect(pack).not.toBeNull();

    session.setDungeonRunInfo(false, 42);

    const runtime = (session as unknown as { frontierPackRuntime: any }).frontierPackRuntime;
    const expected = pack.mobSpawns.length + (pack.bossSpawn ? 1 : 0);
    expect(runtime.getMobCount()).toBe(expected);
    expect(runtime.listMobs().some((m: any) => m.authoredBoss === true)).toBe(true);

    // Re-stamping the run info must not double-spawn.
    session.setDungeonRunInfo(false, 42);
    expect(runtime.getMobCount()).toBe(expected);

    // Authored mobs survive zone-less ticks (the release sweep exemption).
    runtime.tick(1 / 60);
    expect(runtime.getMobCount()).toBe(expected);
  });
});

describe('dungeon clear flow with the real pack runtime (G3-T2/G4-T2)', () => {
  let session: GameSession;
  const sent: any[] = [];
  const clearedRecords: any[] = [];
  const suffix = Math.floor(Math.random() * 1e9);
  const A = 'player-a-' + suffix;

  const createRoom = (overrides: Record<string, unknown> = {}): any => ({
    id: 'room-clear',
    name: 'Clear Room',
    players: new Map(),
    selectedMap: 'windmill_crypt',
    selectedMode: 'ffa',
    status: 'in_game',
    countdown: 0,
    hostId: 'host-1',
    maxPlayers: 8,
    killLimit: 100,
    roundDurationSec: 1800,
    persistent: false,
    spawnPoints: [{ x: 0, y: 1, z: 0 }],
    stagedWorldObjects: new Map(),
    botCount: 0,
    worldSeed: 42,
    ...overrides,
  });

  const mockWs = () => ({
    readyState: WebSocket.OPEN,
    send: vi.fn((raw: string) => { try { sent.push(JSON.parse(raw)); } catch { /* noop */ } }),
    glove: undefined,
  }) as unknown as WebSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(6_000_000);
    sent.length = 0;
    clearedRecords.length = 0;
    session = new GameSession(createRoom(), 60, undefined, undefined, {
      onDungeonRunCleared: (record) => {
        clearedRecords.push(record);
        return { isServerRecord: true, previousBestMs: null };
      },
    });
    session.addPlayer(mockWs(), A, 'Alice');
    session.setDungeonRunInfo(true, 1234);
  });

  afterEach(() => {
    session.stop();
    const inventoryId = (session as unknown as { inventoryIdFor(id: string): string }).inventoryIdFor(A);
    inventoryManager.evict(inventoryId);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('killing the authored boss completes the run: summary, record, gold bonus', () => {
    const runtime = (session as unknown as { frontierPackRuntime: any }).frontierPackRuntime;
    const boss = runtime.listMobs().find((m: any) => m.authoredBoss === true);
    expect(boss, 'authored boss should be armed').toBeDefined();

    const inventoryId = (session as unknown as { inventoryIdFor(id: string): string }).inventoryIdFor(A);
    const goldBefore = (inventoryManager.get(inventoryId)?.items ?? [])
      .filter((i) => i.itemId === 'gold_coin')
      .reduce((sum, i) => sum + i.quantity, 0);

    (session as unknown as { _damageFrontierMob(i: number, a: number, s: string): void })
      ._damageFrontierMob(boss.index, 999_999, A);

    const summary = sent.find((m) => m.type === 'DUNGEON_RUN_SUMMARY');
    expect(summary).toBeDefined();
    expect(summary.dungeonId).toBe('windmill_crypt');
    expect(summary.rank).toMatch(/^[SABC]$/);
    expect(summary.isServerRecord).toBe(true);
    expect(clearedRecords).toHaveLength(1);
    expect(clearedRecords[0].dungeonId).toBe('windmill_crypt');

    const goldAfter = (inventoryManager.get(inventoryId)?.items ?? [])
      .filter((i) => i.itemId === 'gold_coin')
      .reduce((sum, i) => sum + i.quantity, 0);
    expect(goldAfter).toBeGreaterThan(goldBefore);
    expect(summary.goldBonus).toBeGreaterThan(0);
    expect(goldAfter - goldBefore).toBe(summary.goldBonus);
  });
});

describe('gear perks (G3-T3)', () => {
  const suffix = Math.floor(Math.random() * 1e9);
  const A = 'player-a-' + suffix;
  const B = 'player-b-' + suffix;
  let session: GameSession;
  const sent: any[] = [];
  const grantedInventories: string[] = [];

  const mockWs = () => ({
    readyState: WebSocket.OPEN,
    send: vi.fn((raw: string) => { try { sent.push(JSON.parse(raw)); } catch { /* noop */ } }),
  }) as unknown as WebSocket;

  const grantPerk = (playerId: string, perkId: keyof typeof PERK_ITEM_IDS) => {
    const inventoryId = (session as unknown as { inventoryIdFor(id: string): string }).inventoryIdFor(playerId);
    grantedInventories.push(inventoryId);
    const res = inventoryManager.giveItem(inventoryId, PERK_ITEM_IDS[perkId], 1);
    expect(res.ok).toBe(true);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);
    sent.length = 0;
    session = new GameSession(createRoom(), 60);
    session.addPlayer(mockWs(), A, 'Alice');
    session.addPlayer(mockWs(), B, 'Bob');
    // Stub pack runtime: three mobs, mob 1 near mob 0, mob 2 far away.
    const mobs = [
      { index: 0, generation: 1, health: 100, position: { x: 0, y: 1, z: 0 } },
      { index: 1, generation: 1, health: 100, position: { x: 3, y: 1, z: 0 } },
      { index: 2, generation: 1, health: 100, position: { x: 60, y: 1, z: 0 } },
    ];
    (session as unknown as { frontierPackRuntime: unknown }).frontierPackRuntime = {
      getMob: (i: number) => mobs[i],
      getMobCount: () => mobs.length,
      damageMob: vi.fn(() => ({ died: false })),
      chillMobsNear: vi.fn(() => 2),
    };
  });

  afterEach(() => {
    session.stop();
    for (const id of grantedInventories.splice(0)) inventoryManager.evict(id);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const createRoom = (overrides: Record<string, unknown> = {}): any => ({
    id: 'room-perks',
    name: 'Perk Room',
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

  it('chain lightning procs on every 3rd hit to the nearest mob', () => {
    grantPerk(A, 'chain_lightning');
    const internals = session as unknown as {
      _damageFrontierMob(mobIndex: number, amount: number, sourcePlayerId: string, chainDepth?: number): void;
    };
    const runtime = (session as unknown as { frontierPackRuntime: { damageMob: ReturnType<typeof vi.fn> } }).frontierPackRuntime;

    internals._damageFrontierMob(0, 10, A);
    internals._damageFrontierMob(0, 10, A);
    expect(runtime.damageMob).toHaveBeenCalledTimes(2);

    internals._damageFrontierMob(0, 10, A);
    // Third hit: primary + chained half-damage to mob 1 (nearest in range).
    expect(runtime.damageMob).toHaveBeenCalledTimes(4);
    expect(runtime.damageMob).toHaveBeenLastCalledWith(1, 5, A);
    const perk = sent.find((m) => m.type === 'PERK_TRIGGERED' && m.perkId === 'chain_lightning');
    expect(perk).toBeDefined();
    expect(perk.targetIds).toEqual(['0', '1']);
  });

  it('no chain without the perk item', () => {
    const internals = session as unknown as {
      _damageFrontierMob(mobIndex: number, amount: number, sourcePlayerId: string, chainDepth?: number): void;
    };
    const runtime = (session as unknown as { frontierPackRuntime: { damageMob: ReturnType<typeof vi.fn> } }).frontierPackRuntime;
    // Bob (never granted): Alice's inventory file persists across tests in
    // this suite, so she is not a clean negative control.
    for (let i = 0; i < 3; i++) internals._damageFrontierMob(0, 10, B);
    expect(runtime.damageMob).toHaveBeenCalledTimes(3);
    expect(sent.find((m) => m.type === 'PERK_TRIGGERED')).toBeUndefined();
  });

  it('vampiric edge heals the killer 8% of max health on kill', () => {
    grantPerk(A, 'vampiric_edge');
    const a = session.getPlayerById(A)!;
    a.health = 10;
    const internals = session as unknown as { _onFrontierMobKilled(death: unknown): void };
    internals._onFrontierMobKilled({
      died: true, archetypeId: 'pack_common_mid', position: { x: 0, y: 1, z: 0 },
      killedByPlayerId: A, drops: [],
    });
    expect(a.health).toBe(10 + Math.ceil(a.maxHealth * 0.08));
  });

  it('vendor purchase debits server gold and grants the perk item', () => {
    // Fresh player id per run: inventories persist to the server data root,
    // so a reused id would inherit gold from earlier runs (see pickupSync).
    const buyerId = `player-vendor-${Math.floor(Math.random() * 1e9)}`;
    session.addPlayer(mockWs(), buyerId, 'Buyer');
    const inventoryId = (session as unknown as { inventoryIdFor(id: string): string }).inventoryIdFor(buyerId);
    grantedInventories.push(inventoryId);
    expect(inventoryManager.giveItem(inventoryId, 'gold_coin', 5_000).ok).toBe(true);

    const refused = session.buyVendorItem(buyerId, 'willowmere-vendor', 'no-such-entry');
    expect(refused.ok).toBe(false);

    const bought = session.buyVendorItem(buyerId, 'willowmere-vendor', 'willowmere-perk-chain');
    expect(bought.ok).toBe(true);
    expect(bought.reason).toBeNull();
    expect(bought.remainingGold).toBeLessThan(5_000);
    const inv = inventoryManager.get(inventoryId)!;
    expect(inv.items.some((i) => i.itemId === 'perk_chain_lightning')).toBe(true);

    // Insufficient funds refuses without granting.
    const broke = session.buyVendorItem('player-b', 'willowmere-vendor', 'willowmere-perk-chain');
    expect(broke.ok).toBe(false);

    // Skill entries refuse cleanly when the buyer has no character record
    // (and crucially without debiting first).
    const skillRefused = session.buyVendorItem(buyerId, 'willowmere-vendor', 'skill-conditioning');
    expect(skillRefused.ok).toBe(false);
    expect(skillRefused.remainingGold).toBe(bought.remainingGold);
  });

  it('dash burst triggers dash-boots grace and frost chill once per cooldown', () => {
    grantPerk(A, 'dash_boots');
    grantPerk(A, 'frost_nova');
    const internals = session as unknown as { _processPerkMovementTriggers(now: number): void };
    const runtime = (session as unknown as { frontierPackRuntime: { chillMobsNear: ReturnType<typeof vi.fn> } }).frontierPackRuntime;
    const a = session.getPlayerById(A)!;

    // First call seeds the previous-position tracker.
    internals._processPerkMovementTriggers(Date.now());
    // Teleport-scale displacement = dash burst at 60 Hz tick.
    a.position = { x: 5, y: 1, z: 0 };
    internals._processPerkMovementTriggers(Date.now());

    expect(a.invulnerableUntilMs).toBeGreaterThan(Date.now());
    expect(runtime.chillMobsNear).toHaveBeenCalledWith(expect.any(Number), 0, expect.any(Number), expect.any(Number), expect.any(Number));
    const perks = sent.filter((m) => m.type === 'PERK_TRIGGERED');
    expect(perks.map((p) => p.perkId)).toContain('dash_boots');
    expect(perks.map((p) => p.perkId)).toContain('frost_nova');

    // Immediate second burst inside the 800 ms cooldown does not retrigger.
    a.position = { x: 10, y: 1, z: 0 };
    internals._processPerkMovementTriggers(Date.now());
    expect(sent.filter((m) => m.type === 'PERK_TRIGGERED')).toHaveLength(perks.length);
  });
});
