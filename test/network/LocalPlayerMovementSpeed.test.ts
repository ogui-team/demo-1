import { describe, expect, it } from 'vitest'
import { resolveAuthoritativeMovementSpeed } from '../../client/src/3-network/network/LocalPlayerMovementSpeed'
import { DEFAULT_MOVEMENT_TUNING_CONFIG } from '../../client/src/3-network/network/MovementTuningConfig'
import { readSnapshotMovementSpeed } from '../../client/src/3-network/network/NetworkSyncReconciliation'

const FALLBACK = DEFAULT_MOVEMENT_TUNING_CONFIG.maxSpeed

/**
 * THE RE-BIND HALF OF THE SAME QUESTION
 * -------------------------------------
 * `resolveAuthoritativeMovementSpeed` above answers "what speed should a player
 * PREDICT at, before any snapshot has arrived?" — it reads the authored sheet
 * and falls back to the constant.
 *
 * `readSnapshotMovementSpeed` answers a different question: "what speed does the
 * server say this player is MOVING at?", and it is only correct where a snapshot
 * already exists. Three re-bind sites had it backwards and passed the constant
 * instead, which is how `m14_movement_seed_from_loadout` failed with a seed of 6
 * against a wire value of 5.7 — the client predicted at one rate and was
 * corrected to another every tick, after every respawn.
 *
 * Two functions, two questions. Neither is a substitute for the other, and the
 * bug was using the wrong one.
 */
describe('readSnapshotMovementSpeed', () => {
  it('reads the server-authoritative speed off the snapshot', () => {
    const snapshot = { replicated: { moveSpeed: 5.7 } }
    expect(readSnapshotMovementSpeed(snapshot as never)).toBe(5.7)
    expect(readSnapshotMovementSpeed({ replicated: { moveSpeed: 7.37 } } as never)).toBe(7.37)
  })

  it('returns undefined rather than a default when the snapshot has no speed', () => {
    // `undefined` is the whole point: it lets `bindLocalPlayer` fall through to
    // the sheet/constant path, which is correct for a partial delta. Returning
    // the constant HERE would erase the difference between "the server said 6"
    // and "the server did not say".
    expect(readSnapshotMovementSpeed(undefined)).toBeUndefined()
    expect(readSnapshotMovementSpeed({} as never)).toBeUndefined()
    expect(readSnapshotMovementSpeed({ replicated: undefined } as never)).toBeUndefined()
    expect(readSnapshotMovementSpeed({ replicated: {} } as never)).toBeUndefined()
  })

  it('rejects unusable values instead of seeding a broken prediction', () => {
    // Same reasoning as the sheet resolver: `buildBaseMovementTuning` trusts
    // whatever it is handed and a zero pins the player in place silently.
    expect(readSnapshotMovementSpeed({ replicated: { moveSpeed: 0 } } as never)).toBeUndefined()
    expect(readSnapshotMovementSpeed({ replicated: { moveSpeed: -3 } } as never)).toBeUndefined()
    expect(readSnapshotMovementSpeed({ replicated: { moveSpeed: Number.NaN } } as never)).toBeUndefined()
    expect(readSnapshotMovementSpeed({ replicated: { moveSpeed: Number.POSITIVE_INFINITY } } as never)).toBeUndefined()
    expect(readSnapshotMovementSpeed({ replicated: { moveSpeed: '6' } } as never)).toBeUndefined()
  })

  it('agrees with the tuning constant in FFA, which is the case the scorecard ran', () => {
    // Sanity check on the scenario itself, not on the fix: in FFA there is no
    // character sheet, so the wire value IS the constant the first bind would
    // have chosen. The bug only became visible because the re-bind sites used
    // the constant while the wire carried a server-derived number.
    expect(FALLBACK).toBe(6);
  })
})

/**
 * `context` as the NetworkSync system actually builds it: the loadout port is
 * optional and `localPlayerId` is set by the time a bind happens.
 */
function makeContext(
  loadout: { moveSpeed?: number } | undefined,
  overrides: Record<string, unknown> = {},
): unknown {
  return {
    localPlayerId: 'player_1',
    gameModes: {
      getSpawnLoadout: () => loadout,
    },
    ...overrides,
  }
}

describe('resolveAuthoritativeMovementSpeed', () => {
  it('uses the authored sheet speed instead of the flat constant', () => {
    // The Ranger case: deriveFrontierStats gives 6.6 + 22 * 0.035 = 7.37.
    expect(resolveAuthoritativeMovementSpeed(makeContext({ moveSpeed: 7.37 }))).toBe(7.37)
    expect(resolveAuthoritativeMovementSpeed(makeContext({ moveSpeed: 5.6 }))).toBe(5.6)
  })

  it('falls back to the tuning constant when no port is wired', () => {
    // EngineBootstrapCore builds NetworkSyncSystem without a port; a mode that
    // never authored a sheet must keep behaving exactly as before.
    expect(resolveAuthoritativeMovementSpeed({ localPlayerId: 'p' })).toBe(FALLBACK)
    expect(resolveAuthoritativeMovementSpeed(null)).toBe(FALLBACK)
    expect(resolveAuthoritativeMovementSpeed(undefined)).toBe(FALLBACK)
  })

  it('falls back when the mode returns no loadout or no speed', () => {
    expect(resolveAuthoritativeMovementSpeed(makeContext(undefined))).toBe(FALLBACK)
    expect(resolveAuthoritativeMovementSpeed(makeContext({}))).toBe(FALLBACK)
  })

  it('rejects unusable numbers rather than seeding them', () => {
    // buildBaseMovementTuning does no validation of its own. A zero or NaN
    // seed pins the player in place with no error anywhere.
    expect(resolveAuthoritativeMovementSpeed(makeContext({ moveSpeed: 0 }))).toBe(FALLBACK)
    expect(resolveAuthoritativeMovementSpeed(makeContext({ moveSpeed: -3 }))).toBe(FALLBACK)
    expect(resolveAuthoritativeMovementSpeed(makeContext({ moveSpeed: Number.NaN }))).toBe(FALLBACK)
    expect(resolveAuthoritativeMovementSpeed(makeContext({ moveSpeed: Number.POSITIVE_INFINITY }))).toBe(FALLBACK)
  })

  it('honours an explicit override from an authority path', () => {
    expect(resolveAuthoritativeMovementSpeed(makeContext({ moveSpeed: 7.37 }), 4.2)).toBe(4.2)
  })

  it('ignores an unusable override instead of honouring it', () => {
    // The authority paths can pass undefined; a silent zero-speed player is
    // the worst outcome, so an unusable override falls through to the loadout.
    expect(resolveAuthoritativeMovementSpeed(makeContext({ moveSpeed: 7.37 }), 0)).toBe(7.37)
    expect(resolveAuthoritativeMovementSpeed(makeContext({ moveSpeed: 7.37 }), Number.NaN)).toBe(7.37)
  })

  it('survives a mode that throws while building its loadout', () => {
    const context = {
      localPlayerId: 'player_1',
      gameModes: {
        getSpawnLoadout: () => {
          throw new Error('mode not ready')
        },
      },
    }
    expect(resolveAuthoritativeMovementSpeed(context)).toBe(FALLBACK)
  })

  it('resolves the player id from networkManager when localPlayerId is unset', () => {
    const context = {
      localPlayerId: null,
      networkManager: { getLocalPlayerId: () => 'player_9' },
      gameModes: {
        getSpawnLoadout: (playerId: string) => (playerId === 'player_9' ? { moveSpeed: 5.9 } : undefined),
      },
    }
    expect(resolveAuthoritativeMovementSpeed(context)).toBe(5.9)
  })
})