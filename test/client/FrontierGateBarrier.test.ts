/**
 * The anti-creep gate barriers.
 *
 * THE BUG THIS PINS. `installBarriers` used to place a box at every one of the
 * 36 rim positions, so the ring was a complete circle: the only way into a
 * settlement was to already be inside it. A player spawning at Sunwell could not
 * walk to the citadel at all, and the castle's own gatehouse at z=44 stood
 * unreachable behind an invisible wall 28 m outside the curtain wall. Reported
 * from the live map as "invisible barriers so nobody can enter", and exact.
 *
 * The fix is a GATE aligned with each settlement's gatehouse, which costs
 * nothing: mobs are excluded at spawn time by `isInsideFrontierSafeZone`
 * (FrontierPackSpawner skips an in-zone slot rather than relocating it) and
 * leash to their anchor, and a combat-locked player is repelled by
 * `enforceGates` whether or not a physical box is in the way. A collider that
 * seals a settlement from everyone was never what kept the creeps out.
 */

import { describe, expect, it } from 'vitest';
import { FrontierCombatLockSystem } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierCombatLockSystem';
import { FRONTIER_SAFE_ZONES } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts';

interface Placed {
  id: string;
  position: { x: number; y: number; z: number };
  halfExtents: { x: number; y: number; z: number };
}

/** A flat, sampled terrain: the ring's geometry is what is under test, not the ground. */
const FLAT_GROUND = 2;

/** Installs the ring for one zone and returns its placements. */
function installRing(zone: (typeof FRONTIER_SAFE_ZONES)[number]): Placed[] {
  const placed: Placed[] = [];
  const system = new FrontierCombatLockSystem({
    tags: {
      addConditionTag: () => {},
      removeConditionTag: () => {},
      hasAllTags: () => false,
    },
    gates: {
      upsertDynamicCollider: (id, position, halfExtents) => {
        placed.push({ id, position: { ...position }, halfExtents: { ...halfExtents } });
      },
      removeDynamicCollider: () => {},
      getTerrainHeightAt: () => FLAT_GROUND,
    },
    movement: null,
    getPosition: null,
    enableLogging: false,
  });
  // `installBarriers` walks EVERY zone; the caller's zone is the one under test.
  system.installBarriers();
  const prefix = `frontier_gate_${zone.id}_`;
  return placed.filter((entry) => entry.id.startsWith(prefix));
}

function blocksAt(placed: Placed[], px: number, pz: number): boolean {
  return placed.some((entry) =>
    Math.abs(px - entry.position.x) <= entry.halfExtents.x &&
    Math.abs(pz - entry.position.z) <= entry.halfExtents.z);
}

/** Shortest wrapped difference between two angles, in radians. */
function angleDelta(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

describe('settlement gate barriers', () => {
  for (const zone of FRONTIER_SAFE_ZONES) {
    describe(zone.id, () => {
      const placed = installRing(zone);

      it('builds a ring at all', () => {
        // A zone with no boxes is an open field, and a regression that deletes
        // the ring must not read as "the gate bug is fixed".
        expect(placed.length).toBeGreaterThan(10);
      });

      it('leaves a walkable opening at the gate angle', () => {
        // THE REGRESSION. Walk a ray outward through the gate direction and find
        // the first box that would stop you.
        let blockedAt = Number.POSITIVE_INFINITY;
        for (let distance = 0; distance <= zone.radius + 60; distance += 0.5) {
          if (blocksAt(placed, zone.x + Math.cos(zone.gateAngle) * distance, zone.z + Math.sin(zone.gateAngle) * distance)) {
            blockedAt = distance;
            break;
          }
        }
        // The whole settlement, plus a margin beyond the rim, must be walkable.
        expect(blockedAt, `the gate is blocked at ${blockedAt} m`).toBeGreaterThan(zone.radius + 10);
      });

      it('still closes the ring everywhere else', () => {
        // The gate must not become a missing wall. Sample the rim all the way
        // round and confirm every direction outside the gate is still stopped.
        const leaks: number[] = [];
        for (let probe = 0; probe < 48; probe += 1) {
          const angle = (probe / 48) * Math.PI * 2;
          if (angleDelta(angle, zone.gateAngle) < 0.3) continue;
          let blocked = false;
          for (let distance = zone.radius - 40; distance <= zone.radius + 40; distance += 1) {
            if (blocksAt(placed, zone.x + Math.cos(angle) * distance, zone.z + Math.sin(angle) * distance)) {
              blocked = true;
              break;
            }
          }
          if (!blocked) leaks.push(Math.round((angle * 180) / Math.PI));
        }
        expect(leaks, `the ring is open at ${leaks.join(', ')} degrees`).toEqual([]);
      });

      it('seats every segment on its own ground', () => {
        // The other half of the fix: one centre height for all 36 segments made
        // the ring hang on the low side and bury it on the high side. A flat
        // terrain makes every placement equal, so a regression to a single datum
        // is caught by the value rather than by the shape.
        for (const entry of placed) {
          expect(entry.position.y - entry.halfExtents.y).toBeCloseTo(FLAT_GROUND, 6);
          expect(entry.halfExtents.y).toBeCloseTo(1.5, 6);
        }
      });
    });
  }
});
