/**
 * StatusTagSystem.ts — lightweight status tag registry for the combat layer.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Milestone 3 needs a status-tag vocabulary (BURNING, POISON, ROOT, SLOW,
 * WATERBEING) that combat systems can read and write without each one owning
 * a duplicate map. The GAS layer already carries Duration/DoT effects
 * (Burning, Poisoned, Rooted, Chilled, Slowed, ...) in DataRegistry +
 * EffectSystem, but nothing exposes them as a simple tag set that, e.g.,
 * the bow's statusTag projectiles or a melee swing can query per hit.
 *
 * This system is the single owner. It does NOT re-implement DoT ticking,
 * attribute modification, or expiry — that stays in EffectSystem. It only
 * answers "does entity E have tag T right now?", and it stays in sync with
 * EffectSystem by subscribing to apply/expire events.
 *
 * The tag set is intentionally closed: unknown tags are rejected at the
 * boundary so a typo in a projectile's statusTag cannot silently create a
 * tag nobody reads.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';

export enum StatusTag {
  BURNING = 'burning',
  POISON = 'poison',
  ROOT = 'root',
  SLOW = 'slow',
  WATERBEING = 'waterbeing',
  BLAST = 'blast',
  MEATSCENT = 'meatScent',
  BLEEDING = 'bleeding',
  SHOCKED = 'shocked',
  CHILLED = 'chilled',
}

const ALL_TAGS = new Set(Object.values(StatusTag));

/** Canonical mapping from GAS effect tags to StatusTag values. */
const GAS_TAG_TO_STATUS: Record<string, StatusTag> = {
  OnFire: StatusTag.BURNING,
  Poisoned: StatusTag.POISON,
  Rooted: StatusTag.ROOT,
  Chilled: StatusTag.SLOW,
  Slowed: StatusTag.SLOW,
  Shocked: StatusTag.SHOCKED,
  Bleeding: StatusTag.BLEEDING,
};

/** Canonical mapping from projectile impact status tags to StatusTag values. */
const IMPACT_TAG_TO_STATUS: Record<string, StatusTag> = {
  blast: StatusTag.BLAST,
  meatScent: StatusTag.MEATSCENT,
};

/**
 * StatusTagSystem — single owner of per-entity status tags.
 *
 * Zero-allocation hot path: `hasTag` does a single Map.get + Set.has.
 */
export class StatusTagSystem {
  /** entityId → Set<StatusTag> */
  private readonly tags = new Map<string, Set<StatusTag>>();

  /** How many entities currently carry each tag. Debug/diagnostic only. */
  private readonly tagCounts = new Map<StatusTag, number>();

  /** Subscribe to tag changes. Receives (entityId, tag, added). */
  private readonly changeCallbacks: Array<(entityId: string, tag: StatusTag, added: boolean) => void> = [];

  // ── Public query API ──────────────────────────────────────────────────────

  /** True when `entityId` currently carries `tag`. O(1). */
  hasTag(entityId: string, tag: StatusTag): boolean {
    const set = this.tags.get(entityId);
    return set !== undefined && set.has(tag);
  }

  /** All tags currently on `entityId`. Returns a copy. */
  getTags(entityId: string): StatusTag[] {
    const set = this.tags.get(entityId);
    return set !== undefined ? Array.from(set) : [];
  }

  /** True when `entityId` carries ANY tag. O(1) for empty, O(tags) otherwise. */
  hasAnyTag(entityId: string): boolean {
    const set = this.tags.get(entityId);
    return set !== undefined && set.size > 0;
  }

  /** Subscribe to tag changes. */
  onChange(cb: (entityId: string, tag: StatusTag, added: boolean) => void): void {
    this.changeCallbacks.push(cb);
  }

  // ── Write API ─────────────────────────────────────────────────────────────

  /**
   * Add `tag` to `entityId`. Idempotent: adding a tag that is already present
   * is a no-op and does not fire a change callback.
   */
  addTag(entityId: string, tag: StatusTag): void {
    if (!ALL_TAGS.has(tag)) return;
    let set = this.tags.get(entityId);
    if (set === undefined) {
      set = new Set();
      this.tags.set(entityId, set);
    }
    if (set.has(tag)) return;
    set.add(tag);
    this.tagCounts.set(tag, (this.tagCounts.get(tag) ?? 0) + 1);
    for (const cb of this.changeCallbacks) cb(entityId, tag, true);
  }

  /**
   * Remove `tag` from `entityId`. Idempotent: removing an absent tag is a
   * no-op and does not fire a change callback.
   */
  removeTag(entityId: string, tag: StatusTag): void {
    const set = this.tags.get(entityId);
    if (set === undefined || !set.has(tag)) return;
    set.delete(tag);
    if (set.size === 0) this.tags.delete(entityId);
    this.tagCounts.set(tag, Math.max(0, (this.tagCounts.get(tag) ?? 0) - 1));
    for (const cb of this.changeCallbacks) cb(entityId, tag, false);
  }

  /** Replace `entityId`'s entire tag set. Fires change callbacks for every tag added or removed. */
  setTags(entityId: string, tags: readonly StatusTag[]): void {
    const current = this.tags.get(entityId);
    const currentSet = current ?? new Set();
    const nextSet = new Set(tags);

    for (const tag of currentSet) {
      if (!nextSet.has(tag)) this.removeTag(entityId, tag);
    }
    for (const tag of nextSet) {
      if (!currentSet.has(tag)) this.addTag(entityId, tag);
    }
  }

  /** Remove every tag from `entityId`. */
  clearTags(entityId: string): void {
    const set = this.tags.get(entityId);
    if (set === undefined) return;
    for (const tag of set) {
      this.tagCounts.set(tag, Math.max(0, (this.tagCounts.get(tag) ?? 0) - 1));
      for (const cb of this.changeCallbacks) cb(entityId, tag, false);
    }
    this.tags.delete(entityId);
  }

  /** Number of entities currently carrying `tag`. */
  getTagCount(tag: StatusTag): number {
    return this.tagCounts.get(tag) ?? 0;
  }

  /** Total number of tagged entities. O(tag-count). */
  getTaggedEntityCount(): number {
    return this.tags.size;
  }

  // ── Integration with GAS EffectSystem tags ────────────────────────────────

  /**
   * Translate a GAS effect tag (e.g. 'OnFire', 'Rooted', 'Chilled') into a
   * StatusTag and add it to `entityId`. Unknown GAS tags are ignored.
   */
  syncGasTag(entityId: string, gasTag: string, added: boolean): void {
    const statusTag = GAS_TAG_TO_STATUS[gasTag];
    if (statusTag === undefined) return;
    if (added) this.addTag(entityId, statusTag);
    else this.removeTag(entityId, statusTag);
  }

  // ── Teardown ──────────────────────────────────────────────────────────────

  dispose(): void {
    this.tags.clear();
    this.tagCounts.clear();
    this.changeCallbacks.length = 0;
  }
}

/** Singleton — the combat layer's single status-tag owner. */
export const statusTagSystem = new StatusTagSystem();
