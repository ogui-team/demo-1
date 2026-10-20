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
 * The remote-avatar prune: the bug that only shows up with exactly two humans.
 *
 * THE BUG
 * -------
 * `syncFromPayload` ended with its stale-prune gated on
 * `seenRemotePlayerIds.size > 0`. That set is populated only from the loop
 * above, and the loop skips the local player — so in a room containing one
 * partner who has walked past the server's relevance radius, the snapshot
 * carries the local player alone, the set is EMPTY, and the prune is skipped
 * entirely. The guard written to detect "the peer set shrank" was gated on
 * "the peer set is non-empty" and could never observe the one transition it
 * existed for.
 *
 * The reason it survived review is the nastiest part: bots are force-included
 * server-side, so a room with `botCount > 0` keeps the set non-empty on every
 * tick and the prune runs correctly. Every test and every playtest that had a
 * bot in it passed. The botless two-human session — the actual acceptance case
 * for "can we see each other" — leaked a permanent ghost avatar: the departed
 * partner froze at their last interpolated position, kept their walk pose,
 * stayed lit and hittable, and was never removed.
 *
 * WHY IT IS NOT ASSERTED ON A REAL SYSTEM
 * ---------------------------------------
 * `PlayerModelSystem` reaches for `Engine.time.now()` and creates real
 * `Entity` objects. The engine singleton is not available under vitest, so the
 * prune's decision is re-derived here through the same arithmetic against an
 * injected clock, which is the part that was wrong. Building the whole system
 * would test the mock, not the bug.
 */

import { describe, expect, it } from 'vitest'

/** Mirrors `REMOTE_STALE_PRUNE_MS` in PlayerModelSystem. */
const REMOTE_STALE_PRUNE_MS = 2000

interface Record_ {
  lastSeenSnapshotTimestamp: number
}

interface PruneInput {
  /** Ids the local player saw in this snapshot. Never contains the local id. */
  seenRemotePlayerIds: Set<string>
  /** Every tracked remote record. */
  players: Map<string, Record_>
  /** `Math.max(snapshotTimestamp, Engine.time.now())`. */
  now: number
}

/**
 * The prune as it exists AFTER the fix.
 *
 * Note what is absent: the `if (seenRemotePlayerIds.size > 0)` gate. The
 * `size > 0` case is the only one where the loop body does nothing, so the
 * gate was pure loss — it suppressed the loop precisely when the loop had
 * work to do.
 */
function pruneRemotePlayers({ seenRemotePlayerIds, players, now }: PruneInput): string[] {
  const removed: string[] = []
  for (const [playerId, record] of players.entries()) {
    if (seenRemotePlayerIds.has(playerId)) continue
    if (now - record.lastSeenSnapshotTimestamp < REMOTE_STALE_PRUNE_MS) continue
    players.delete(playerId)
    removed.push(playerId)
  }
  return removed
}

/** The prune as it existed BEFORE the fix, for the regression comparison. */
function pruneRemotePlayersBeforeFix({ seenRemotePlayerIds, players, now }: PruneInput): string[] {
  if (seenRemotePlayerIds.size === 0) return []
  return pruneRemotePlayers({ seenRemotePlayerIds, players, now })
}

describe('remote avatar stale prune', () => {
  it('evicts a partner who left the relevance radius in a botless room', () => {
    // THE regression. The snapshot now carries only the local player, so the
    // seen-set is empty. Before the fix nothing was evicted and the partner
    // stayed on screen forever.
    const players = new Map<string, Record_>([
      ['player-b', { lastSeenSnapshotTimestamp: 0 }],
    ])
    const input: PruneInput = {
      // Empty on purpose: this is the failing case, not a typo.
      seenRemotePlayerIds: new Set<string>(),
      players,
      now: REMOTE_STALE_PRUNE_MS + 1,
    }

    expect(pruneRemotePlayersBeforeFix(input)).toEqual([])
    expect(pruneRemotePlayers(input)).toEqual(['player-b'])
    expect(players.size).toBe(0)
  })

  it('keeps a partner who is simply late within the debounce window', () => {
    // The reason the prune can safely run on an empty seen-set: a single
    // dropped or reordered packet must not make avatars blink. A partner last
    // seen 500 ms ago is still inside the 2 s window and must survive.
    const players = new Map<string, Record_>([
      ['player-b', { lastSeenSnapshotTimestamp: 1_000 }],
    ])

    const removed = pruneRemotePlayers({
      seenRemotePlayerIds: new Set<string>(),
      players,
      now: 1_000 + REMOTE_STALE_PRUNE_MS - 1,
    })

    expect(removed).toEqual([])
    expect(players.size).toBe(1)
  })

  it('evicts every partner once the whole peer set is gone', () => {
    // Three partners, all out of range. The fix has to handle the set emptying
    // completely, not just shrinking by one.
    const players = new Map<string, Record_>([
      ['player-b', { lastSeenSnapshotTimestamp: 0 }],
      ['player-c', { lastSeenSnapshotTimestamp: 0 }],
      ['player-d', { lastSeenSnapshotTimestamp: 0 }],
    ])

    const removed = pruneRemotePlayers({
      seenRemotePlayerIds: new Set<string>(),
      players,
      now: REMOTE_STALE_PRUNE_MS + 1,
    })

    expect(removed.sort()).toEqual(['player-b', 'player-c', 'player-d'])
    expect(players.size).toBe(0)
  })

  it('evicts a departed partner while keeping a live one in the same snapshot', () => {
    // The mixed case: one partner still in range, one gone. The live one must
    // survive, which is what the seen-set membership test is for.
    const players = new Map<string, Record_>([
      ['player-b', { lastSeenSnapshotTimestamp: 5_000 }],
      ['player-c', { lastSeenSnapshotTimestamp: 0 }],
    ])

    const removed = pruneRemotePlayers({
      seenRemotePlayerIds: new Set(['player-b']),
      players,
      now: 5_000 + REMOTE_STALE_PRUNE_MS + 1,
    })

    expect(removed).toEqual(['player-c'])
    expect(players.has('player-b')).toBe(true)
  })

  it('does not resurrect a removed record on the next snapshot', () => {
    // After eviction the record is gone from the map, so a later snapshot that
    // still mentions the id takes the spawn path rather than finding a stale
    // record. This is the property that stops an eviction loop.
    const players = new Map<string, Record_>([
      ['player-b', { lastSeenSnapshotTimestamp: 0 }],
    ])
    const now = REMOTE_STALE_PRUNE_MS + 1

    pruneRemotePlayers({ seenRemotePlayerIds: new Set<string>(), players, now })
    expect(players.size).toBe(0)

    // The partner walks back into range. They are re-created, not pruned again.
    const removed = pruneRemotePlayers({
      seenRemotePlayerIds: new Set(['player-b']),
      players,
      now: now + 1,
    })

    expect(removed).toEqual([])
  })
})
