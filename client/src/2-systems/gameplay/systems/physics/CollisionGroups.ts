/**
 * 2-systems/gameplay/systems/physics/CollisionGroups.ts
 *
 * THE OWNER OF THE LAYER → INTERACTION MAPPING.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The interaction matrix used to live in `PhysicsSystem.ts` and was read by
 * exactly one thing: the LEGACY narrow phase's `_shouldTest`. The Rapier
 * backend — the one that actually resolves solid contacts by default — set NO
 * collision groups at all, so every Rapier collider interacted with every
 * other one. Two owners of one mapping, and they disagreed: the legacy path
 * skipped a pair the matrix did not list, and the Rapier path tested it.
 *
 * A second owner of a mapping is not a convenience, it is the place the next
 * drift starts. So the matrix moved HERE, next to the code that encodes it,
 * and BOTH backends now read it:
 *
 *   - the legacy narrow phase asks `interacts(a, b)`;
 *   - the Rapier kernel asks `groupsFor(layer)` and hands the packed value to
 *     `ColliderDesc.setCollisionGroups`.
 *
 * THE ENCODING
 * ------------
 * Rapier packs a 32-bit interaction value: the HIGH 16 bits are the
 * membership mask, the LOW 16 bits the filter mask. Two colliders interact
 * when
 *
 *     (A.memberships & B.filter) !== 0  AND  (B.memberships & A.filter) !== 0
 *
 * A layer's membership is its own bit. A layer's filter is the OR of the
 * membership bits of the layers the matrix says it interacts with — and NOT
 * its own bit, because the matrix does not list a layer against itself: a
 * player must not collide with the player, and a mob must not collide with
 * the mob.
 *
 * A layer that appears in NO matrix row gets a membership bit and a filter of
 * ZERO, so it interacts with nothing at all. That is the matrix's own rule
 * ("everything not listed is skipped"), expressed the way the solver reads
 * it, and it is why the legacy path and the Rapier path now agree.
 */

import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
/**
 * The collision layers the engine knows about.
 *
 * The `string` tail is deliberate: `CollisionBodyConfig.layer` is free-form
 * and callers use their own names. The matrix is what decides what those
 * names mean.
 */
export type CollisionLayer = 'player' | 'enemy' | 'projectile' | 'environment' | 'trigger' | string;

/**
 * Pairs that should be tested. Everything not listed is skipped.
 *
 * THIS IS THE SINGLE SOURCE OF TRUTH for "which layers interact".
 */
export const COLLISION_MATRIX: ReadonlyArray<readonly [CollisionLayer, CollisionLayer]> = [
  ['player',     'environment'],
  ['player',     'enemy'],
  ['player',     'trigger'],
  ['enemy',      'environment'],
  ['enemy',      'trigger'],
  ['projectile', 'player'],
  ['projectile', 'enemy'],
  ['projectile', 'environment'],
];

/**
 * How many distinct layers can be encoded.
 *
 * Rapier's membership and filter masks are 16 bits each, so a 17th layer has
 * no bit to take. It is not silently folded into another layer: it is
 * reported, and it interacts with nothing.
 */
export const COLLISION_LAYER_LIMIT = 16;

/**
 * Pack a membership mask and a filter mask the way Rapier reads them.
 */
export function packCollisionGroups(membership: number, filter: number): number {
  return ((membership & 0xffff) << 16) | (filter & 0xffff);
}

/**
 * Assigns one bit per layer and derives the Rapier interaction groups.
 *
 * The layers named in the matrix are assigned their bits UP FRONT, so a
 * layer's filter mask is complete the moment it is first asked about: the
 * partners of a matrix layer are all matrix layers, and all of them already
 * have their bit. A layer discovered at runtime (a custom name from a
 * prefab) gets the next free bit and a filter of zero, because the matrix
 * says nothing about it and "nothing" means "interacts with nothing".
 */
export class CollisionGroupRegistry {
  private readonly layerLimit: number;
  private readonly bitByLayer = new Map<string, number>();
  private readonly partnersByLayer = new Map<string, string[]>();
  private readonly overLimitLayers = new Set<string>();
  private nextBit = 0;

  constructor(
    pairs: ReadonlyArray<readonly [string, string]> = COLLISION_MATRIX,
    layerLimit: number = COLLISION_LAYER_LIMIT,
  ) {
    this.layerLimit = Math.max(1, Math.floor(layerLimit));

    for (const [a, b] of pairs) {
      this.registerPartner(a, b);
      this.registerPartner(b, a);
    }
    // Assign the matrix layers' bits in a deterministic order (first
    // appearance), so the packed groups are the same on every machine and in
    // every test run.
    for (const [a, b] of pairs) {
      this.bitFor(a);
      this.bitFor(b);
    }
  }

  private registerPartner(layer: string, partner: string): void {
    const existing = this.partnersByLayer.get(layer);
    if (existing) {
      if (!existing.includes(partner)) existing.push(partner);
      return;
    }
    this.partnersByLayer.set(layer, [partner]);
  }

  /**
   * The bit this layer owns, or -1 when there is no bit left for it.
   */
  bitFor(layer: string): number {
    const existing = this.bitByLayer.get(layer);
    if (existing !== undefined) return existing;
    if (this.overLimitLayers.has(layer)) return -1;
    if (this.nextBit >= this.layerLimit) {
      this.overLimitLayers.add(layer);
      getEngineLogger().warn('CollisionGroupRegistry', `Layer "${layer}" has no collision-group bit left `
        + `(${this.layerLimit} layers are encoded). It will interact with nothing.`, );
      return -1;
    }
    const bit = this.nextBit;
    this.nextBit += 1;
    this.bitByLayer.set(layer, bit);
    return bit;
  }

  /** The membership mask of a layer. */
  membershipFor(layer: string): number {
    const bit = this.bitFor(layer);
    return bit < 0 ? 0 : 1 << bit;
  }

  /** The filter mask of a layer: the layers the matrix says it interacts with. */
  filterFor(layer: string): number {
    const partners = this.partnersByLayer.get(layer);
    if (!partners || partners.length === 0) return 0;
    let filter = 0;
    for (const partner of partners) {
      filter |= this.membershipFor(partner);
    }
    return filter;
  }

  /**
   * The packed Rapier interaction groups for a layer.
   *
   * Pass this straight to `ColliderDesc.setCollisionGroups`.
   */
  groupsFor(layer: string): number {
    return packCollisionGroups(this.membershipFor(layer), this.filterFor(layer));
  }

  /**
   * Do these two layers interact?
   *
   * The same question the legacy narrow phase asks, answered by the same
   * matrix. A layer that is not in the matrix interacts with nothing.
   */
  interacts(a: string, b: string): boolean {
    if (a === b) return false;
    const partners = this.partnersByLayer.get(a);
    if (!partners) return false;
    return partners.includes(b);
  }

  /** The layers this registry knows about, for diagnostics. */
  knownLayers(): string[] {
    return [...this.bitByLayer.keys()];
  }

  /** Layers that could not be encoded, for diagnostics. */
  unencodableLayers(): string[] {
    return [...this.overLimitLayers];
  }
}
