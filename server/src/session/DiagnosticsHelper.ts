import { WebSocket } from 'ws';
import { type RoundState, type Vec3 } from '../sessionContracts';
import { type EntityState } from '../core/GameSession';
import { isEntityAllowedForSnapshot } from './SnapshotFilter';

/**
 * Per-tick snapshot AUDIT logging. DEFAULT OFF — and this flag is a production
 * guard, not a debug convenience.
 *
 * The three diagnostics in the broadcast path (`dumpWorldState`,
 * `logSnapshotAudit`, and the snapshot-prepare log in GameSession) ran
 * unconditionally, which is once per tick per session — 60 times a second.
 * A persistent frontier OUTLIVES its population by design (see the session
 * lifetime branch in `index.ts`), so an abandoned one ticks forever: the log
 * reached **16 GB on a 19 GB disk in under two days** and the box went down
 * with a full filesystem, taking the game with it. Nothing in the test suite
 * could see it, because the cost only exists when a world is left running.
 *
 * `SNAPSHOT_AUDIT=1` restores the per-tick stream for a debug session.
 *
 * Read once at module load for the same reason the other switches are: the
 * answer cannot differ between two ticks, and `process.env` is a live handle.
 */
const SNAPSHOT_AUDIT_ON =
  process.env.SNAPSHOT_AUDIT === '1' || process.env.SNAPSHOT_AUDIT === 'true';

/**
 * The empty-world FATAL is the ONE line in this file that describes a real
 * broken state rather than a routine one, so it stays on when the audit is
 * off — but THROTTLED. At 60 Hz the same sentence every frame is not a
 * diagnostic, it is the disk-filler this module just stopped being.
 */
const EMPTY_WORLD_LOG_INTERVAL_MS = 60_000;
let lastEmptyWorldLogAt = 0;

/** Whether per-tick audit logging is on. Called from GameSession for its own stream. */
export function snapshotAuditEnabled(): boolean {
  return SNAPSHOT_AUDIT_ON;
}

export class DiagnosticsHelper {
  /**
   * Dump world state for debugging/auditing
   */
  static dumpWorldState(
    tick: number,
    entities: Map<string, EntityState>,
    players: Map<string, { id: string }>,
    worldObjects: Map<string, unknown>,
    prefix: string = 'WORLD_STATE',
  ): void {
    if (!SNAPSHOT_AUDIT_ON) return;
    const allEntities = Array.from(entities.values());
    const playerEntities = allEntities.filter((e) => (e as any).type === 'player');
    const nonPlayerEntities = allEntities.filter((e) => (e as any).type !== 'player');
    
    console.log(`[SERVER_STATE_DUMP] ${prefix}`, {
      tick,
      totalEntities: entities.size,
      totalPlayers: players.size,
      playerEntitiesInState: playerEntities.length,
      nonPlayerEntitiesInState: nonPlayerEntities.length,
      playerList: Array.from(players.keys()),
      playerEntityIds: playerEntities.map(e => e.id),
      nonPlayerEntityTypes: Array.from(new Set(nonPlayerEntities.map(e => e.type))),
      worldObjects: worldObjects.size,
      timestamp: Date.now(),
    });
  }

  /**
   * Force full snapshot delivery to specific player
   */
  static forceFullSnapshot(
    targetPlayerId: string,
    targetPlayer: { ws: WebSocket | undefined | null },
    tick: number,
    entities: EntityState[],
    roundState: RoundState,
  ): void {
    if (!targetPlayer.ws || targetPlayer.ws.readyState !== WebSocket.OPEN) {
      console.warn('[SERVER_FORCE_SNAPSHOT] Target player not found or disconnected', {
        targetPlayerId,
        timestamp: Date.now(),
      });
      return;
    }

    const timestamp = Date.now();
    const entitiesToSnapshot = entities.filter((entity) => isEntityAllowedForSnapshot(entity));

    const payloadEntities: Array<Record<string, unknown>> = [];
    
    for (const entity of entitiesToSnapshot) {
      const nextSnapshot = {
        ...entity,
        position: { ...entity.position },
        rotation: { ...entity.rotation },
        velocity: entity.velocity ? { ...entity.velocity } : undefined,
        equipment: entity.equipment ? [...entity.equipment] : undefined,
        isPlayerControlled: entity.type === 'player' && entity.id === targetPlayerId,
        IS_PLAYER_CONTROLLED: entity.type === 'player' && entity.id === targetPlayerId,
      };
      payloadEntities.push({ ...nextSnapshot });
    }

    // ─ FORCE SNAPSHOT: Full snapshot with flag for client ─
    const message = {
      type: 'WORLD_DELTA',
      schemaVersion: 2,
      deltaMode: 'full-snapshot-force',
      isForcedFullSnapshot: true,  // ← FORCE FLAG: Client should reset state before processing
      forceFullSnapshotReason: 'server_initiated_state_sync',
      tick,
      localPlayerId: targetPlayerId,
      timestamp,
      entities: payloadEntities,
      round: roundState,
      events: [],
    };

    const encoded = JSON.stringify(message);
    targetPlayer.ws.send(encoded);

    console.log('[SERVER_FORCE_SNAPSHOT] Sent full snapshot to player', {
      targetPlayerId,
      entityCount: payloadEntities.length,
      messageSize: Buffer.byteLength(encoded, 'utf8'),
      tick,
      timestamp,
    });
  }

  /**
   * Log snapshot audit for consistency checking
   *
   * Off unless `SNAPSHOT_AUDIT=1` — see the module header for what the
   * unconditional version cost. The empty-world case is the exception: it is
   * a real defect signal (a snapshot with nothing in it means the registry
   * is gone), so it reports at most once a minute even with the audit off.
   */
  static logSnapshotAudit(
    source: string,
    tick: number,
    allEntities: EntityState[],
    entitiesToBroadcast: Array<EntityState | (EntityState & { isPlayerControlled?: boolean })>,
    localPlayerId: string | null = null,
  ): void {
    const now = Date.now();
    if (allEntities.length === 0) {
      if (now - lastEmptyWorldLogAt < EMPTY_WORLD_LOG_INTERVAL_MS) return;
      lastEmptyWorldLogAt = now;
      console.error('FATAL: Server WorldState is empty. Player registry missing?', {
        source,
        tick,
        timestamp: now,
        note: 'throttled to one per minute; set SNAPSHOT_AUDIT=1 for the full per-tick audit',
      });
      return;
    }

    if (!SNAPSHOT_AUDIT_ON) return;

    console.log('ServerWorldState: Total entities:', allEntities.length, {
      source,
      tick,
    });

    const playerEntities = entitiesToBroadcast.filter((entity) => entity.type === 'player');
    const npcEntities = entitiesToBroadcast.filter((entity) => entity.type !== 'player');
    console.log('[ServerSnapshotAudit]', {
      source,
      tick,
      totalEntities: allEntities.length,
      broadcastEntities: entitiesToBroadcast.length,
      playerEntities: playerEntities.length,
      npcEntities: npcEntities.length,
      localPlayerIncluded: localPlayerId ? entitiesToBroadcast.some((entity) => entity.id === localPlayerId) : null,
      playerEntityIds: playerEntities.map((entity) => entity.id),
      npcEntityTypes: npcEntities.map((entity) => entity.type),
      timestamp: Date.now(),
    });
  }
}
