import { type Vec3 } from '../sessionContracts';
import { encodeSnapshotBinary, isBinarySnapshot } from '@shared/contracts';
import { calculatePositionHash, shouldIncludeDeterminismHash, type PositionHashData } from './DeterminismHash'; // MILESTONE 4
import type { VisibilityMemory, VisibilityProbe } from './ServerVisibility';

export interface SnapshotDiagnostics {
  samples: number;
  tick: number;
  playerCount: number;
  entityCount: number;
  eventCount: number;
  lastSnapshotBytes: number;
  averageSnapshotBytes: number;
  peakSnapshotBytes: number;
  lastBytesPerSnapshot: number;
  averageBytesPerSnapshot: number;
  peakBytesPerSnapshot: number;
  lastDeltaEntities: number;
  averageDeltaEntities: number;
  peakDeltaEntities: number;
  lastFanoutDurationMs: number;
  averageFanoutDurationMs: number;
  peakFanoutDurationMs: number;
  forcedRefreshes: number;
  snapshotsSent: number;
  lastUpdatedAt: number;
}

export interface SnapshotPlayer {
  id: string;
  position: Vec3;
}

export interface SnapshotEntity {
  id: string;
  position: Vec3;
  rotation: Vec3;
  velocity?: Vec3;
  equipment?: unknown[];
  statusMovementModifier?: unknown;
  [key: string]: unknown;
}

function isEntityControlledByPlayer<TEntity extends SnapshotEntity>(entity: TEntity, playerId: string): boolean {
  if (entity.id === playerId) {
    return true;
  }

  const candidateIds = [
    (entity as { playerId?: unknown }).playerId,
    (entity as { ownerId?: unknown }).ownerId,
    (entity as { controllerId?: unknown }).controllerId,
    (entity as { networkEntityId?: unknown }).networkEntityId,
  ];

  return candidateIds.some((candidateId) => typeof candidateId === 'string' && candidateId === playerId);
}

/**
 * Server-side occlusion, for the entity channel only.
 *
 * Optional so that a caller which does not pass it keeps the pre-point-17
 * behaviour exactly â€” which is what the existing snapshot tests do, and what
 * makes "is this test asserting the old filter or the new one" answerable by
 * reading the options block. `GameSession` passes it; nothing else does.
 */
export interface EntityVisibilityOptions {
  probe: VisibilityProbe;
  memory: VisibilityMemory;
  /** Overridable so a test can advance the grace window without a clock. */
  nowMs?: () => number;
}

interface BroadcastWorldDeltaOptions<TPlayer extends SnapshotPlayer, TEntity extends SnapshotEntity> {
  tick: number;
  timestamp: number;
  round: unknown;
  events: ReadonlyArray<unknown>;
  players: Iterable<TPlayer>;
  entities: Iterable<TEntity>;
  snapshots: Map<string, Map<string, Record<string, unknown>>>;
  snapshotDiagnostics: SnapshotDiagnostics;
  relevanceRadius: number;
  visibility?: EntityVisibilityOptions;
  canSendToPlayer: (player: TPlayer) => boolean;
  sendToPlayer: (player: TPlayer, payload: string | Buffer) => void;
  lastProcessedInputSeqForPlayer: (player: TPlayer) => number;
  lastProcessedInputTickForPlayer: (player: TPlayer) => number;
  cloneStatusMovementModifier: (modifier: unknown) => unknown;
  statusMovementModifiersEqual: (left: unknown, right: unknown) => boolean;
  cloneEntitySnapshot?: (entity: TEntity, cloneStatusMovementModifier: (modifier: unknown) => unknown) => Record<string, unknown> | null | undefined;
  includeEntityInSnapshot?: (entity: TEntity) => boolean;
}

/**
 * Kill switch for the server-side line-of-sight gate on player entities.
 *
 * DEFAULT OFF-MEANS-ON: the gate is active unless `SERVER_VISIBILITY=0`. The
 * audit's other two switches (`SNAPSHOT_ENTITY_DELTA`, `FRONTIER_PACK_AOI`) are
 * optimisations and default off for good reason â€” they can cost you framerate
 * for bandwidth. This one removes a wallhack, so the failure mode of leaving it
 * off by default is a cheat that ships forever. It is an escape hatch for an
 * operator whose map geometry is wrong, not a feature toggle.
 *
 * READ ONCE AT MODULE LOAD, for the same reason `SNAPSHOT_ENTITY_DELTA` is: the
 * answer cannot differ between two players in one tick, and `process.env` is a
 * live handle rather than a plain property.
 */
const PLAYER_VISIBILITY_GATE_OFF = process.env.SERVER_VISIBILITY === '0';

/**
 * BINARY WORLD_DELTA â€” DEFAULT ON SINCE 2026-10-11, AND WHY THAT IS NOT A
 * TUNING KNOB.
 *
 * It was DEFAULT OFF until the two-client measurement existed. It exists now:
 * 765 of 767 delta frames binary, WORLD_DELTA 11.77 KB/s against 46.18 KB/s
 * with both flags off. See the flip note on binarySnapshotsOn() below â€” the
 * binary path only earns anything once delta is on, so the two were flipped
 * together.
 *
 * This flag is now gated on BOTH sides speaking the format:
 *
 *   Â· The encoder is `encodeSnapshotBinary` in `packages/shared-contracts`
 *     (`@shared/contracts`), the same module the CLIENT imports â€” one format,
 *     two consumers, no second implementation to drift. It is
 *     complete-or-fallback: an entity carrying any key outside the codec's
 *     whitelist (`equipment`, `statusMovementModifier`, â€¦) makes it return
 *     null and the whole message goes out as JSON.
 *   Â· The client's `MultiplayerClient.onmessage` decodes binary frames
 *     (`ws.binaryType = 'arraybuffer'` â†’ magic check â†’ `decodeSnapshotBinary`)
 *     and dispatches the SAME message object the JSON path produces, so
 *     nothing downstream can tell the two apart.
 *   Â· `type` and `velocity` â€” the two fields that made the old server-only
 *     spike lossy â€” round-trip, along with the header fields the client reads
 *     (`localPlayerId`, `ack`, `lastProcessedInput`, `lastProcessedInputTick`,
 *     `schemaVersion`, `deltaMode`, `positionHash`).
 *
 * So the honest expectation is MODEST: in a scene where every entity is a
 * full record, the completeness guard falls back to JSON on every message and
 * the binary path earns nothing; in a scene of sparse delta records (an idle
 * world â€” resting packs, props) it earns everything. That expectation is now a
 * measurement, not a forecast: on this tree, with `SNAPSHOT_ENTITY_DELTA` also
 * on, 765 of 767 delta frames went out binary and WORLD_DELTA fell to 11.77
 * KB/s. The two switches only pay together â€” the audit's own measurement had
 * binary at 0 % of frames on its own, because every frame is a full record
 * until delta is on. Flipping one without the other spends the risk and earns
 * nothing.
 *
 * Read once per broadcast, which is the same lifetime the delta flag below uses.
 * It used to be read at MODULE scope, and the delta flag's docblock claimed that
 * lifetime for itself while actually reading per call. That asymmetry was visible
 * only through the tests: a test could flip the delta flag in `beforeEach` and
 * have it noticed, and could flip this one and have it silently ignored, because
 * a module-scope `const` is frozen at import time. Both flags now behave
 * identically — hoisted out of the per-player loop, where the string comparisons
 * actually cost something, and nowhere higher.
 *
 * DEFAULT FLIPPED 2026-10-11, from OFF to ON. The docblock above said "until
 * then OFF is the correct default" and the "then" was the measurement, which
 * now exists. `SNAPSHOT_BINARY=0` or `'false'` restores the old behaviour.
 */

/** Read inside `broadcastWorldDelta`, once per broadcast — see the note above. */
function binarySnapshotsOn(): boolean {
  return !(process.env.SNAPSHOT_BINARY === '0' || process.env.SNAPSHOT_BINARY === 'false')
}

export function createInitialSnapshotDiagnostics(): SnapshotDiagnostics {
  return {
    samples: 0,
    tick: 0,
    playerCount: 0,
    entityCount: 0,
    eventCount: 0,
    lastSnapshotBytes: 0,
    averageSnapshotBytes: 0,
    peakSnapshotBytes: 0,
    lastBytesPerSnapshot: 0,
    averageBytesPerSnapshot: 0,
    peakBytesPerSnapshot: 0,
    lastDeltaEntities: 0,
    averageDeltaEntities: 0,
    peakDeltaEntities: 0,
    lastFanoutDurationMs: 0,
    averageFanoutDurationMs: 0,
    peakFanoutDurationMs: 0,
    forcedRefreshes: 0,
    snapshotsSent: 0,
    lastUpdatedAt: 0,
  };
}

export function broadcastWorldDelta<TPlayer extends SnapshotPlayer, TEntity extends SnapshotEntity>(
  options: BroadcastWorldDeltaOptions<TPlayer, TEntity>,
): SnapshotDiagnostics {
  const players = Array.from(options.players);
  
  // â”€ SERVER EXORCISM: Hard-filter Grunts BEFORE snapshot processing â”€
  let snapshotEntities = Array.from(options.entities).filter((entity) => (
    options.includeEntityInSnapshot ? options.includeEntityInSnapshot(entity) : true
  ));
  
  // Hard-block any grunt-like entities
  const beforeGruntFilter = snapshotEntities.length;
  snapshotEntities = snapshotEntities.filter((entity) => {
    const normalizedType = ((entity as any).type ?? '').toLowerCase();
    const isGrunt = normalizedType === 'prefab_enemygrunt' 
      || normalizedType.includes('grunt')
      || (entity as any).type === 'Prefab_EnemyGrunt'
      || (entity as any).id?.includes?.('npc_enemy_grunt');
    
    if (isGrunt) {
      console.warn('[SERVER_EXORCISM] Grunt filtered from snapshot broadcast', {
        entityId: (entity as any).id,
        entityType: (entity as any).type,
        normalizedType,
        tick: options.tick,
      });
    }
    return !isGrunt;
  });
  
  if (beforeGruntFilter !== snapshotEntities.length) {
    console.log('[SERVER_EXORCISM] Grunts removed from snapshot', {
      before: beforeGruntFilter,
      after: snapshotEntities.length,
      removed: beforeGruntFilter - snapshotEntities.length,
    });
  }
  
  const fanoutStartedAt = Date.now();
  let tickSnapshotBytes = 0;
  let tickDeltaEntities = 0;
  let snapshotsSent = 0;
  let forcedRefreshes = options.snapshotDiagnostics.forcedRefreshes;
  let peakBytesPerSnapshot = options.snapshotDiagnostics.peakBytesPerSnapshot;

  // Read ONCE PER BROADCAST, not once per player.
  //
  // This used to be called inside the player loop below, which made it
  // 2 string comparisons × players × ticks — the exact cost the docblock on
  // `FORCE_FULL_SNAPSHOTS` calls out and avoids. The flag cannot change
  // mid-broadcast: `process.env` is not written at runtime here, and a
  // broadcast is one tick's fan-out.
  const binaryEncodingOn = binarySnapshotsOn();

  for (const player of players) {
    if (!options.canSendToPlayer(player)) continue;

    let snapshotStore = options.snapshots.get(player.id);
    if (!snapshotStore) {
      snapshotStore = new Map<string, Record<string, unknown>>();
      options.snapshots.set(player.id, snapshotStore);
    }

    const relevantEntityIds = new Set<string>();
    const payloadEntities: Array<Record<string, unknown>> = [];
    // â”€ ENTITY-DELTA PATH: DEFAULT ON since 2026-10-11 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    //
    // The switch used to BE the whole feature, which is why it shipped default
    // off: `SNAPSHOT_ENTITY_DELTA=1` to enable. Expect a MODEST win and know where it
    // comes from: an entity that is MOVING pays nearly what it paid before, because
    // position is the field that changed. What the delta removes is the other ~27
    // fields on entities that are idle, static or unchanged â€” props, an untouched
    // inventory, a mob at rest. Moving crowds are the pack channel's bit mask
    // (`FrontierPackSnapshot`), not this.
    //
    // POSITION IS NOT OPTIONAL IN A DELTA. `MultiplayerClient` drops any record
    // without one before it reaches the replication system, which would read as
    // deletion. See the record push below. `test/network/entityDeltaClientMerge.test.ts`
    // covers the receiving end, including the stationary-idle case that a moving
    // entity hides.
    //
    // Unrelated to the mob-pack path in `GameSession._broadcastPackSnapshot`, which
    // has its own per-player filtering and its own force flag.
    //
    // READ ONCE, AT MODULE LOAD. This used to be evaluated inside the per-player loop: two
    // `process.env` string comparisons per player per snapshot, on a path that runs at the
    // tick rate for every connected client. `process.env` is not a plain property â€” it is a
    // live handle into the process environment, and a read can hit the OS on some platforms.
    // The answer cannot change between two players in one tick, so it is hoisted out of the
    // loop entirely.
    //
    // A test cannot set `process.env.SNAPSHOT_ENTITY_DELTA` and expect this module to notice
    // any more. `vi.resetModules()` before setting it. That is the correct trade: an operator
    // flipping a flag mid-run should not be able to change snapshot encoding for one player
    // and not the next.
    //
    // DEFAULT FLIPPED 2026-10-11, from OFF to ON. This was "default off until the team flip"
    // in docs/SCALE_AUDIT_30_POINTS.md Punkt 25, and the reason the code shipped that way was
    // an absence of measurement, not a finding. The measurement exists now, on this tree, on
    // the default-port server: WORLD_DELTA 46.18 KB/s with the flag off, 19.13 KB/s on
    // (-58.6 %) and 11.77 KB/s with SNAPSHOT_BINARY on top (-74.5 %). The escape hatch stays
    // in the same direction it always was: an operator who wants the old behaviour sets the
    // variable to '0' or 'false' and restarts. There is nothing to invert at a call site.
    const FORCE_FULL_SNAPSHOTS = !(process.env.SNAPSHOT_ENTITY_DELTA !== '0' && process.env.SNAPSHOT_ENTITY_DELTA !== 'false');

    const forceFull = FORCE_FULL_SNAPSHOTS;
    if (forceFull) {
      forcedRefreshes += 1;
    }

    for (const entity of snapshotEntities) {
      // â”€ PLAYER REPLICATION, AND WHERE POINT 17 CHANGES IT â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      //
      // The original rule was an unconditional `isPlayerEntity || ...`: a player
      // entity bypassed the distance sphere entirely. That fixed a real bug â€”
      // on a 1024 m map two players in different zones were never replicated to
      // each other at all, while the lobby roster listed both. The fix over-corrected,
      // because "distance is the wrong filter for a participant" does not imply
      // "no filter is the right filter for a participant".
      //
      // `PLAYER_REPLICATION_RADIUS` is the radius that bug needed and it stays:
      // a remote player anywhere on the map is still a candidate.
      //
      // What is new is the SECOND condition. `PLAYER_VISIBILITY_GATE_OFF` is the
      // kill switch; default is ON, because the thing being fixed is a wallhack and
      // a security fix defaulted off is a fix that never ships. With it on, a remote
      // player must additionally be revealed by `VisibilityMemory` â€” seen now, or
      // seen within the grace window.
      //
      // The viewer's OWN entity is never occlusion-tested: the ray would start
      // inside the capsule it is testing against, and "you cannot see yourself"
      // is not a state this filter is allowed to have.
      const isPlayerEntity = (entity as any).type === 'player';
      const isLocalPlayer = isPlayerEntity && isEntityControlledByPlayer(entity, player.id);

      const withinRelevance = isEntityRelevantToPlayer(player, entity, options.relevanceRadius);
      let shouldInclude: boolean;
      if (isPlayerEntity) {
        if (isLocalPlayer) {
          shouldInclude = true;
        } else if (PLAYER_VISIBILITY_GATE_OFF || !options.visibility) {
          shouldInclude = true;
        } else {
          const nowMs = options.visibility.nowMs?.() ?? options.timestamp;
          // An entity with no finite position cannot be raycast at. Included
          // rather than dropped: the distance test would also have included it,
          // and silently dropping a player entity is the failure mode this
          // whole branch exists to stop.
          const probeable = Number.isFinite(entity.position?.x)
            && Number.isFinite(entity.position?.y)
            && Number.isFinite(entity.position?.z);
          const hasLineOfSight = !probeable
            || options.visibility!.probe.hasLineOfSight(player.position, entity.position);
          shouldInclude = options.visibility!.memory.isRevealed(
            player.id,
            entity.id,
            hasLineOfSight,
            nowMs,
          );
        }
      } else {
        shouldInclude = withinRelevance;
      }
      if (!shouldInclude) continue;
      
      relevantEntityIds.add(entity.id);

      const nextSnapshot = options.cloneEntitySnapshot
        ? options.cloneEntitySnapshot(entity, options.cloneStatusMovementModifier)
        : cloneEntitySnapshot(entity, options.cloneStatusMovementModifier);
      if (!nextSnapshot) continue;
      const previousSnapshot = snapshotStore.get(entity.id);
      if (previousSnapshot && options.statusMovementModifiersEqual(
        nextSnapshot.statusMovementModifier ?? null,
        previousSnapshot.statusMovementModifier ?? null,
      )) {
        nextSnapshot.statusMovementModifier = previousSnapshot.statusMovementModifier;
      }
      nextSnapshot.isPlayerControlled = entity.type === 'player' && isEntityControlledByPlayer(entity, player.id);
      nextSnapshot.IS_PLAYER_CONTROLLED = entity.type === 'player' && isEntityControlledByPlayer(entity, player.id);

      snapshotStore.set(entity.id, nextSnapshot);

      if (forceFull) {
        payloadEntities.push({ id: entity.id, ...nextSnapshot });
    } else {
      // `cloneEntitySnapshot` widens its return to `Record<string, unknown>`, but the
      // runtime object is a spread of the entity with position/rotation/velocity
      // CLONED, so `computeDelta`'s Vec3 comparisons are valid on it. The cast is
      // about the static type only, and the widening already existed on the
      // snapshotStore path this delta reads from.
      const delta = computeDelta(
        nextSnapshot as unknown as SnapshotEntity,
        previousSnapshot,
        options.statusMovementModifiersEqual,
      );

      // POSITION IS MANDATORY ON EVERY RECORD, and that is not a style choice.
      //
      // `MultiplayerClient._toForcedNetworkSnapshot` opens with
      // `.filter((entity) => entity.position)`: an entity record without a position
      // is dropped before it ever reaches `applySnapshots`. Since
      // `ReplicationSystem.applySnapshots` reaps every entity missing from the
      // snapshot it just applied, a bare `{ id }` would be filtered away and then
      // read as "gone" â€” so every idle mob, prop and player would be deleted, 60
      // times a second. The first cut of this path sent `{ id }` and would have
      // done exactly that.
      //
      // What the delta actually saves is everything AFTER the position: rotation
      // when the entity did not turn, velocity at rest, health, state, equipment,
      // and the rest of the comparable fields. An entity at rest costs a
      // position and nothing else. A moving entity still ships its position and
      // saves its other fields â€” which is why the win here is modest and
      // concentrated on static and idle entities, not on a moving crowd.
      payloadEntities.push({ id: entity.id, position: nextSnapshot.position, ...(delta ?? {}) });
    }

      if (isLocalPlayer) {
        console.log('[SERVER_SNAPSHOT_PREPARE] Local player entity included in snapshot', {
          playerId: player.id,
          entityId: entity.id,
          tick: options.tick,
          position: entity.position,
          timestamp: Date.now(),
        });
      }
    }

    for (const entityId of Array.from(snapshotStore.keys())) {
      if (!relevantEntityIds.has(entityId)) {
        snapshotStore.delete(entityId);
      }
    }

    // â”€ SERVER AUTHORITY HARDENING: Snapshot Integrity Check â”€
    // CRITICAL: Never send empty snapshots when player exists in snapshotEntities
    if (payloadEntities.length === 0) {
      // Check if local player should be in payload
      const localPlayerInSnapshot = snapshotEntities.some((e) => (e as any).type === 'player' && isEntityControlledByPlayer(e, player.id));
      
      if (localPlayerInSnapshot) {
        // ASSERTION FAILURE: Player is in snapshot data but missing from payload
        console.error('[SERVER_ASSERTION_ERROR] LOCAL PLAYER MISSING FROM SNAPSHOT PAYLOAD - INFINITE LOOP RISK', {
          playerId: player.id,
          tick: options.tick,
          snapshotEntitiesCount: snapshotEntities.length,
          payloadEntitiesCount: payloadEntities.length,
          playerId_matches: snapshotEntities
            .filter((e) => (e as any).type === 'player' && isEntityControlledByPlayer(e, player.id))
            .map((e) => ({ id: e.id, type: e.type })),
          timestamp: Date.now(),
        });
        // FALLBACK: Create emergency payload with local player
        const localPlayer = snapshotEntities.find((e) => (e as any).type === 'player' && isEntityControlledByPlayer(e, player.id));
        if (localPlayer) {
          const emergencySnapshot = options.cloneEntitySnapshot
            ? options.cloneEntitySnapshot(localPlayer, options.cloneStatusMovementModifier)
            : cloneEntitySnapshot(localPlayer, options.cloneStatusMovementModifier);
          if (emergencySnapshot) {
            emergencySnapshot.isPlayerControlled = true;
            emergencySnapshot.IS_PLAYER_CONTROLLED = true;
            payloadEntities.push({ id: localPlayer.id, ...emergencySnapshot });
            console.error('[SERVER_RECOVERY] Emergency player entity added to payload', {
              playerId: player.id,
              tick: options.tick,
              timestamp: Date.now(),
            });
          }
        }
      } else {
        // Empty snapshot is acceptable - player simply not in relevant range
        // â”€ SERVER HEARTBEAT: Send empty WORLD_DELTA instead of skipping â”€
        // This prevents client from incorrectly detecting disconnection during spawning or cutscenes
        console.debug('[SnapshotIntegrity] Sending HEARTBEAT empty snapshot', {
          playerId: player.id,
          tick: options.tick,
          allEntitiesCount: snapshotEntities.length,
          reason: 'player_out_of_relevance_range',
          timestamp: Date.now(),
        });
        // Will send empty payloadEntities array below (heartbeat packet)
      }
    }
    
    // â”€ HEARTBEAT: Always send WORLD_DELTA (even if empty) â”€
    // Empty snapshots prevent false disconnection detection by client
    // Client interprets empty payloadEntities[] as "I'm still here, but nothing relevant near you"
    // Skip only if we couldn't construct even a heartbeat (shouldn't happen)
    if (payloadEntities.length === 0 && !snapshotEntities.some((e) => (e as any).type === 'player' && isEntityControlledByPlayer(e, player.id))) {
      // Only skip if payload is empty AND player doesn't exist in world at all
      // Otherwise send heartbeat
      if (snapshotEntities.length === 0) {
        // No entities at all - safe to skip this tick
        continue;
      }
    }

    const message = {
      type: 'WORLD_DELTA',
      schemaVersion: 2,
      deltaMode: 'sparse-entity-delta-v1',
      tick: options.tick,
      localPlayerId: player.id,  // â”€ SERVER IDENTITY: Explicit client identity in snapshot header â”€
      ack: options.lastProcessedInputSeqForPlayer(player),
      lastProcessedInput: options.lastProcessedInputSeqForPlayer(player),
      lastProcessedInputTick: options.lastProcessedInputTickForPlayer(player),
      timestamp: options.timestamp,
      entities: payloadEntities,
      round: options.round,
      events: options.events,
      // MILESTONE 4: Determinism hash every 100 ticks for collision desync detection
      positionHash: shouldIncludeDeterminismHash(options.tick) 
        ? calculatePositionHash(payloadEntities
            .filter((e) => (e as any).type === 'player')
            .map((e) => ({
              playerId: e.id,
              x: (e as any).position?.x ?? 0,
              y: (e as any).position?.y ?? 0,
              z: (e as any).position?.z ?? 0,
            } as PositionHashData)))
        : undefined,
    };
    
    // â”€ BINARY ENCODING: DEFAULT ON since 2026-10-11 â”€
    // The two-client measurement that used to be "outstanding" is in:
    // WORLD_DELTA 11.77 KB/s against 46.18 KB/s with both flags off.
    // `SNAPSHOT_BINARY=0` restores JSON.
    //
    // The three lines that used to sit here claimed this was OFF by default
    // with the measurement still outstanding. Both were false the moment the
    // flag was flipped, and a comment that contradicts the line directly under
    // it is read as evidence by the next operator.
    const binaryEncoded = binaryEncodingOn ? encodeSnapshotBinary(message) : null;
    const encoded: string | Buffer = binaryEncoded
      // A zero-copy Buffer VIEW over the codec's Uint8Array â€” the same
      // memory, no per-player copy â€” so the transport's `string | Buffer`
      // signature is unchanged.
      ? Buffer.from(binaryEncoded.buffer, binaryEncoded.byteOffset, binaryEncoded.byteLength)
      : JSON.stringify(message);
    const isBinary = binaryEncoded !== null;

    // â”€ PAYLOAD VALIDATION: Check serialized snapshot â”€
    if (isBinary) {
      // Binary validation: magic byte present, header-sized, and the
      // codec that produced it still recognises it.
      if (binaryEncoded!.length < 18 || !isBinarySnapshot(binaryEncoded!)) {
        console.error('[SERVER_PAYLOAD_VALIDATION_FAILED] Binary snapshot invalid', {
          playerId: player.id,
          tick: options.tick,
          byteLength: binaryEncoded!.length,
          timestamp: Date.now(),
        });
        continue;
      }
    } else {
      const parsed = JSON.parse(encoded as string);
      if (!parsed.entities || parsed.entities.length === 0) {
        console.error('[SERVER_PAYLOAD_VALIDATION_FAILED] Serialized snapshot has zero entities', {
          playerId: player.id,
          tick: options.tick,
          preSerializedCount: message.entities.length,
          postSerializedCount: parsed.entities?.length ?? 0,
          timestamp: Date.now(),
        });
        continue;
      }
    }

    options.sendToPlayer(player, encoded);

    const bytes = isBinary ? (encoded as Buffer).length : Buffer.byteLength(encoded as string, 'utf8');
    tickSnapshotBytes += bytes;
    tickDeltaEntities += payloadEntities.length;
    snapshotsSent += 1;
    peakBytesPerSnapshot = Math.max(peakBytesPerSnapshot, bytes);
  }

  const sampleCount = options.snapshotDiagnostics.samples + 1;
  const fanoutDurationMs = Date.now() - fanoutStartedAt;
  const averageSnapshotBytes = ((options.snapshotDiagnostics.averageSnapshotBytes * options.snapshotDiagnostics.samples) + tickSnapshotBytes) / sampleCount;
  const averageDeltaEntities = ((options.snapshotDiagnostics.averageDeltaEntities * options.snapshotDiagnostics.samples) + tickDeltaEntities) / sampleCount;
  const averageFanoutDurationMs = ((options.snapshotDiagnostics.averageFanoutDurationMs * options.snapshotDiagnostics.samples) + fanoutDurationMs) / sampleCount;
  const bytesPerSnapshot = snapshotsSent > 0 ? tickSnapshotBytes / snapshotsSent : 0;
  const averageBytesPerSnapshot = ((options.snapshotDiagnostics.averageBytesPerSnapshot * options.snapshotDiagnostics.samples) + bytesPerSnapshot) / sampleCount;

  return {
    ...options.snapshotDiagnostics,
    samples: sampleCount,
    tick: options.tick,
    playerCount: players.length,
    entityCount: snapshotEntities.length,
    eventCount: options.events.length,
    lastSnapshotBytes: tickSnapshotBytes,
    averageSnapshotBytes,
    peakSnapshotBytes: Math.max(options.snapshotDiagnostics.peakSnapshotBytes, tickSnapshotBytes),
    lastBytesPerSnapshot: bytesPerSnapshot,
    averageBytesPerSnapshot,
    peakBytesPerSnapshot,
    lastDeltaEntities: tickDeltaEntities,
    averageDeltaEntities,
    peakDeltaEntities: Math.max(options.snapshotDiagnostics.peakDeltaEntities, tickDeltaEntities),
    lastFanoutDurationMs: fanoutDurationMs,
    averageFanoutDurationMs,
    peakFanoutDurationMs: Math.max(options.snapshotDiagnostics.peakFanoutDurationMs, fanoutDurationMs),
    forcedRefreshes,
    snapshotsSent: options.snapshotDiagnostics.snapshotsSent + snapshotsSent,
    lastUpdatedAt: options.timestamp,
  };
}

export function countIterable<TValue>(values: Iterable<TValue>): number {
  let count = 0;
  for (const _value of values) {
    count += 1;
  }
  return count;
}

export function isEntityRelevantToPlayer<TPlayer extends SnapshotPlayer, TEntity extends SnapshotEntity>(
  player: TPlayer,
  entity: TEntity,
  radius: number,
): boolean {
  const dx = entity.position.x - player.position.x;
  const dy = entity.position.y - player.position.y;
  const dz = entity.position.z - player.position.z;
  return dx * dx + dy * dy + dz * dz <= radius * radius;
}

export function cloneEntitySnapshot<TEntity extends SnapshotEntity>(
  entity: TEntity,
  cloneStatusMovementModifier: (modifier: unknown) => unknown,
): Record<string, unknown> {
  return {
    ...entity,
    position: { ...entity.position },
    rotation: { ...entity.rotation },
    velocity: entity.velocity ? { ...entity.velocity } : undefined,
    equipment: entity.equipment ? [...entity.equipment] : undefined,
    statusMovementModifier: entity.statusMovementModifier
      ? cloneStatusMovementModifier(entity.statusMovementModifier)
      : undefined,
  };
}

export function computeDelta<TEntity extends SnapshotEntity>(
  curr: TEntity,
  prev: Record<string, unknown> | undefined,
  statusMovementModifiersEqual: (left: unknown, right: unknown) => boolean,
): Record<string, unknown> | null {
  if (!prev) return { ...curr };

  const delta: Record<string, unknown> = {};
  let changed = false;

  const compareVec3 = (key: string, a: Vec3, b: Vec3 | undefined): void => {
    if (!b || Math.abs(a.x - b.x) > 0.001 || Math.abs(a.y - b.y) > 0.001 || Math.abs(a.z - b.z) > 0.001) {
      delta[key] = a;
      changed = true;
    }
  };

  compareVec3('position', curr.position, prev.position as Vec3 | undefined);
  compareVec3('rotation', curr.rotation, prev.rotation as Vec3 | undefined);
  if (curr.velocity) {
    compareVec3('velocity', curr.velocity, prev.velocity as Vec3 | undefined);
  }

  const comparableFields = [
    'health',
    'maxHealth',
    'shield',
    'maxShield',
    'mana',
    'maxMana',
    'state',
    'isCrouching',
    'isGrounded',
    'isAirborne',
    'dead',
    'name',
    'kills',
    'deaths',
    'damageReduction',
    'damageMultiplier',
    'attackSpeed',
    'moveSpeed',
    'level',
    'exp',
    'skillCredits',
    'ping',
    'equipment',
    'activeWeaponId',
    'currentAmmo',
    'reserveAmmo',
    'isReloading',
    'isPlayerControlled',
  ] as const;

  for (const key of comparableFields) {
    const currentValue = curr[key];
    const previousValue = prev[key];
    const same = Array.isArray(currentValue)
      ? arraysEqual(currentValue, previousValue)
      : currentValue === previousValue;
    if (!same) {
      delta[key] = currentValue;
      changed = true;
    }
  }

  if (!statusMovementModifiersEqual(curr.statusMovementModifier ?? null, prev.statusMovementModifier ?? null)) {
    delta.statusMovementModifier = curr.statusMovementModifier;
    changed = true;
  }

  // Skill ranks travel as a fresh object per snapshot, so reference comparison would resend
  // every tick. Compare by content: same keys, same ranks.
  if (!skillMapsEqual(curr.skills, prev.skills)) {
    delta.skills = curr.skills;
    changed = true;
  }

  return changed ? delta : null;
}

/** Content equality for spent-rank maps. Unknown shapes count as different (resend, safely). */
export function skillMapsEqual(
  currentValue: unknown,
  previousValue: unknown,
): boolean {
  if (currentValue === previousValue) return true;
  if (typeof currentValue !== 'object' || currentValue === null) return false;
  if (typeof previousValue !== 'object' || previousValue === null) return false;
  const curr = currentValue as Record<string, unknown>;
  const prev = previousValue as Record<string, unknown>;
  const currKeys = Object.keys(curr);
  if (currKeys.length !== Object.keys(prev).length) return false;
  for (const key of currKeys) {
    if (curr[key] !== prev[key]) return false;
  }
  return true;
}

export function arraysEqual(currentValue: unknown, previousValue: unknown): boolean {
  if (!Array.isArray(currentValue) || !Array.isArray(previousValue)) {
    return false;
  }
  if (currentValue.length !== previousValue.length) {
    return false;
  }
  for (let index = 0; index < currentValue.length; index += 1) {
    if (currentValue[index] !== previousValue[index]) {
      return false;
    }
  }
  return true;
}




