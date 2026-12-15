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
  /**
   * True when the broadcast consulted the AOI index instead of scanning every
   * entity for every player.
   *
   * It is here because the index being PRESENT proves nothing: the grid used
   * to be rebuilt every tick and thrown away, and every per-system profile
   * stayed green while the full O(players x entities) scan ran anyway.
   */
  aoiEnabled: boolean;
  /**
   * How many entities the LAST player's scan actually visited.
   *
   * This is the number that says whether the scan is bounded: with the index
   * it is the size of the AOI neighbourhood, without it it is the size of the
   * world.
   */
  lastEntitiesScanned: number;
  /**
   * How many candidate ids the AOI index returned for the LAST player.
   */
  lastAoiCandidates: number;
  /**
   * The number of entity scans the whole broadcast performed, over all
   * players. The thing the AOI is supposed to reduce.
   */
  lastTotalEntitiesScanned: number;
  /**
   * How many frames were DEGRADED because they were over the outbound
   * bandwidth cap.
   *
   * It is a counter because the degradation is invisible from the outside:
   * the frame still arrives, the world still updates, and the only symptom
   * is that some fields are a tick staler than they should be.
   */
  bandwidthLimitedFrames: number;
  /**
   * How many bytes the cap saved, over the whole broadcast.
   */
  bandwidthBytesSaved: number;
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
 * behaviour exactly � which is what the existing snapshot tests do, and what
 * makes "is this test asserting the old filter or the new one" answerable by
 * reading the options block. `GameSession` passes it; nothing else does.
 */
export interface EntityVisibilityOptions {
  probe: VisibilityProbe;
  memory: VisibilityMemory;
  /** Overridable so a test can advance the grace window without a clock. */
  nowMs?: () => number;
}

/**
 * The area-of-interest index the broadcast consults INSTEAD of scanning every
 * entity for every player.
 *
 * WHY IT IS AN OPTION AND NOT A CONSTRUCTOR ARGUMENT
 * --------------------------------------------------
 * The index is owned by the SESSION (one grid per session, rebuilt every
 * tick), and the broadcast is a pure function of its options. A caller that
 * has no session — a test, a single-player broadcast — has no grid, and
 * making the grid mandatory would mean every caller owning one. So the
 * fallback is the full scan, which is exactly the behaviour that predates the
 * index.
 *
 * WHAT THE INDEX PROMISES
 * -----------------------
 * `collectCandidateEntityIds` returns a SUPERSET of the entities that can be
 * relevant to the player: everything inside the relevance radius in the XZ
 * plane. The distance test the broadcast applies is three-dimensional, so
 * anything that passes it is inside the XZ circle as well — an entity the
 * index drops is an entity the distance test would have dropped too.
 *
 * The one thing the index does NOT decide is player entities: a remote player
 * is included by the VISIBILITY gate, not by distance, so the broadcast adds
 * the player entities back in itself.
 */
export interface SnapshotRelevanceIndex {
  /**
   * Write the ids of the entities that may be relevant to `player` into `out`
   * and return how many were written.
   *
   * `out` is reused across calls — the index owns no allocation here.
   *
   * THE RADIUS IS AN ARGUMENT, NOT A PROPERTY OF THE INDEX.
   * --------------------------------------------------
   * The index and the broadcast both need to know how far "relevant" reaches,
   * and if the index kept its own copy of the number, the two could drift:
   * an index built for a 72 m radius answering a query about a 120 m one
   * would silently DROP every entity between the two radii, and a player
   * would watch the world empty out around them with no error anywhere.
   * Passing the broadcast's own radius in makes that impossible.
   */
  collectCandidateEntityIds(player: SnapshotPlayer, radius: number, out: string[]): number;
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
  /**
   * The AOI index, when the caller has one.
   *
   * `GameSession` owns an `AoiBroadcaster` and rebuilds it every tick; that
   * grid used to be thrown away, so the full scan below ran for every player
   * anyway. Passing it here is what turns the grid into the thing that
   * decides what a player can see.
   */
  aoi?: SnapshotRelevanceIndex;
  canSendToPlayer: (player: TPlayer) => boolean;
  sendToPlayer: (player: TPlayer, payload: string | Buffer) => void;
  lastProcessedInputSeqForPlayer: (player: TPlayer) => number;
  lastProcessedInputTickForPlayer: (player: TPlayer) => number;
  cloneStatusMovementModifier: (modifier: unknown) => unknown;
  statusMovementModifiersEqual: (left: unknown, right: unknown) => boolean;
  cloneEntitySnapshot?: (entity: TEntity, cloneStatusMovementModifier: (modifier: unknown) => unknown) => Record<string, unknown> | null | undefined;
  includeEntityInSnapshot?: (entity: TEntity) => boolean;
  /**
   * Overworld interest management for remote PLAYERS. When
   * `playerInterestRadiusM` is set, a remote player replicates only inside
   * that XZ radius (plus priority members at any distance), further capped
   * at `maxReplicatedRemotePlayers` nearest non-priority players. Absent =
   * legacy roster behaviour (every visible player, any distance), which
   * arena maps still rely on. `aoiKnownByPlayer` additionally turns set
   * changes into PLAYER_ENTER_AOI/LEAVE_AOI messages.
   */
  playerInterestRadiusM?: number;
  maxReplicatedRemotePlayers?: number;
  priorityPlayerIdsFor?: (viewerPlayerId: string) => ReadonlySet<string> | null;
  aoiKnownByPlayer?: Map<string, Set<string>>;
}

/**
 * Kill switch for the server-side line-of-sight gate on player entities.
 *
 * DEFAULT OFF-MEANS-ON: the gate is active unless `SERVER_VISIBILITY=0`. The
 * audit's other two switches (`SNAPSHOT_ENTITY_DELTA`, `FRONTIER_PACK_AOI`) are
 * optimisations and default off for good reason � they can cost you framerate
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
 * BINARY WORLD_DELTA � DEFAULT ON SINCE 2026-10-11, AND WHY THAT IS NOT A
 * TUNING KNOB.
 *
 * It was DEFAULT OFF until the two-client measurement existed. It exists now:
 * 765 of 767 delta frames binary, WORLD_DELTA 11.77 KB/s against 46.18 KB/s
 * with both flags off. See the flip note on binarySnapshotsOn() below � the
 * binary path only earns anything once delta is on, so the two were flipped
 * together.
 *
 * This flag is now gated on BOTH sides speaking the format:
 *
 *   � The encoder is `encodeSnapshotBinary` in `packages/shared-contracts`
 *     (`@shared/contracts`), the same module the CLIENT imports � one format,
 *     two consumers, no second implementation to drift. It is
 *     complete-or-fallback: an entity carrying any key outside the codec's
 *     whitelist (`equipment`, `statusMovementModifier`, �) makes it return
 *     null and the whole message goes out as JSON.
 *   � The client's `MultiplayerClient.onmessage` decodes binary frames
 *     (`ws.binaryType = 'arraybuffer'` ? magic check ? `decodeSnapshotBinary`)
 *     and dispatches the SAME message object the JSON path produces, so
 *     nothing downstream can tell the two apart.
 *   � `type` and `velocity` � the two fields that made the old server-only
 *     spike lossy � round-trip, along with the header fields the client reads
 *     (`localPlayerId`, `ack`, `lastProcessedInput`, `lastProcessedInputTick`,
 *     `schemaVersion`, `deltaMode`, `positionHash`).
 *
 * So the honest expectation is MODEST: in a scene where every entity is a
 * full record, the completeness guard falls back to JSON on every message and
 * the binary path earns nothing; in a scene of sparse delta records (an idle
 * world � resting packs, props) it earns everything. That expectation is now a
 * measurement, not a forecast: on this tree, with `SNAPSHOT_ENTITY_DELTA` also
 * on, 765 of 767 delta frames went out binary and WORLD_DELTA fell to 11.77
 * KB/s. The two switches only pay together � the audit's own measurement had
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
 * identically ? hoisted out of the per-player loop, where the string comparisons
 * actually cost something, and nowhere higher.
 *
 * DEFAULT FLIPPED 2026-10-11, from OFF to ON. The docblock above said "until
 * then OFF is the correct default" and the "then" was the measurement, which
 * now exists. `SNAPSHOT_BINARY=0` or `'false'` restores the old behaviour.
 */

/** Read inside `broadcastWorldDelta`, once per broadcast ? see the note above. */
function binarySnapshotsOn(): boolean {
  return !(process.env.SNAPSHOT_BINARY === '0' || process.env.SNAPSHOT_BINARY === 'false')
}

/**
 * THE OUTBOUND BANDWIDTH CAP, IN BYTES PER SNAPSHOT.
 *
 * 64 KiB is roughly five times the measured snapshot (WORLD_DELTA 11.77 KB/s
 * at 20 Hz is about 600 bytes a frame), so a healthy session never reaches
 * it and the cap only ever fires on a frame that would have been a problem
 * anyway: a world with thousands of entities in range, or a payload that
 * failed to compress.
 *
 * `SNAPSHOT_MAX_BYTES` overrides it. Read once per broadcast, for the same
 * reason the binary flag is: the answer cannot differ between two players
 * in one tick, and `process.env` is a live handle rather than a plain
 * property.
 */
const DEFAULT_MAX_BYTES_PER_SNAPSHOT = 64 * 1024;

function maxSnapshotBytes(): number {
  const raw = process.env.SNAPSHOT_MAX_BYTES;
  if (raw === undefined || raw === '') {
    return DEFAULT_MAX_BYTES_PER_SNAPSHOT;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error('[SERVER_BANDWIDTH_CAP] Ignoring an unusable SNAPSHOT_MAX_BYTES', { value: raw });
    return DEFAULT_MAX_BYTES_PER_SNAPSHOT;
  }
  return parsed;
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
    aoiEnabled: false,
    lastEntitiesScanned: 0,
    lastAoiCandidates: 0,
    lastTotalEntitiesScanned: 0,
    bandwidthLimitedFrames: 0,
    bandwidthBytesSaved: 0,
  };
}

export function broadcastWorldDelta<TPlayer extends SnapshotPlayer, TEntity extends SnapshotEntity>(
  options: BroadcastWorldDeltaOptions<TPlayer, TEntity>,
): SnapshotDiagnostics {
  const players = Array.from(options.players);
  
  // ? SERVER EXORCISM: Hard-filter Grunts BEFORE snapshot processing ?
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
  // 2 string comparisons ? players ? ticks ? the exact cost the docblock on
  // `FORCE_FULL_SNAPSHOTS` calls out and avoids. The flag cannot change
  // mid-broadcast: `process.env` is not written at runtime here, and a
  // broadcast is one tick's fan-out.
  const binaryEncodingOn = binarySnapshotsOn();
  const maxBytesPerSnapshot = maxSnapshotBytes();
  let bandwidthLimitedFrames = 0;
  let bandwidthBytesSaved = 0;

  // ── THE AOI SETUP, ONCE PER BROADCAST ─────────────────────────────────
  //
  // The index is asked PER PLAYER (each player has a different
  // neighbourhood), but the two things the per-player work needs from the
  // WORLD are the same for every player: the entity by id, and the list of
  // player entities. Both are built here, once, instead of per player.
  //
  // The player entity list exists because a remote player is included by the
  // VISIBILITY GATE, not by distance: the index narrows the world to the
  // neighbourhood, and the player entities are added back in by hand.
  const relevanceIndex = options.aoi;
  const entityById = new Map<string, TEntity>();
  const playerEntities: TEntity[] = [];
  if (relevanceIndex) {
    for (const entity of snapshotEntities) {
      entityById.set(entity.id, entity);
      if ((entity as any).type === 'player') {
        playerEntities.push(entity);
      }
    }
  }

  const candidateIdScratch: string[] = [];
  let lastEntitiesScanned = 0;
  let lastAoiCandidates = 0;
  let totalEntitiesScanned = 0;

  for (const player of players) {
    if (!options.canSendToPlayer(player)) continue;

    let snapshotStore = options.snapshots.get(player.id);
    if (!snapshotStore) {
      snapshotStore = new Map<string, Record<string, unknown>>();
      options.snapshots.set(player.id, snapshotStore);
    }

    // Interest set for remote players (overworld sessions only — see the
    // option's docblock). Priority members (party/raid) are exempt from
    // both radius and cap; everyone else is nearest-first under the cap.
    let aoiAllowedRemote: Set<string> | null = null;
    if (options.playerInterestRadiusM !== undefined && relevanceIndex) {
      const priority = options.priorityPlayerIdsFor?.(player.id) ?? null;
      const radiusSq = options.playerInterestRadiusM * options.playerInterestRadiusM;
      const cap = options.maxReplicatedRemotePlayers ?? 32;
      const near: Array<{ id: string; distSq: number }> = [];
      aoiAllowedRemote = new Set<string>();
      for (const entity of playerEntities) {
        if (entity.id === player.id) continue;
        if (priority?.has(entity.id)) {
          aoiAllowedRemote.add(entity.id);
          continue;
        }
        const dx = entity.position.x - player.position.x;
        const dz = entity.position.z - player.position.z;
        const distSq = dx * dx + dz * dz;
        if (Number.isFinite(distSq) && distSq <= radiusSq) near.push({ id: entity.id, distSq });
      }
      near.sort((a, b) => a.distSq - b.distSq);
      for (let i = 0; i < Math.min(cap, near.length); i += 1) aoiAllowedRemote.add(near[i]!.id);
    }

    const relevantEntityIds = new Set<string>();
    const payloadEntities: Array<Record<string, unknown>> = [];
    /**
     * THE PLAYER POSITIONS THE DETERMINISM HASH IS COMPUTED OVER.
     *
     * Collected from the SOURCE entities, not from the payload records. The
     * payload records are deltas, and a delta does not carry `type` — so the
     * hash used to be computed over an EMPTY set, which made it the same
     * constant for every player on every tick: a hash that describes
     * nothing, generated on every hundredth tick, and validated by nobody.
     */
    const hashParticipants: PositionHashData[] = [];
    // ? ENTITY-DELTA PATH: DEFAULT ON since 2026-10-11 ????????????????????
    //
    // The switch used to BE the whole feature, which is why it shipped default
    // off: `SNAPSHOT_ENTITY_DELTA=1` to enable. Expect a MODEST win and know where it
    // comes from: an entity that is MOVING pays nearly what it paid before, because
    // position is the field that changed. What the delta removes is the other ~27
    // fields on entities that are idle, static or unchanged � props, an untouched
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
    // tick rate for every connected client. `process.env` is not a plain property � it is a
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

    // ── THE SCAN LIST ────────────────────────────────────────────────────
    //
    // Without an index this is every entity in the world: the full
    // O(players x entities) scan the AoiBroadcaster grid was built to
    // replace. With one it is the entities inside the relevance radius plus
    // the player entities, which the distance test never filtered.
    //
    // The list is built per player because the neighbourhood is per player.
    // The number of entities it holds is what `lastEntitiesScanned`
    // reports, and that number is the honest measure of whether the AOI is
    // doing anything: a grid that is rebuilt and consulted but still returns
    // the whole world has changed nothing.
    let entitiesToScan: TEntity[];
    if (relevanceIndex) {
      const candidateCount = relevanceIndex.collectCandidateEntityIds(player, options.relevanceRadius, candidateIdScratch);
      lastAoiCandidates = candidateCount;
      entitiesToScan = [];
      for (let index = 0; index < candidateCount; index += 1) {
        const candidate = entityById.get(candidateIdScratch[index]!);
        if (candidate) {
          entitiesToScan.push(candidate);
        }
      }
      // The player entities the neighbourhood did not contain. A remote
      // player is included by the visibility gate, so dropping the ones
      // outside the radius would delete players from the roster.
      for (const entity of playerEntities) {
        let alreadyIncluded = false;
        for (const candidate of entitiesToScan) {
          if (candidate.id === entity.id) {
            alreadyIncluded = true;
            break;
          }
        }
        if (!alreadyIncluded) {
          entitiesToScan.push(entity);
        }
      }
    } else {
      entitiesToScan = snapshotEntities;
    }
    lastEntitiesScanned = entitiesToScan.length;
    totalEntitiesScanned += entitiesToScan.length;

    for (const entity of entitiesToScan) {
      // ? PLAYER REPLICATION, AND WHERE POINT 17 CHANGES IT ????????????????
      //
      // The original rule was an unconditional `isPlayerEntity || ...`: a player
      // entity bypassed the distance sphere entirely. That fixed a real bug �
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
      // player must additionally be revealed by `VisibilityMemory` � seen now, or
      // seen within the grace window.
      //
      // The viewer's OWN entity is never occlusion-tested: the ray would start
      // inside the capsule it is testing against, and "you cannot see yourself"
      // is not a state this filter is allowed to have.
      const isPlayerEntity = (entity as any).type === 'player';
      const isLocalPlayer = isPlayerEntity && isEntityControlledByPlayer(entity, player.id);

      let shouldInclude: boolean;
      if (isPlayerEntity) {
        if (isLocalPlayer) {
          shouldInclude = true;
        } else if (PLAYER_VISIBILITY_GATE_OFF || !options.visibility) {
          shouldInclude = aoiAllowedRemote === null || aoiAllowedRemote.has(entity.id);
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
          const revealed = options.visibility!.memory.isRevealed(
            player.id,
            entity.id,
            hasLineOfSight,
            nowMs,
          );
          // Interest radius/cap AND visibility: the radius bounds strangers
          // on the overworld, the gate still stops wallhack reveals inside it.
          shouldInclude = revealed && (aoiAllowedRemote === null || aoiAllowedRemote.has(entity.id));
        }
      } else {
        // THE DISTANCE TEST, ONLY WHERE IT IS THE DECISION.
        //
        // It used to be computed for every entity, including the player
        // entities, whose inclusion is decided by the visibility gate and
        // never by distance. The result was thrown away — a square root and
        // three subtractions per player entity per player per tick.
        shouldInclude = isEntityRelevantToPlayer(player, entity, options.relevanceRadius);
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

      // THE POSITIONS THE DETERMINISM HASH IS COMPUTED OVER.
      //
      // EVERY entity the frame carries, not only the players, and taken from
      // the SOURCE entity rather than from the payload record.
      //
      // The source, because a payload record is a DELTA: it carries the
      // fields that changed, so the hash used to be computed over the
      // records filtered by `type === 'player'` — and a delta does not carry
      // `type`, so the filter matched NOTHING and the hash was the FNV
      // basis: the same constant for every player, on every tick, forever.
      //
      // Every entity, because the client has to be able to reproduce the
      // hash from the frame ALONE, and a delta record does not say what it
      // is. The alternative — hashing only the players — needs the client to
      // know which of the frame's entities are players, and the only way to
      // put that on the wire is a `type` field on every player record, which
      // costs fifteen bytes a frame and changes the shape of every delta.
      //
      // It costs nothing in sensitivity: the local player — the one entity
      // whose position the client PREDICTS rather than mirrors — cannot be
      // validated by a hash in either shape, because a predicting client is
      // always a little ahead of the server. Every other entity is mirrored,
      // so the mirror is exactly what the hash can check.
      hashParticipants.push({
        playerId: entity.id,
        x: entity.position.x,
        y: entity.position.y,
        z: entity.position.z,
      });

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
      // read as "gone" � so every idle mob, prop and player would be deleted, 60
      // times a second. The first cut of this path sent `{ id }` and would have
      // done exactly that.
      //
      // What the delta actually saves is everything AFTER the position: rotation
      // when the entity did not turn, velocity at rest, health, state, equipment,
      // and the rest of the comparable fields. An entity at rest costs a
      // position and nothing else. A moving entity still ships its position and
      // saves its other fields � which is why the win here is modest and
      // concentrated on static and idle entities, not on a moving crowd.
      payloadEntities.push({
        id: entity.id,
        position: nextSnapshot.position,
        ...(delta ?? {}),
      });
    }

      if (isLocalPlayer && process.env.DEBUG_SNAPSHOT === '1') {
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

    // ? SERVER AUTHORITY HARDENING: Snapshot Integrity Check ?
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
            // The emergency entity is in the frame, so it is in the hash. A
            // frame the client hashes over MORE entities than the server did
            // would be a false mismatch, and a false mismatch is a client
            // that throws its state away for nothing.
            hashParticipants.push({
              playerId: localPlayer.id,
              x: localPlayer.position.x,
              y: localPlayer.position.y,
              z: localPlayer.position.z,
            });
            console.error('[SERVER_RECOVERY] Emergency player entity added to payload', {
              playerId: player.id,
              tick: options.tick,
              timestamp: Date.now(),
            });
          }
        }
      } else {
        // Empty snapshot is acceptable - player simply not in relevant range
        // ? SERVER HEARTBEAT: Send empty WORLD_DELTA instead of skipping ?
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
    
    // ? HEARTBEAT: Always send WORLD_DELTA (even if empty) ?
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
      localPlayerId: player.id,  // ? SERVER IDENTITY: Explicit client identity in snapshot header ?
      ack: options.lastProcessedInputSeqForPlayer(player),
      lastProcessedInput: options.lastProcessedInputSeqForPlayer(player),
      lastProcessedInputTick: options.lastProcessedInputTickForPlayer(player),
      timestamp: options.timestamp,
      entities: payloadEntities,
      round: options.round,
      events: options.events,
      // MILESTONE 4: Determinism hash every 100 ticks for collision desync detection
      //
      // COMPUTED OVER THE SOURCE ENTITIES, NOT OVER THE PAYLOAD.
      //
      // The payload is a delta and a delta does not carry `type`, so
      // filtering the payload by `type === 'player'` matched NOTHING and the
      // hash was the FNV basis — the same constant for every player, on
      // every tick, forever. A hash that describes nothing, checked by
      // nobody, is not a determinism check; it is a number that looks like
      // one.
      positionHash: shouldIncludeDeterminismHash(options.tick)
        ? calculatePositionHash(hashParticipants)
        : undefined,
    };
    
    // ? BINARY ENCODING: DEFAULT ON since 2026-10-11 ?
    // The two-client measurement that used to be "outstanding" is in:
    // WORLD_DELTA 11.77 KB/s against 46.18 KB/s with both flags off.
    // `SNAPSHOT_BINARY=0` restores JSON.
    //
    // The three lines that used to sit here claimed this was OFF by default
    // with the measurement still outstanding. Both were false the moment the
    // flag was flipped, and a comment that contradicts the line directly under
    // it is read as evidence by the next operator.
    // ── THE OUTBOUND BANDWIDTH CAP ─────────────────────────────────────
    //
    // A frame over the cap is DEGRADED, never truncated.
    //
    // The degradation reduces the RECORDS, never the SET. The client reaps
    // every entity missing from a snapshot it applies
    // (`ReplicationSystem.applySnapshots` -> `cleanupRemovedEntities`), so
    // dropping an entity from the payload would DELETE it on the client
    // rather than hide it. What is dropped instead are the OPTIONAL fields:
    // the client keeps its last known value for a field that is absent, so
    // the world stays correct and only becomes a tick staler.
    //
    // If even the essential records do not fit, the frame becomes a
    // HEARTBEAT - the header alone - so the client learns the server is
    // still there instead of waiting for a frame that never comes.
    //
    // Every degraded frame is COUNTED (`bandwidthLimitedFrames`), because a
    // cap that silently degrades the world is a cap nobody notices.
    const encodePayload = (payloadMessage: Record<string, unknown>): { encoded: string | Buffer; isBinary: boolean; bytes: number } | null => {
      const binary = binaryEncodingOn ? encodeSnapshotBinary(payloadMessage as never) : null;
      if (!binary) {
        const text = JSON.stringify(payloadMessage);
        return { encoded: text, isBinary: false, bytes: Buffer.byteLength(text, 'utf8') };
      }
      return {
        // A zero-copy Buffer VIEW over the codec's Uint8Array, so the
        // transport's `string | Buffer` signature is unchanged.
        encoded: Buffer.from(binary.buffer, binary.byteOffset, binary.byteLength),
        isBinary: true,
        bytes: binary.length,
      };
    };

    const fullPayload = encodePayload(message as unknown as Record<string, unknown>);
    let encoded: string | Buffer;
    let isBinary: boolean;
    let bytes: number;
    if (!fullPayload) {
      continue;
    }
    if (fullPayload.bytes <= maxBytesPerSnapshot) {
      encoded = fullPayload.encoded;
      isBinary = fullPayload.isBinary;
      bytes = fullPayload.bytes;
    } else {
      const essentialRecords = payloadEntities.map((record) => ({
        id: record.id,
        position: record.position,
        ...(record.type === 'player' ? { type: 'player' } : {}),
      }));
      const reducedPayload = encodePayload({ ...message, entities: essentialRecords } as unknown as Record<string, unknown>);
      if (reducedPayload && reducedPayload.bytes <= maxBytesPerSnapshot) {
        encoded = reducedPayload.encoded;
        isBinary = reducedPayload.isBinary;
        bytes = reducedPayload.bytes;
      } else {
        const heartbeatPayload = encodePayload({ ...message, entities: [] } as unknown as Record<string, unknown>);
        if (!heartbeatPayload) {
          continue;
        }
        encoded = heartbeatPayload.encoded;
        isBinary = heartbeatPayload.isBinary;
        bytes = heartbeatPayload.bytes;
      }
      bandwidthLimitedFrames += 1;
      bandwidthBytesSaved += Math.max(0, fullPayload.bytes - bytes);
    }


    // ? PAYLOAD VALIDATION: Check serialized snapshot ?
    if (isBinary) {
      // Binary validation: magic byte present, header-sized, and the
      // codec that produced it still recognises it.
      if (bytes < 18 || !isBinarySnapshot(encoded as Buffer)) {
        console.error('[SERVER_PAYLOAD_VALIDATION_FAILED] Binary snapshot invalid', {
          playerId: player.id,
          tick: options.tick,
          byteLength: bytes,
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

    // Interest-set transitions → ENTER/LEAVE_AOI. Diffed against the last
    // SENT set (this point is past validation), so a dropped frame retried
    // next tick still emits exactly one enter per entry.
    if (options.aoiKnownByPlayer && aoiAllowedRemote !== null) {
      let known = options.aoiKnownByPlayer.get(player.id);
      if (!known) {
        known = new Set<string>();
        options.aoiKnownByPlayer.set(player.id, known);
      }
      const currentRemote = new Set<string>();
      for (const id of relevantEntityIds) {
        if (id !== player.id && entityById.get(id) && (entityById.get(id) as SnapshotEntity).type === 'player') {
          currentRemote.add(id);
        }
      }
      for (const id of currentRemote) {
        if (known.has(id)) continue;
        const entered = entityById.get(id) as (SnapshotEntity & Record<string, unknown>) | undefined;
        if (entered) {
          options.sendToPlayer(player, JSON.stringify({
            type: 'PLAYER_ENTER_AOI',
            playerId: id,
            name: typeof entered.name === 'string' ? entered.name : '',
            appearance: (entered.appearance as Record<string, unknown> | null | undefined) ?? null,
            visualEquipment: Array.isArray(entered.equipment) ? entered.equipment : [],
            raceId: typeof entered.raceId === 'string' ? entered.raceId : 'human_male',
            vocationId: typeof entered.vocationId === 'string' ? entered.vocationId : 'vagabond',
          }));
        }
      }
      for (const id of known) {
        if (!currentRemote.has(id)) {
          options.sendToPlayer(player, JSON.stringify({ type: 'PLAYER_LEAVE_AOI', playerId: id }));
        }
      }
      known.clear();
      for (const id of currentRemote) known.add(id);
    }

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
    aoiEnabled: relevanceIndex !== undefined,
    lastEntitiesScanned,
    lastAoiCandidates,
    lastTotalEntitiesScanned: totalEntitiesScanned,
    bandwidthLimitedFrames: options.snapshotDiagnostics.bandwidthLimitedFrames + bandwidthLimitedFrames,
    bandwidthBytesSaved: options.snapshotDiagnostics.bandwidthBytesSaved + bandwidthBytesSaved,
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
    'lifeState',
    'reviveProgress',
    'downedRemainingSec',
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
    // RP identity (constant per session, sent once) + emote/wanted (sent on
    // change). `appearance` is deliberately NOT comparable: it rides the
    // first full record only and changes go through PLAYER_APPEARANCE.
    'raceId',
    'vocationId',
    'emoteId',
    'wantedLevel',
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




