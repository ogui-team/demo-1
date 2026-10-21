/**
 * The collision-group mapping.
 *
 * WHAT THIS GUARDS
 * ----------------
 * The interaction matrix is the ONE owner of "which layers interact". It used
 * to be read by the legacy narrow phase only, while the Rapier backend — the
 * one that resolves solid contacts by default — set NO collision groups at
 * all. Two owners of one mapping, and they disagreed: the legacy path skipped
 * every pair the matrix did not list, and the Rapier path tested all of them.
 *
 * The matrix is now encoded into Rapier's interaction groups, so the two
 * backends answer the same question the same way. The properties that have
 * to hold:
 *
 *   1. Every pair the matrix lists interacts, in BOTH orders.
 *   2. Every pair it does not list does NOT interact — including a layer
 *      against ITSELF, which is why a player's filter mask does not contain
 *      the player's own bit.
 *   3. A layer the matrix has never heard of interacts with nothing. That is
 *      the matrix's own rule ("everything not listed is skipped"), expressed
 *      the way the solver reads it.
 *   4. The encoding is DETERMINISTIC: two registries built from the same
 *      matrix produce the same numbers, on every machine.
 */

import { describe, expect, it } from 'vitest';

import {
  COLLISION_LAYER_LIMIT,
  COLLISION_MATRIX,
  CollisionGroupRegistry,
  packCollisionGroups,
} from '@engine/2-systems/gameplay/systems/physics/CollisionGroups';

/** The layers the engine names. */
const KNOWN_LAYERS = ['player', 'enemy', 'projectile', 'environment', 'trigger'];

/** Is this unordered pair in the matrix? */
function inMatrix(a: string, b: string): boolean {
  return COLLISION_MATRIX.some(
    ([l1, l2]) => (l1 === a && l2 === b) || (l1 === b && l2 === a),
  );
}

/**
 * Rapier's own interaction test, decoded from the packed groups.
 *
 * Two colliders interact when
 *   (A.memberships & B.filter) !== 0 AND (B.memberships & A.filter) !== 0.
 */
function rapierInteracts(groupsA: number, groupsB: number): boolean {
  const membershipA = (groupsA >>> 16) & 0xffff;
  const filterA = groupsA & 0xffff;
  const membershipB = (groupsB >>> 16) & 0xffff;
  const filterB = groupsB & 0xffff;
  return (membershipA & filterB) !== 0 && (membershipB & filterA) !== 0;
}

describe('CollisionGroups — the one owner of the layer mapping', () => {
  it('agrees with the matrix on every ordered pair of known layers', () => {
    const registry = new CollisionGroupRegistry();
    for (const a of KNOWN_LAYERS) {
      for (const b of KNOWN_LAYERS) {
        expect(registry.interacts(a, b)).toBe(inMatrix(a, b));
      }
    }
  });

  it('encodes the matrix into Rapier groups that agree with it', () => {
    const registry = new CollisionGroupRegistry();
    for (const a of KNOWN_LAYERS) {
      for (const b of KNOWN_LAYERS) {
        const groupsA = registry.groupsFor(a);
        const groupsB = registry.groupsFor(b);
        expect(rapierInteracts(groupsA, groupsB)).toBe(inMatrix(a, b));
      }
    }
  });

  it('never lets a layer interact with ITSELF', () => {
    const registry = new CollisionGroupRegistry();
    for (const layer of KNOWN_LAYERS) {
      expect(registry.interacts(layer, layer)).toBe(false);
      expect(rapierInteracts(registry.groupsFor(layer), registry.groupsFor(layer))).toBe(false);
    }
  });

  it('gives a layer the matrix has never heard of an empty filter', () => {
    const registry = new CollisionGroupRegistry();
    const custom = registry.groupsFor('boss');

    // A filter of zero means "interacts with nothing", including itself.
    expect(custom & 0xffff).toBe(0);
    expect(registry.interacts('boss', 'player')).toBe(false);
    expect(rapierInteracts(custom, registry.groupsFor('player'))).toBe(false);
    expect(rapierInteracts(custom, custom)).toBe(false);
  });

  it('packs the membership mask into the high half and the filter into the low half', () => {
    const registry = new CollisionGroupRegistry();
    const groups = registry.groupsFor('enemy');
    const membership = (groups >>> 16) & 0xffff;
    const filter = groups & 0xffff;

    expect(membership).toBe(registry.membershipFor('enemy'));
    expect(filter).toBe(registry.filterFor('enemy'));
    // The enemy's filter holds the layers the matrix pairs it with, and NOT
    // the enemy's own bit — that is what stops mob-versus-mob.
    expect(filter & registry.membershipFor('enemy')).toBe(0);
    expect(filter & registry.membershipFor('environment')).not.toBe(0);
  });

  it('is deterministic: two registries from the same matrix agree', () => {
    const a = new CollisionGroupRegistry();
    const b = new CollisionGroupRegistry();
    for (const layer of KNOWN_LAYERS) {
      expect(a.groupsFor(layer)).toBe(b.groupsFor(layer));
    }
  });

  it('reports a layer it cannot encode instead of folding it into another one', () => {
    const registry = new CollisionGroupRegistry(COLLISION_MATRIX, 2);
    // Two bits for the matrix's own layers; a third layer has none.
    const overflow = registry.groupsFor('custom-layer');

    expect(overflow).toBe(0);
    expect(registry.unencodableLayers()).toContain('custom-layer');
  });

  it('exposes the layer limit it was built with', () => {
    expect(COLLISION_LAYER_LIMIT).toBe(16);
    const registry = new CollisionGroupRegistry();
    expect(registry.knownLayers().sort()).toEqual([...KNOWN_LAYERS].sort());
  });

  it('packs the masks the way Rapier reads them', () => {
    expect(packCollisionGroups(0x0001, 0x0002)).toBe((0x0001 << 16) | 0x0002);
    expect(packCollisionGroups(0x1_0000, 0)).toBe(0);
  });
});
