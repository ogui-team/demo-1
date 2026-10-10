import { describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { DummyEnemySystem } from '@engine/gameplay/systems/spawning/DummyEnemySystem'

/**
 * A local kill is not a frontier event while the server owns the frontier.
 *
 * THE HOLE THIS LOCKS
 * -------------------
 * `setLocalSpawningSuppressed` stops the client SPAWNING dummies on a connected
 * frontier session — the server simulates the pack, rolls the loot and places it
 * through `_placeLootDrop`. It gates spawning, not the lives of mobs that already
 * exist, so a local dummy that survived the session boundary could still die and fire
 * `DUMMY_ENEMY_KILLED`. The director then rolled a drop and settled it through the
 * local grant — the one path that exists precisely for drops the server has never
 * heard of. The item was never persisted, never seen by another player, and handed
 * over by a client the server does not model.
 *
 * WHY ONE OF THESE IS A SOURCE CHECK
 * ----------------------------------
 * `AureliaFrontierRuntimeDirector` builds pack bridges, spawners and terrain
 * resolvers in its constructor, so exercising `handleEnemyKilled` for real means
 * standing up most of the engine. The guard is one early return, and the property
 * that actually matters about an early return is its POSITION: after the roll it
 * would be decoration.
 *
 * So the ordering is asserted against the source — and with it, the region itself is
 * asserted non-empty. A source-scanning check whose extraction matches nothing passes
 * on any input whatsoever, which is the failure mode that makes these tests
 * worthless; asserting the region was found removes exactly that. The predicate
 * itself is tested behaviourally below, so this file is one behavioural test plus one
 * ordered-source test, not two guesses.
 */

const DIRECTOR_PATH = path.resolve(
  __dirname,
  '../../../../client/src/4-runtime/ui/AureliaFrontierRuntimeDirector.ts',
)

function handleEnemyKilledRegion(): string {
  const source = fs.readFileSync(DIRECTOR_PATH, 'utf-8');
  const start = source.indexOf('private handleEnemyKilled(');
  expect(start, 'handleEnemyKilled not found — the method was renamed or moved').toBeGreaterThan(-1);

  // Region ends at the next method declaration at the same indentation, so the
  // indices below cannot silently walk into unrelated code.
  const next = source.indexOf('\n  private ', start + 1);
  const region = source.slice(start, next === -1 ? source.length : next);

  // Without this the whole file is a valid "region" and an absent guard passes.
  expect(region.length).toBeGreaterThan(200);
  return region;
}

describe('DummyEnemySystem.isLocalSpawningSuppressed', () => {
  it('reports what the injected predicate reports', () => {
    const system = Object.create(DummyEnemySystem.prototype) as DummyEnemySystem;
    const predicate = vi.fn(() => true);
    system.setLocalSpawningSuppressed(predicate);

    expect(system.isLocalSpawningSuppressed()).toBe(true);
    expect(predicate).toHaveBeenCalled();
  });

  it('is false with no predicate, so singleplayer is never suppressed by accident', () => {
    const system = Object.create(DummyEnemySystem.prototype) as DummyEnemySystem;

    // The absent case is the one that matters: `undefined` is not `true`, and a
    // truthiness slip here would silently delete every drop in every mode.
    expect(system.isLocalSpawningSuppressed()).toBe(false);
  });

  it('is false when the predicate returns something that is not true', () => {
    const system = Object.create(DummyEnemySystem.prototype) as DummyEnemySystem;
    system.setLocalSpawningSuppressed(() => 'yes' as unknown as boolean);

    expect(system.isLocalSpawningSuppressed()).toBe(false);
  })
})

describe('AureliaFrontierRuntimeDirector — local kills while the server owns the frontier', () => {
  it('consults the same predicate the spawners consult', () => {
    const region = handleEnemyKilledRegion()

    expect(region).toContain('isLocalSpawningSuppressed')
  })

  it('returns BEFORE the loot is rolled, not after', () => {
    const region = handleEnemyKilledRegion()
    const guardAt = region.indexOf('isLocalSpawningSuppressed')
    const rollAt = region.indexOf('this.loot.rollDrop(')

    expect(guardAt, 'guard missing from the kill handler').toBeGreaterThan(-1);
    expect(rollAt, 'the loot roll is gone from the kill handler — is this still the right method?').toBeGreaterThan(-1)

    // The whole value of an early return is its position. After the roll it would be a
    // comment with braces.
    expect(guardAt).toBeLessThan(rollAt)
  })

  it('leaves the ordinary kill path intact', () => {
    const region = handleEnemyKilledRegion()

    // A guard keyed on the wrong condition loses every drop in every mode, which is a
    // worse failure than the one it fixes and reads as "loot is broken".
    expect(region).toContain('groundDrops.spawnFrom(')
  })
})