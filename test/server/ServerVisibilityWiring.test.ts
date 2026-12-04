// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * Point 17 of `docs/SCALE_AUDIT_30_POINTS.md`, at the level the point was
 * actually about.
 *
 * `test/server/ServerVisibility.test.ts` proves the probe and the latch. It does
 * NOT prove the filter runs, and that is the distinction this file exists for:
 * the audit's central complaint about this codebase is a correct component
 * answering a question nobody asked it. A passing probe suite is exactly that
 * failure mode wearing a green tick — so these tests drive `broadcastWorldDelta`
 * itself and read the bytes it would put on the wire.
 *
 * The claim under test, stated as the audit stated it: two players 70 m apart
 * with a wall between them must not replicate position and health to each other.
 */

import { describe, expect, it } from 'vitest';
import {
  broadcastWorldDelta,
  createInitialSnapshotDiagnostics,
} from '../../server/src/snapshot/SnapshotBroadcast';
import {
  VisibilityMemory,
  VisibilityProbe,
  type OcclusionRaycaster,
} from '../../server/src/snapshot/ServerVisibility';

// ── Harness ──────────────────────────────────────────────────────────────────

/** A wall slab perpendicular to X, standing between the two players. */
function wallRaycaster(wallX: number): OcclusionRaycaster {
  return {
    raycast(origin, direction, maxDistance) {
      if (origin.y > 4) return null;
      if (Math.abs(direction.x) < 1e-9) return null;
      const t = (wallX - origin.x) / direction.x;
      if (t <= 0 || t >= maxDistance) return null;
      return { colliderId: 'wall', distance: t };
    },
  };
}

const VIEWER = { id: 'viewer', position: { x: -35, y: 0, z: 0 } };

function playerEntity(id: string, x: number) {
  return {
    id,
    type: 'player',
    playerId: id,
    position: { x, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    health: 100,
  };
}

interface WireResult {
  entityIds: string[];
  bytes: number;
}

/**
 * One broadcast, with visibility supplied and the delta path OFF so the payload
 * is a full snapshot — this file is about WHICH entities are present, and the
 * delta path legitimately omits fields, not rows.
 */
function broadcast(options: {
  entities: Array<ReturnType<typeof playerEntity>>;
  probe: VisibilityProbe;
  memory: VisibilityMemory;
  nowMs: number;
  snapshots?: Map<string, Map<string, Record<string, unknown>>>;
}): WireResult {
  const sent: Array<{ payload: string | Buffer }> = [];
  broadcastWorldDelta({
    tick: 1,
    timestamp: options.nowMs,
    round: null,
    events: [],
    players: [VIEWER],
    entities: options.entities as never,
    snapshots: options.snapshots ?? new Map(),
    snapshotDiagnostics: createInitialSnapshotDiagnostics(),
    // 0 proves the point: with the general radius at zero, the ONLY thing that
    // can put a remote player in the payload is the player-visibility rule.
    relevanceRadius: 0,
    canSendToPlayer: () => true,
    sendToPlayer: (_player, payload) => { sent.push({ payload }); },
    lastProcessedInputSeqForPlayer: () => 0,
    lastProcessedInputTickForPlayer: () => 0,
    cloneStatusMovementModifier: (modifier) => modifier,
    statusMovementModifiersEqual: () => true,
    visibility: { probe: options.probe, memory: options.memory, nowMs: () => options.nowMs },
  });
  const message = JSON.parse(sent[0].payload.toString());
  return { entityIds: message.entities.map((e: { id: string }) => e.id), bytes: sent[0].payload.length };
}

// ── The wallhack ─────────────────────────────────────────────────────────────

describe('server line of sight on the entity channel', () => {
  it('withholds a player behind a wall', () => {
    // The audit's exact scenario: 70 m apart, wall at x = 0 between them.
    const result = broadcast({
      entities: [playerEntity('viewer', -35), playerEntity('target', 35)],
      probe: new VisibilityProbe({ raycaster: wallRaycaster(0) }),
      memory: new VisibilityMemory(1500),
      nowMs: 10_000,
    });
    expect(result.entityIds).toContain('viewer');
    expect(result.entityIds).not.toContain('target');
  });

  it('keeps the payload smaller than the unfiltered one, so the filter is not cosmetic', () => {
    const shared = { entities: [playerEntity('viewer', -35), playerEntity('target', 35)], nowMs: 10_000 };
    const wallhack = broadcast({
      ...shared,
      probe: new VisibilityProbe({ raycaster: wallRaycaster(0) }),
      memory: new VisibilityMemory(1500),
    });
    const noWall = broadcast({
      ...shared,
      probe: new VisibilityProbe({ raycaster: wallRaycaster(10_000) }),
      memory: new VisibilityMemory(1500),
    });
    expect(wallhack.bytes).toBeLessThan(noWall.bytes);
    expect(noWall.entityIds).toContain('target');
  });

  it('still sends the viewer\'s own entity, because a ray from inside the target sees nothing', () => {
    const result = broadcast({
      entities: [playerEntity('viewer', -35)],
      probe: new VisibilityProbe({ raycaster: wallRaycaster(0) }),
      memory: new VisibilityMemory(1500),
      nowMs: 10_000,
    });
    expect(result.entityIds).toContain('viewer');
  });

  it('replicates a player in clear view, so the gate is a filter and not a mute', () => {
    const result = broadcast({
      entities: [playerEntity('viewer', -35), playerEntity('target', 35)],
      probe: new VisibilityProbe({ raycaster: wallRaycaster(10_000) }),
      memory: new VisibilityMemory(1500),
      nowMs: 10_000,
    });
    expect(result.entityIds).toContain('target');
  });

  it('keeps a target alive across the grace window instead of strobing it', () => {
    const probe = new VisibilityProbe({ raycaster: wallRaycaster(10_000) });
    const memory = new VisibilityMemory(1500);
    const entities = [playerEntity('viewer', -35), playerEntity('target', 35)];

    // Visible at t=0.
    expect(broadcast({ entities, probe, memory, nowMs: 10_000 }).entityIds).toContain('target');

    // A wall appears in front of them. Within the grace window the target is
    // still replicated — dropping it here would DELETE the client-side entity and
    // recreate it, once per tick, for a player standing still.
    const walled = new VisibilityProbe({ raycaster: wallRaycaster(0) });
    expect(broadcast({ entities, probe: walled, memory, nowMs: 10_800 }).entityIds).toContain('target');

    // Past the window, it stops.
    expect(broadcast({ entities, probe: walled, memory, nowMs: 12_000 }).entityIds).not.toContain('target');
  });

  it('applies the gate per viewer, so one player looking away does not blind another', () => {
    const probe = new VisibilityProbe({ raycaster: wallRaycaster(0) });
    const memory = new VisibilityMemory(1500);
    const entities = [playerEntity('a', -35), playerEntity('b', 35), playerEntity('c', -10)];

    // 'b' is behind the wall from 'a' but in the open from 'c'. Both payloads are
    // produced in the same broadcast; the memory must key on the viewer.
    const sent: Array<{ playerId: string; entityIds: string[] }> = [];
    broadcastWorldDelta({
      tick: 1,
      timestamp: 10_000,
      round: null,
      events: [],
      players: [
        { id: 'a', position: { x: -35, y: 0, z: 0 } },
        { id: 'c', position: { x: -10, y: 0, z: 0 } },
      ],
      entities: entities as never,
      snapshots: new Map(),
      snapshotDiagnostics: createInitialSnapshotDiagnostics(),
      relevanceRadius: 0,
      canSendToPlayer: () => true,
      sendToPlayer: (player, payload) => {
        sent.push({ playerId: player.id, entityIds: JSON.parse(payload.toString()).entities.map((e: { id: string }) => e.id) });
      },
      lastProcessedInputSeqForPlayer: () => 0,
      lastProcessedInputTickForPlayer: () => 0,
      cloneStatusMovementModifier: (modifier) => modifier,
      statusMovementModifiersEqual: () => true,
      visibility: { probe, memory, nowMs: () => 10_000 },
    });

    const fromA = sent.find((s) => s.playerId === 'a')!;
    const fromC = sent.find((s) => s.playerId === 'c')!;
    expect(fromA.entityIds).not.toContain('b');
    // 'b' is at x=35, the wall is at x=0, and 'c' is at x=-10: blocked too. What
    // must differ is that 'c' sees 'a', which the memory would deny had 'a's
    // history leaked across viewers.
    expect(fromC.entityIds).toContain('a');
  });

  it('behaves exactly as before when no visibility is supplied', () => {
    // The pre-point-17 path, still reachable: a caller that passes no probe gets
    // the unconditional player include. This is what keeps every other snapshot
    // test in the suite describing the old filter.
    const sent: Array<string | Buffer> = [];
    broadcastWorldDelta({
      tick: 1,
      timestamp: 10_000,
      round: null,
      events: [],
      players: [VIEWER],
      entities: [playerEntity('viewer', -35), playerEntity('target', 35)] as never,
      snapshots: new Map(),
      snapshotDiagnostics: createInitialSnapshotDiagnostics(),
      relevanceRadius: 0,
      canSendToPlayer: () => true,
      sendToPlayer: (_p, payload) => { sent.push(payload); },
      lastProcessedInputSeqForPlayer: () => 0,
      lastProcessedInputTickForPlayer: () => 0,
      cloneStatusMovementModifier: (modifier) => modifier,
      statusMovementModifiersEqual: () => true,
    });
    expect(JSON.parse(sent[0].toString()).entities.map((e: { id: string }) => e.id)).toContain('target');
  });
});