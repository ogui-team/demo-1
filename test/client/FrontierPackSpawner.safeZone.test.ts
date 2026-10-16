/**
 * Mobs must not stand inside a settlement, and the death loop that followed
 * from it must not come back.
 *
 * WHAT HAPPENED
 * -------------
 * The player spawns at Sunwell (178, 128). A pack anchored 48 m east followed
 * to the spawn point and settled there. Dying sent the player back to the
 * NEAREST respawn anchor — which was Sunwell, 0 m away, the same pack, forever.
 *
 * Measured live before the fix: 9 of 51 mobs within 10 m of the player, nearest
 * 1.8 m, and three consecutive deaths to three DIFFERENT entity ids
 * (entity_131, entity_136, entity_144).
 *
 * The respawn half of that fix lives in `AureliaFrontierRuntimeDirector` and is
 * not reachable from here — the director is a 4000-line class with a dozen
 * injected ports. What IS reachable, and what actually had to change for the
 * respawn half to be safe, is the spawner: settlements have to be mob-free
 * ground, otherwise "respawn in town" just puts the player back next to a mob
 * that is already standing on the square.
 *
 * These tests pin THAT invariant, because it is the one with no other guard.
 * Nothing in the pack AI consults the zone table, and the player-side combat
 * lock (`FrontierCombatLockSystem`) installs a barrier for the PLAYER only.
 */

import { describe, expect, it, vi } from 'vitest';
import { FrontierPackSpawner, type FrontierPackSpawnPort } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierPackSpawner';
import { FrontierPackSystem } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierPackSystem';
import { FRONTIER_SAFE_ZONES, isInsideFrontierSafeZone } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts';

// Authored safe zones, copied from the shipped table. Transcribed rather than
// imported-and-asserted-equal so that a change to the table cannot silently
// make this suite vacuous: if somebody widens a rim, the coordinates below are
// what the test still checks against.
const WILLOWMERE = { x: -318, z: 268, radius: 62 };
const CROWNSPIRE = { x: 0, z: 0, radius: 92 };

/** Records every spawn so a test can assert on the actual placement. */
function makePort() {
  const spawns: Array<{ x: number; z: number }> = [];
  const port: FrontierPackSpawnPort = {
    spawnDummy: (x, _y, z) => {
      spawns.push({ x, z });
      return { id: `handle_${spawns.length}` };
    },
    despawnDummiesBySource: () => spawns.length,
  };
  return { port, spawns };
}

function makeSpawner(
  port: FrontierPackSpawnPort,
  player: { x: number; z: number } | null,
): FrontierPackSpawner {
  const pack = new FrontierPackSystem({
    getPlayer: () => (player ? { position: { x: player.x, y: 0, z: player.z } } : null),
  } as never);
  return new FrontierPackSpawner({
    pack,
    port,
    getPlayerXZ: () => player,
    terrainHeightAt: () => 0,
  });
}

describe('FrontierPackSpawner — settlements are not mob ground', () => {
  it('spawns nothing when the whole disc sits inside a safe zone', () => {
    // Crownspire has a 92 m rim. A disc wide enough to matter, centred on it,
    // is entirely inside — so a pack requested there must come back empty
    // rather than populate the courtyard.
    const { port, spawns } = makePort();
    const spawner = makeSpawner(port, null);
    const result = spawner.spawnPack(20, CROWNSPIRE.x, CROWNSPIRE.z, { radiusMeters: 40 });

    expect(spawns).toHaveLength(0);
    expect(result.spawned).toBe(0);
  });

  it('skips only the slots inside the rim, keeping the ones outside', () => {
    // The important half. A pack straddling the boundary must still produce
    // mobs on the far side: the safe zone is a hole in the disc, not a veto on
    // the whole spawn. Silently dropping the entire pack would be a much more
    // visible bug than the one being fixed, and just as wrong.
    const { port, spawns } = makePort();
    const spawner = makeSpawner(port, null);
    // Anchor just outside the rim so roughly half the disc lands inside.
    const result = spawner.spawnPack(24, WILLOWMERE.x, WILLOWMERE.z - WILLOWMERE.radius - 20, {
      radiusMeters: 40,
    });

    expect(result.spawned).toBeGreaterThan(0);
    expect(result.spawned).toBeLessThan(24);
    for (const spawn of spawns) {
      expect(isInsideFrontierSafeZone(spawn.x, spawn.z)).toBe(false);
    }
  });

  it('never places a mob inside any safe zone, for any anchor in the world', () => {
    // The property, not the two cases above. Sweeps a grid of anchors across
    // the whole playable area and asserts the invariant everywhere, which is
    // what would catch a rim being widened later.
    const { port, spawns } = makePort();
    const spawner = makeSpawner(port, null);

    for (let x = -400; x <= 400; x += 97) {
      for (let z = -400; z <= 400; z += 97) {
        spawner.spawnPack(8, x, z, { radiusMeters: 30 });
      }
    }

    const violations = spawns.filter((s) => isInsideFrontierSafeZone(s.x, s.z));
    expect(violations).toEqual([]);
  });

  it('leaves open country completely untouched', () => {
    // The regression guard for the fix itself: a pack in the wild must be
    // unaffected. If this ever drops below its requested count, the safe-zone
    // filter is leaking into places it has no business being.
    const { port, spawns } = makePort();
    const spawner = makeSpawner(port, null);
    // Far from both rims, in the middle of the Ash Wastes side of the map.
    const result = spawner.spawnPack(10, -400, -400, { radiusMeters: 25 });

    expect(result.spawned).toBe(10);
    expect(spawns).toHaveLength(10);
  });

  it('reports the honest count rather than padding the pack back to full', () => {
    // `spawned` is the only signal that a pack came up short. Padding it would
    // hide an under-filled pack behind a healthy-looking number, and the
    // under-fill is exactly what a player would notice as "the pack feels thin".
    const { port } = makePort();
    const spawner = makeSpawner(port, null);
    const result = spawner.spawnPack(30, CROWNSPIRE.x, CROWNSPIRE.z, { radiusMeters: 60 });

    expect(result.spawned).toBe(0);
    expect(result.requested).toBe(30);
  });
});

describe('the shipped safe-zone table', () => {
  it('matches the coordinates these tests assume', () => {
    // If the authored rims move, the grid sweep above still passes — it asks
    // the table, not these numbers. This assertion is what makes the sweep
    // meaningful, by pinning the table to the world this suite was written for.
    const willowmere = FRONTIER_SAFE_ZONES.find((z) => z.id === 'willowmere');
    const crownspire = FRONTIER_SAFE_ZONES.find((z) => z.id === 'crownspire');
    expect(willowmere).toMatchObject({ x: WILLOWMERE.x, z: WILLOWMERE.z, radius: WILLOWMERE.radius });
    expect(crownspire).toMatchObject({ x: CROWNSPIRE.x, z: CROWNSPIRE.z, radius: CROWNSPIRE.radius });
  });

  it('keeps the spawn point OUTSIDE every rim', () => {
    // The premise of the whole design. Sunwell (178, 128) is an outpost and is
    // deliberately not a safe zone, so a player who dies in open country is
    // sent to a settlement rather than back to the spot that killed them. If a
    // future change made Sunwell safe, the death loop would return in a new
    // form: the player would be safe and unable to leave.
    const SUNWELL = { x: 178, z: 128 };
    expect(isInsideFrontierSafeZone(SUNWELL.x, SUNWELL.z)).toBe(false);
  });
});
