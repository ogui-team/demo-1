/**
 * Shared snapshot protocol contracts — canonical version constants and
 * handshake interfaces used by both client and server. Modifying
 * SNAPSHOT_SCHEMA_VERSION will affect CRC32 determinism validation.
 */

export const SNAPSHOT_SCHEMA_VERSION = 2;
export const SNAPSHOT_DELTA_MODE = 'sparse-entity-delta-v1' as const;

import type { WorldMapState } from '../world/world-map-state';

/**
 * How far, in metres, a non-forced entity must be before the server stops
 * replicating it.
 *
 * ONE constant, here, because this value used to exist twice with the same
 * name and the same number: once in `GameSession`, where it actually gated
 * the wire, and once in `SnapshotFilter`, where nothing read it but the
 * diagnostics output advertised it. Tuning the radius from that diagnostics
 * output therefore changed nothing at all, and the single number a reader
 * would most want to see was the one guaranteed to be fiction.
 *
 * It is a 3-D radius: `isEntityRelevantToPlayer` compares x, y AND z, so
 * elevation counts against it. That matters on Aurelia, where the authored
 * zone centres span roughly 240 m — far more than this — so a peer standing
 * in a different zone is not replicated at all, and the client cannot draw an
 * avatar it was never sent. See PLAYER_REPLICATION_RADIUS below.
 */
export const SNAPSHOT_RELEVANCE_RADIUS = 72;

/**
 * The radius, in metres, within which a remote HUMAN player is always
 * replicated regardless of the general relevance filter.
 *
 * Why this exists, and why the general radius is not enough: the local player
 * and bots are force-included by `SnapshotBroadcast` so a client can always
 * see itself and the AI, but a remote human had no equivalent. For them the
 * only inclusion path was the distance test, which means two players who
 * spawn in different authored zones — on a 1024 m map, that is the normal
 * case, not the exception — never see each other and are never told why.
 * The lobby roster lists both of them, so every other signal says "they are
 * here" while the world is silent.
 *
 * A lobby has at most `maxPlayers` human players, so force-including all of
 * them costs a handful of small entities per snapshot and removes an entire
 * class of "we are in the same room but I cannot see him" report.
 */
export const PLAYER_REPLICATION_RADIUS = 1024;

export interface SnapshotProtocolHandshake {
  snapshotSchemaVersion: number;
}

/**
 * The `simulation` block that travels in the protocol handshake.
 *
 * WHY IT EXISTS
 * -------------
 * The server's tick rate used to be an assumption on both sides: the client
 * hard-coded 60 Hz, and the server broadcast a `TICK_SYNC` message 60 times
 * a second to tell the client what it already believed. A tick rate is
 * constant for the life of a session, so putting it in the handshake replaces
 * a per-second broadcast with a value that is stated once and cannot be
 * missed.
 *
 * ONE CAP, ONE OWNER, TRANSPORTED
 * --------------------------------
 * `maxPackActors`, `relevanceRadiusM` and `snapshotSchemaVersion` are fixed by
 * the wire, and they live in shared-contracts BECAUSE the client has to agree
 * with the server about them. They are NOT env-tunable, and the client must
 * not read an env var for them either: a cap that both sides read from their
 * own environment is two caps, and two caps will disagree.
 *
 * `tickRateHz` IS a property of the running process rather than of the wire
 * format, so the server resolves it from the environment and the client
 * LEARNS it from here instead of assuming 60.
 *
 * THE SERVER IS THE ONLY WRITER
 * -----------------------------
 * Nothing in this package constructs a `SimulationProfile`; it is the shape
 * of a block the server puts on the wire. The server's own builder derives
 * its return type from the constants it carries, so the members that must
 * not drift cannot drift.
 */
export interface SimulationProfile {
  /** Server simulation ticks per second. The client reads this; it never assumes 60. */
  tickRateHz: number;
  /** Ceiling on frontier pack actors. Fixed by the wire — see `MAX_FRONTIER_PACK_ACTORS`. */
  maxPackActors: number;
  /** Relevance radius in metres. Fixed by the wire — see `SNAPSHOT_RELEVANCE_RADIUS`. */
  relevanceRadiusM: number;
  /** Snapshot schema version. Fixed by the wire — see `SNAPSHOT_SCHEMA_VERSION`. */
  snapshotSchemaVersion: number;
  /**
   * World seed for procedural terrain generation. The server generates one
   * seed per frontier session and every client joins that same world.
   * Mixed into every terrain noise call via `hash2`, so identical seeds
   * produce identical terrain on every machine.
   */
  worldSeed: number;
  /** Per-player world map progress: discovered regions, completed acts,
   * walked connections, unlocked gates. Optional because it is sent per
   * player in the handshake, not globally in the simulation block. */
  worldMapState?: WorldMapState;
}

export interface SnapshotEnvelopeContract {
  schemaVersion: number;
  deltaMode: typeof SNAPSHOT_DELTA_MODE;
  tick: number;
  ack: number;
  timestamp: number;
  entities: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
}

export interface HordeSnapshotDelta {
  /** High frequency transform data: [id, x, y, z, yaw, targetIdNumericOrNull] */
  highFreq: Array<[string, number, number, number, number, string | null]>;
  /** Low frequency metadata: [id, hp, maxHp, stateFlag] */
  lowFreq?: Array<[string, number, number, number]>;
}

