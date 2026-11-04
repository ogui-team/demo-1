/**
 * D2-style treasure class loot - server side of d2decomped Phase 3.
 *
 * WHY THIS EXISTS
 * ---------------
 * The shared module (packages/shared-contracts/src/gameplay/d2-loot-rules.ts)
 * owns the treasure-class rolling logic: rollTreasureClass produces
 * D2DropRoll[] ({ itemId, quality, quantity }). That is the ONE definition
 * both the server and the client singleplayer roll read. This file is the
 * server-side adapter that turns a rolled drop into a placed world object,
 * using the server world-object id generator and the mob death position.
 *
 * LAYERING
 * -------
 * This does NOT replace FrontierLootTable / createLootRoller. The existing
 * loot tables (loot_low, loot_mid, ...) remain the live path. Treasure
 * classes are an ADDITIONAL capability layered on top, for mobs that carry an
 * authored TC id. A mob without a TC id keeps using the existing tables, so
 * nothing regresses.
 *
 * AUTHORITY
 * --------
 * The roll runs on the server, from the server RNG. The client never rolls
 * a TC drop. quality rides on the drop as metadata so the client renders
 * the same item the server decided; it is never re-derived client-side.
 *
 * BLACK-HOLE CLASSIFIER
 * ---------------------
 * Unknown input stays observable. A TC id missing from the registry yields an
 * empty drop list (nothing placed, never a substituted item). A sub-TC entry
 * naming an unknown TC contributes nothing. There is no catch-all default
 * that maps an unrecognised input to a concrete result.
 */

import { type Vec3 } from '../sessionContracts';
import {
  rollTreasureClass,
  isValidTreasureClass,
  buildTreasureClassRegistry,
  isD2ItemQuality,
  type D2TreasureClass,
  type D2TreasureClassEntry,
  type D2QualityChances,
  type D2DropRoll,
  type D2ItemQuality,
} from '@shared/contracts';

/** A treasure-class drop ready to be placed as a world object. */
export interface D2TreasureClassDrop {
  /** Server-generated world object id. */
  worldObjectId: string;
  /** Item group id from the TC entry (resolved by the catalog later). */
  itemId: string;
  quantity: number;
  position: Vec3;
  /** The rolled quality. Advisory for rendering; never re-derived. */
  quality: D2ItemQuality;
  /** Which TC produced this drop, for analytics and rebuild. */
  sourceTableId: string;
}

/**
 * Roll a treasure class for a monster kill and convert the result into
 * server-side drops ready to place.
 *
 * Returns an empty array when tcId is unknown to the registry - observable
 * absence, not a substitution. Quality chances are passed in (not authored
 * here) so a single balance table owns them.
 */
export function rollD2TreasureClassDrops(
  tcId: string,
  registry: ReadonlyMap<string, D2TreasureClass>,
  monsterLevel: number,
  qualityChances: D2QualityChances,
  position: Vec3,
  nextWorldObjectId: () => string,
  next: () => number,
): D2TreasureClassDrop[] {
  const rolls: D2DropRoll[] = rollTreasureClass(tcId, registry, monsterLevel, qualityChances, next);

  const out: D2TreasureClassDrop[] = [];
  for (const roll of rolls) {
    if (!isD2ItemQuality(roll.quality)) continue;
    out.push({
      worldObjectId: nextWorldObjectId(),
      itemId: roll.itemId,
      quantity: roll.quantity,
      position: { x: position.x, y: position.y, z: position.z },
      quality: roll.quality,
      sourceTableId: tcId,
    });
  }
  return out;
}

/**
 * Build a treasure-class registry from authored definitions.
 *
 * Re-exported thin wrapper so server callers import one module. Duplicate ids
 * throw - a config error, not a last-writer-wins.
 */
export function buildD2TreasureClassRegistry(
  tcs: readonly D2TreasureClass[],
): ReadonlyMap<string, D2TreasureClass> {
  return buildTreasureClassRegistry(tcs);
}

/**
 * Is this a well-formed treasure class? Load-time validation hook.
 */
export { isValidTreasureClass as isValidD2TreasureClass };

export type { D2TreasureClass, D2TreasureClassEntry, D2QualityChances, D2ItemQuality };
export { isD2ItemQuality };
