/**
 * FrontierSoulstone — the station rules, server-side.
 *
 * WHAT THIS OWNS
 * ----------------
 * Two things, both pure over injected state:
 *
 *   1. THE USE LEDGER — which player used which
 *      station when. The one-hour rest is the
 *      pacing mechanic of the whole feature, and
 *      it is SERVER state for the same reason the
 *      inventory is: a client that could forget a
 *      cooldown could fuse infinitely.
 *
 *   2. THE FUSION RULE — a Tempering Shard and a
 *      Wardstone become a Soulstone. The rule is
 *      here and not in the UI because the UI is
 *      a view; the consumption of two reagents and
 *      the credit of a third is an economy event
 *      the authority has to be the one deciding.
 *
 * WHAT THIS DOES NOT OWN
 * --------------------------
 * The upgrade itself. A soulstone makes an
 * `attemptSmithRoll` certain — `useSoulstone` on
 * the roll — so the upgrade rules stay in
 * `FrontierSmithRoll.ts`, the one place upgrade
 * rules live. A second upgrade path here would be
 * the second enhancement system the brief says not
 * to build.
 *
 * THE CLOCK
 * ------------
 * `now` is injected, never `Date.now()`. A
 * cooldown is wall-clock by nature — it is not
 * part of the deterministic simulation — but the
 * RULES must not reach for the clock themselves,
 * or a test cannot reproduce "eleven minutes
 * ago".
 *
 * INTEGRATION POINT
 * ---------------------
 * Like `attemptSmithRoll`, these are complete,
 * tested rules whose endpoint wiring is the next
 * step: the action that carries "player used
 * station X" has to validate position (the server
 * has it), check the ledger, consume the reagents
 * and credit the stone, in that order, inside one
 * server-side handler. That handler does not exist
 * yet, and it is deliberately not faked here.
 */

import {
  FRONTIER_SOULSTONE_COOLDOWN_MS,
  FRONTIER_SOULSTONE_FUSION,
  isSoulstoneStationId,
  soulstoneCooldownRemainingMs,
} from '@shared/contracts';

/**
 * Per-player, per-station use timestamps, in ms.
 *
 * The inner maps are created lazily: a player who
 * has never touched a station has no entry, which
 * is the same answer as "every station is ready"
 * with none of the storage.
 */
export interface SoulstoneUseLedger {
  /** playerId -> stationId -> last successful use, ms. */
  readonly lastUsedAt: Map<string, Map<string, number>>;
}

/** An empty ledger. */
export function createSoulstoneLedger(): SoulstoneUseLedger {
  return { lastUsedAt: new Map() };
}

export type SoulstoneUseResult =
  | { readonly ok: true; readonly stationId: string }
  | {
      readonly ok: false;
      readonly reason: 'unknown-station' | 'on-cooldown';
      /** ms until the station is ready again; 0 when the reason is not the cooldown. */
      readonly remainingMs: number;
    };

/**
 * Record a player's use of a station, or refuse it.
 *
 * THE ORDER IS THE CONTRACT:
 *   1. unknown station ids are refused before any
 *      timestamp is read or written;
 *   2. an on-cooldown station is refused with the
 *      time left, and its timestamp is NOT touched
 *      (a refused use must not extend the rest);
 *   3. only a successful use stamps the ledger.
 *
 * Mutates the ledger on success — the ledger IS
 * the record of uses, and a pure copy would have
 * to be written back by every caller, which is
 * the exact place a caller forgets.
 */
export function tryUseSoulstoneStation(
  ledger: SoulstoneUseLedger,
  playerId: string,
  stationId: string,
  now: number,
): SoulstoneUseResult {
  if (!isSoulstoneStationId(stationId)) {
    return { ok: false, reason: 'unknown-station', remainingMs: 0 };
  }

  const playerStations = ledger.lastUsedAt.get(playerId);
  const lastUsedAt = playerStations?.get(stationId) ?? 0;
  const remainingMs = soulstoneCooldownRemainingMs(lastUsedAt, now);
  if (remainingMs > 0) {
    return { ok: false, reason: 'on-cooldown', remainingMs };
  }

  let stations = playerStations;
  if (!stations) {
    stations = new Map();
    ledger.lastUsedAt.set(playerId, stations);
  }
  stations.set(stationId, now);
  return { ok: true, stationId };
}

/** The cooldown still on a station for a player, in ms. A read-only view. */
export function soulstoneCooldownFor(
  ledger: SoulstoneUseLedger,
  playerId: string,
  stationId: string,
  now: number,
): number {
  const lastUsedAt = ledger.lastUsedAt.get(playerId)?.get(stationId) ?? 0;
  return soulstoneCooldownRemainingMs(lastUsedAt, now);
}

// ─────────────────────────────────────────────────────────────────────────────
// The fusion rule
// ─────────────────────────────────────────────────────────────────────────────

export type SoulstoneFusionOutcome =
  | {
      readonly kind: 'refused';
      readonly reason: 'no-shard' | 'no-wardstone';
      readonly message: string;
    }
  | { readonly kind: 'fused'; readonly message: string };

export interface SoulstoneFusionRequest {
  /** Tempering Shards the player holds. */
  readonly shards: number;
  /** Wardstones the player holds. */
  readonly wardstones: number;
}

/**
 * Fuse one Soulstone: one Tempering Shard plus
 * one Wardstone, consumed, credited as one stone.
 *
 * PURE — it answers, it does not spend. The caller
 * (the station endpoint) consumes the two reagents
 * and credits `FRONTIER_SOULSTONE_FUSION.resultId`
 * only on `{ kind: 'fused' }`, for the same reason
 * the smith roll's caller spends on a non-refusal:
 * a refused fusion that had already spent its
 * reagents is a stone the player never asked for.
 *
 * Both reagents are required, and the refusal says
 * WHICH one is missing — a player holding three
 * shards and no wardstone needs to hear "wardstone",
 * not "fusion failed".
 */
export function fuseSoulstone(
  request: SoulstoneFusionRequest,
): SoulstoneFusionOutcome {
  if (request.shards < 1) {
    return {
      kind: 'refused',
      reason: 'no-shard',
      message: `The soulstone needs a ${FRONTIER_SOULSTONE_FUSION.shardId} to fuse.`,
    };
  }
  if (request.wardstones < 1) {
    return {
      kind: 'refused',
      reason: 'no-wardstone',
      message: `The soulstone needs a ${FRONTIER_SOULSTONE_FUSION.wardstoneId} to fuse.`,
    };
  }
  return {
    kind: 'fused',
    message: `The shard and the wardstone become one ${FRONTIER_SOULSTONE_FUSION.resultId}.`,
  };
}

/**
 * The station table's cooldown, re-exported for the
 * endpoint that renders it. One import, not two.
 */
export { FRONTIER_SOULSTONE_COOLDOWN_MS };
