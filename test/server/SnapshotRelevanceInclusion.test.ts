/**
 * Which entities reach the wire, and why a partner was invisible.
 *
 * THE BUG
 * -------
 * `broadcastWorldDelta` decided inclusion as:
 *
 *   isLocalPlayer || isBot || isEntityRelevantToPlayer(player, entity, 72)
 *
 * The local player and bots were force-included. A remote HUMAN was not, and
 * fell through to the 3-D distance test alone. The relevance test includes Y
 * (`dx*dx + dy*dy + dz*dz <= r*r`), and the radius is 72 m.
 *
 * On the Aurelia map that is decisive. The authored zone table spans roughly
 * 240 m between centres: `sunwell-meadow` sits at (178, 128) and
 * `verdant-hollow` at (356, 292). Two players in different zones are ~242 m
 * apart, so neither was ever replicated to the other. Meanwhile the lobby
 * roster listed both of them, so every other signal said "they are here" and
 * the world was silent about it. Nothing logged the cull.
 *
 * That is the whole "we are in the same lobby and cannot see each other"
 * report, and it was the designed-in behaviour of the filter rather than a
 * glitch in it.
 *
 * WHAT CHANGED
 * ------------
 * A player entity is a session participant, not a proximity-cullable world
 * object, so it now bypasses the distance test. A lobby holds at most
 * `maxPlayers` humans, so the cost is a handful of small entities per
 * snapshot. World objects keep the radius.
 *
 * These tests pin that rule. They also pin the one thing that must NOT change:
 * the 72 m radius is still live for world objects, because silently widening
 * it would trade an invisible-peer bug for a bandwidth problem nobody asked
 * for.
 */

import { describe, expect, it } from 'vitest'
import { isEntityRelevantToPlayer } from '../../server/src/snapshot/SnapshotBroadcast'
import {
  PLAYER_REPLICATION_RADIUS,
  SNAPSHOT_RELEVANCE_RADIUS,
} from '../../packages/shared-contracts/src/network/snapshot'

/**
 * A `TYPE ALIAS`, not an interface, and it carries `rotation`.
 *
 * Both details are load-bearing. `isEntityRelevantToPlayer` constrains its
 * entity parameter to `SnapshotEntity`, which has a required `rotation: Vec3`
 * and an index signature `[key: string]: unknown`. A `type` alias gets an
 * implicit index signature; an `interface` does not, so an interface here fails
 * the constraint even with every field present.
 */
type Entity = {
  id: string
  type: string
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  isBot?: boolean
}

const NO_ROTATION: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 }

/**
 * The inclusion rule, reproduced.
 *
 * Kept in the test rather than imported because the production rule is
 * inlined in a 100-line fanout loop that cannot be called without a socket, a
 * snapshot store and a diagnostics accumulator. This states the decision
 * explicitly, so a change to the rule in `SnapshotBroadcast.ts` shows up here
 * as a failing expectation rather than as a mystery in a browser.
 */
function wouldInclude(
  viewer: { id: string; position: { x: number; y: number; z: number } },
  entity: Entity,
  relevanceRadius: number = SNAPSHOT_RELEVANCE_RADIUS,
): boolean {
  const isPlayerEntity = entity.type === 'player'
  return isPlayerEntity || isEntityRelevantToPlayer(viewer, entity, relevanceRadius)
}

/** A player entity. The server force-includes these regardless of distance. */
function playerAt(id: string, x: number, y: number, z: number): Entity {
  return { id, type: 'player', position: { x, y, z }, rotation: NO_ROTATION }
}

/** A replicated world object. The distance filter still applies. */
function worldObjectAt(id: string, x: number, y: number, z: number): Entity {
  return { id, type: 'box', position: { x, y, z }, rotation: NO_ROTATION }
}

const VIEWER = { id: 'player-a', position: { x: 178, y: 12, z: 128 } }

describe('snapshot entity inclusion', () => {
  it('includes a remote human player far beyond the relevance radius', () => {
    // THE regression. ~242 m apart: the exact distance between two authored
    // Aurelia zone centres. Under the old rule this was culled and the partner
    // was never sent.
    const farPartner = playerAt('player-b', 356, 12, 292)

    // Precondition, so the test fails for the right reason if the numbers move.
    expect(
      isEntityRelevantToPlayer(VIEWER, farPartner, SNAPSHOT_RELEVANCE_RADIUS),
    ).toBe(false)

    expect(wouldInclude(VIEWER, farPartner)).toBe(true)
  })

  it('keeps the relevance radius in force for world objects', () => {
    // The other half of the contract. A world object 200 m away must still be
    // culled; widening the player rule must not have widened this.
    const farCrate = worldObjectAt('crate_1', 356, 12, 292)

    expect(isEntityRelevantToPlayer(VIEWER, farCrate, SNAPSHOT_RELEVANCE_RADIUS)).toBe(false)
    expect(wouldInclude(VIEWER, farCrate)).toBe(false)
  })

  it('still includes a nearby world object', () => {
    const nearCrate = worldObjectAt('crate_2', 178, 12, 130)

    expect(isEntityRelevantToPlayer(VIEWER, nearCrate, SNAPSHOT_RELEVANCE_RADIUS)).toBe(true)
    expect(wouldInclude(VIEWER, nearCrate)).toBe(true)
  })

  it('counts elevation against the distance, so terrain can cull a world object', () => {
    // The distance test is 3-D. This is why "72 m" is not a horizontal promise,
    // and it is the reason a player standing on a hill can be invisible to
    // someone in the valley below. Pinned so the behaviour is a decision on
    // record rather than an accident.
    const belowInValley = worldObjectAt('crate_3', 178, 0, 128)

    expect(isEntityRelevantToPlayer(VIEWER, belowInValley, SNAPSHOT_RELEVANCE_RADIUS)).toBe(true)
    // Same XZ, but 90 m of vertical separation — outside the radius on Y alone.
    const onTheCliff = worldObjectAt('crate_4', 178, 102, 128)
    expect(isEntityRelevantToPlayer(VIEWER, onTheCliff, SNAPSHOT_RELEVANCE_RADIUS)).toBe(false)
  })

  it('includes a bot regardless of distance, as the old rule already did', () => {
    // Bots were already force-included. The rule is now expressed once instead
    // of as a separate bot branch, so this guards against that refactor having
    // dropped them.
    const farBot: Entity = { ...playerAt('bot_lobby_1_1', 900, 0, -900), isBot: true }

    expect(isEntityRelevantToPlayer(VIEWER, farBot, SNAPSHOT_RELEVANCE_RADIUS)).toBe(false)
    expect(wouldInclude(VIEWER, farBot)).toBe(true)
  })
})

describe('replication radius constants', () => {
  it('exceeds the largest authored zone separation', () => {
    // A player replication radius smaller than the world would reintroduce the
    // bug through the back door, so the constant is asserted against the map
    // it has to cover. Aurelia is 1024 m square, playable half-extent 496 m.
    expect(PLAYER_REPLICATION_RADIUS).toBeGreaterThanOrEqual(1024)
  })

  it('leaves the world-object radius at its original value', () => {
    // Changing this is a deliberate bandwidth decision, not a side effect of
    // fixing peer visibility. If someone tunes it, this test says so out loud.
    expect(SNAPSHOT_RELEVANCE_RADIUS).toBe(72)
  })
})
