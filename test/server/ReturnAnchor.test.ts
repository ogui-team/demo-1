// G2 — dungeon return anchors: computed outside the gate on entry,
// consumed on every exit path (portal return, party wipe), then cleared.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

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

import { GameSession, computeDungeonReturnAnchor } from '../../server/src/core/GameSession';
import { RETURN_ANCHOR_EXIT_DISTANCE_M, POST_REVIVE_GRACE_MS } from '@shared/contracts';

const createRoom = (overrides: Record<string, unknown> = {}): any => ({
  id: 'room-anchor',
  name: 'Anchor Room',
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
  spawnPoints: [{ x: 0, y: 1, z: 0 }, { x: 6, y: 1, z: 0 }],
  stagedWorldObjects: new Map(),
  botCount: 0,
  worldSeed: 1,
  ...overrides,
});

const createMockWs = () => ({
  readyState: WebSocket.OPEN,
  send: vi.fn(),
}) as unknown as WebSocket;

describe('computeDungeonReturnAnchor', () => {
  it('places the anchor standoff metres out along the approach direction, terrain-seated', () => {
    // Player approaches from the south-east of the gate.
    const anchor = computeDungeonReturnAnchor(
      { id: 'windmill_3', x: 2400, z: -1800 },
      { x: 2403, z: -1796 },
      'aurelia_frontier',
      (x, z) => 42 + x * 0 + z * 0, // flat 42 for the assertion
    );
    // Direction (3,4)/5 → exit at portal + 5.5 * (0.6, 0.8).
    expect(anchor.x).toBeCloseTo(2400 + 0.6 * RETURN_ANCHOR_EXIT_DISTANCE_M, 9);
    expect(anchor.z).toBeCloseTo(-1800 + 0.8 * RETURN_ANCHOR_EXIT_DISTANCE_M, 9);
    expect(anchor.y).toBe(42);
    expect(anchor.worldId).toBe('aurelia_frontier');
    expect(anchor.landmarkId).toBe('windmill_3');
    // Facing away from the gate.
    expect(anchor.yaw).toBeCloseTo(Math.atan2(0.6, 0.8), 9);
  });

  it('degenerates safely when the player stands on the portal centre', () => {
    const anchor = computeDungeonReturnAnchor(
      { id: 'p', x: 10, z: 20 },
      { x: 10, z: 20 },
      'w',
      () => 7,
    );
    expect(anchor.x).toBe(10);
    expect(anchor.z).toBe(20 + RETURN_ANCHOR_EXIT_DISTANCE_M);
    expect(anchor.y).toBe(7);
  });
});

describe('return anchor consumption', () => {
  let session: GameSession;
  let wsA: WebSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000_000);
    session = new GameSession(createRoom(), 60);
    wsA = createMockWs();
    session.addPlayer(wsA, 'player-a', 'Alice');
  });

  afterEach(() => {
    session.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('teleports to the anchor, grants grace, and clears it (single consumption)', () => {
    const anchor = computeDungeonReturnAnchor(
      { id: 'windmill_3', x: 2400, z: -1800 },
      { x: 2400, z: -1795 },
      'aurelia_frontier',
      () => 33,
    );
    session.setReturnAnchor('player-a', anchor);

    const now = Date.now();
    expect(session.applyReturnAnchorToPlayer('player-a', now)).toBe(true);

    const player = session.getPlayerById('player-a')!;
    expect(player.position.x).toBeCloseTo(anchor.x, 9);
    expect(player.position.y).toBe(33);
    expect(player.position.z).toBeCloseTo(anchor.z, 9);
    expect(player.rotation.y).toBeCloseTo(anchor.yaw, 9);
    expect(player.invulnerableUntilMs).toBe(now + POST_REVIVE_GRACE_MS);
    expect(player.returnAnchor).toBeNull();

    // Second consumption is a no-op: the anchor is gone.
    expect(session.applyReturnAnchorToPlayer('player-a', now + 1000)).toBe(false);
    expect(player.position.x).toBeCloseTo(anchor.x, 9);
  });

  it('carries the anchor through getTransferPlayerDataByWs', () => {
    const anchor = computeDungeonReturnAnchor(
      { id: 'windmill_3', x: 100, z: 50 },
      { x: 100, z: 54 },
      'aurelia_frontier',
      () => 9,
    );
    session.setReturnAnchor('player-a', anchor);
    const data = session.getTransferPlayerDataByWs(wsA);
    expect(data?.returnAnchor).toEqual(anchor);
  });
});
