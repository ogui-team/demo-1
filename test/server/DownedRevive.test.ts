// G1-T2 — authoritative DOWNED / revive state machine (server).
//
// The mechanism in GameSession with the wire removed: fatal damage in a
// downable session (persistent hub/frontier, dungeon instances) downs the
// player instead of killing them; a teammate channels a revive at close
// range; bleedout or give-up resolves through the normal respawn path.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

vi.mock('../../server/src/collision/CollisionAuthoritySystem', () => ({
  CollisionAuthoritySystem: class {
    mapId: string
    sessionId: string

    constructor(mapId: string, sessionId: string) {
      this.mapId = mapId
      this.sessionId = sessionId
    }

    getHandshake() { return { version: 1, checksum: 'mock-checksum' } }
    getStaticLayout() { return { boxes: [] } }
    getStaticBoxCount() { return 0 }
    raycast() { return null }
    upsertDynamicCollider() { return undefined }
    removeDynamicCollider() { return undefined }
    clearDynamicColliders() { return undefined }
    captureCollisionHistoryFrame(tick: number, timestamp: number) {
      return { tick, timestamp, dynamicBoxes: [] }
    }
    isPositionValid() { return true }
    getDiagnostics() { return { status: 'ok' } }
  },
}))

import { GameSession } from '../../server/src/core/GameSession';
import {
  DOWNED_DURATION_HUB_MS,
  POST_REVIVE_GRACE_MS,
  POST_REVIVE_HP_FRACTION,
  REVIVE_DURATION_MS,
} from '@shared/contracts';

const createRoom = (overrides: Record<string, unknown> = {}): any => ({
  id: 'room-downed',
  name: 'Downed Room',
  players: new Map(),
  selectedMap: 'aurelia_frontier',
  selectedMode: 'ffa',
  status: 'in_game',
  countdown: 0,
  hostId: 'host-1',
  maxPlayers: 8,
  killLimit: 0,
  roundDurationSec: 0,
  persistent: true,
  spawnPoints: [
    { x: 0, y: 1, z: 0 },
    { x: 6, y: 1, z: 0 },
    { x: -6, y: 1, z: 0 },
  ],
  stagedWorldObjects: new Map(),
  botCount: 0,
  worldSeed: 1,
  ...overrides,
});

const createMockWs = () => ({
  readyState: WebSocket.OPEN,
  send: vi.fn(),
}) as unknown as WebSocket;

describe('downed / revive (server authoritative)', () => {
  let session: GameSession;
  let wsA: WebSocket;
  let wsB: WebSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    session = new GameSession(createRoom(), 60);
    wsA = createMockWs();
    wsB = createMockWs();
    session.addPlayer(wsA, 'player-a', 'Alice');
    session.addPlayer(wsB, 'player-b', 'Bob');
  });

  afterEach(() => {
    session.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const playerA = () => session.getPlayerById('player-a')!;
  const playerB = () => session.getPlayerById('player-b')!;
  const processTicks = (now: number, stepMs = 1000 / 60) =>
    (session as unknown as { _processDownedRevives(now: number, stepMs: number): void })
      ._processDownedRevives(now, stepMs);
  const place = (id: string, x: number, y: number, z: number) => {
    session.getPlayerById(id)!.position = { x, y, z };
  };

  it('downs instead of killing on fatal damage in a persistent session', () => {
    place('player-a', 0, 1, 0);
    session.applyDamage('player-a', 999_999, 'player-b');

    const a = playerA();
    expect(a.lifeState).toBe('DOWNED');
    expect(a.dead).toBe(true);
    expect(a.health).toBe(0);
    expect(a.deaths).toBe(0);
    expect(a.downedUntilMs).toBe(1_000_000 + DOWNED_DURATION_HUB_MS);
    expect(a.respawnAt).toBeNull();
  });

  it('downs in a non-persistent solo frontier room (map-based downable)', () => {
    const solo = new GameSession(createRoom({ persistent: false, selectedMap: 'aurelia_frontier', killLimit: 0, roundDurationSec: 0 }), 60);
    solo.addPlayer(createMockWs(), 'player-x', 'Xavier');
    solo.addPlayer(createMockWs(), 'player-y', 'Yara');
    solo.applyDamage('player-x', 999_999, 'player-y');
    const x = solo.getPlayerById('player-x')!;
    expect(x.lifeState).toBe('DOWNED');
    expect(x.deaths).toBe(0);
    expect(x.downedUntilMs).toBe(1_000_000 + DOWNED_DURATION_HUB_MS);
    solo.stop();
  });

  it('keeps classic instant-death respawn in non-downable arena rooms', () => {
    const arena = new GameSession(createRoom({ persistent: false, selectedMap: 'map_default', killLimit: 10, roundDurationSec: 60 }), 60);
    arena.addPlayer(createMockWs(), 'player-x', 'Xavier');
    arena.addPlayer(createMockWs(), 'player-y', 'Yara');
    arena.applyDamage('player-x', 999_999, 'player-y');
    const x = arena.getPlayerById('player-x')!;
    expect(x.lifeState).not.toBe('DOWNED');
    expect(x.deaths).toBe(1);
    expect(x.respawnAt).not.toBeNull();
    arena.stop();
  });

  it('completes a revive in range: 40% HP, grace window, reviver credit', () => {
    place('player-a', 0, 1, 0);
    place('player-b', 2, 1, 0);
    session.applyDamage('player-a', 999_999, 'player-b');
    expect(playerA().lifeState).toBe('DOWNED');

    expect(session.startRevive('player-b', 'player-a')).toBeNull();

    // Channel ticks: progress advances, then completion flips state.
    const t0 = Date.now();
    for (let elapsed = 0; elapsed <= REVIVE_DURATION_MS; elapsed += 100) {
      processTicks(t0 + elapsed, 100);
    }

    const a = playerA();
    expect(a.lifeState).toBe('ALIVE');
    expect(a.dead).toBe(false);
    expect(a.health).toBe(Math.ceil(a.maxHealth * POST_REVIVE_HP_FRACTION));
    expect(a.downedUntilMs).toBeNull();
    expect(a.revivedByPlayerId).toBe('player-b');
    expect(a.invulnerableUntilMs).toBeGreaterThan(Date.now());
    expect(playerB().revivesCount).toBe(1);
  });

  it('refuses revive starts out of range, self-revive, and double channels', () => {
    place('player-a', 0, 1, 0);
    place('player-b', 20, 1, 0);
    session.applyDamage('player-a', 999_999, 'player-b');

    expect(session.startRevive('player-b', 'player-a')).toMatch(/out of revive range/);
    expect(session.startRevive('player-a', 'player-a')).not.toBeNull();

    place('player-b', 1, 1, 0);
    expect(session.startRevive('player-b', 'player-a')).toBeNull();
    expect(session.startRevive('player-b', 'player-a')).not.toBeNull();
  });

  it('cancels the channel when the reviver moves out of cancel range', () => {
    place('player-a', 0, 1, 0);
    place('player-b', 2, 1, 0);
    session.applyDamage('player-a', 999_999, 'player-b');
    expect(session.startRevive('player-b', 'player-a')).toBeNull();

    processTicks(Date.now(), 500);
    expect(playerA().reviveProgress).toBeGreaterThan(0);

    place('player-b', 12, 1, 0);
    processTicks(Date.now(), 100);

    expect(playerA().lifeState).toBe('DOWNED');
    expect(playerA().reviveProgress).toBe(0);
    expect(playerA().health).toBe(0);
  });

  it('bleeds out into a full-HP respawn when the downed deadline passes', () => {
    place('player-a', 0, 1, 0);
    session.applyDamage('player-a', 999_999, 'player-b');
    const until = playerA().downedUntilMs!;
    expect(until).toBe(1_000_000 + DOWNED_DURATION_HUB_MS);

    processTicks(until + 1, 16);

    const a = playerA();
    expect(a.lifeState).toBe('ALIVE');
    expect(a.dead).toBe(false);
    expect(a.health).toBe(a.maxHealth);
    expect(a.deaths).toBe(1);
    expect(a.invulnerableUntilMs).toBeGreaterThan(until);
  });

  it('give-up respawns immediately at full health', () => {
    place('player-a', 0, 1, 0);
    session.applyDamage('player-a', 999_999, 'player-b');
    expect(playerA().lifeState).toBe('DOWNED');

    session.giveUpRespawn('player-a');

    const a = playerA();
    expect(a.lifeState).toBe('ALIVE');
    expect(a.health).toBe(a.maxHealth);
    expect(a.deaths).toBe(1);
    expect(a.invulnerableUntilMs).not.toBeNull();
  });

  it('ignores further damage while downed and during post-revive grace', () => {
    place('player-a', 0, 1, 0);
    place('player-b', 1, 1, 0);
    session.applyDamage('player-a', 999_999, 'player-b');
    session.applyDamage('player-a', 500, 'player-b');
    expect(playerA().lifeState).toBe('DOWNED');
    expect(playerA().health).toBe(0);

    expect(session.startRevive('player-b', 'player-a')).toBeNull();
    const t0 = Date.now();
    for (let elapsed = 0; elapsed <= REVIVE_DURATION_MS; elapsed += 100) {
      processTicks(t0 + elapsed, 100);
    }
    expect(playerA().lifeState).toBe('ALIVE');
    const hpAfterRevive = playerA().health;

    // Inside the grace window (clock still at revive time): no damage lands.
    session.applyDamage('player-a', 50, 'player-b');
    expect(playerA().health).toBe(hpAfterRevive);

    // Grace runs POST_REVIVE_GRACE_MS from the completing tick (the tick
    // whose progress first reaches 1 — within one 100 ms step of the
    // nominal channel end).
    expect(Date.now()).toBeLessThan(playerA().invulnerableUntilMs!);
    expect(playerA().invulnerableUntilMs).toBeGreaterThanOrEqual(t0 + REVIVE_DURATION_MS + POST_REVIVE_GRACE_MS - 100);
    expect(playerA().invulnerableUntilMs).toBeLessThanOrEqual(t0 + REVIVE_DURATION_MS + POST_REVIVE_GRACE_MS);
  });

  it('a downed player cannot revive others, and disconnect cancels the channel', () => {
    place('player-a', 0, 1, 0);
    place('player-b', 1, 1, 0);
    session.applyDamage('player-a', 999_999, 'player-b');
    session.applyDamage('player-b', 999_999, 'player-a');
    expect(session.startRevive('player-a', 'player-b')).not.toBeNull();

    // Revive A by an alive third player, then disconnect mid-channel.
    const wsC = createMockWs();
    session.addPlayer(wsC, 'player-c', 'Carol');
    place('player-c', 1, 1, 0);
    // B is downed too; revive A first.
    expect(session.startRevive('player-c', 'player-a')).toBeNull();
    const t0 = Date.now();
    for (let elapsed = 0; elapsed <= REVIVE_DURATION_MS; elapsed += 100) {
      processTicks(t0 + elapsed, 100);
    }
    expect(playerA().lifeState).toBe('ALIVE');

    // Down A again (past the revive grace window first, or the hit is
    // ignored by design) and start a channel with C, then C disconnects.
    vi.setSystemTime(1_000_000 + REVIVE_DURATION_MS + POST_REVIVE_GRACE_MS + 1_000);
    session.applyDamage('player-a', 999_999, 'player-c');
    expect(playerA().lifeState).toBe('DOWNED');
    expect(session.startRevive('player-c', 'player-a')).toBeNull();
    processTicks(Date.now(), 500);
    expect(playerA().reviveProgress).toBeGreaterThan(0);

    session.removePlayer(wsC);
    expect(playerA().reviveProgress).toBe(0);
    processTicks(Date.now(), 500);
    expect(playerA().lifeState).toBe('DOWNED');
  });
});
