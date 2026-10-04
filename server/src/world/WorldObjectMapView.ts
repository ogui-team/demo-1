/**
 * WorldObjectMapView — a `Map` that is a *window* onto a `WorldObjectStore`.
 *
 * WHY THIS EXISTS
 * ---------------
 * `GameSession` had ~20 call sites reading and writing world-object state
 * (`this.worldObjects.get/set/delete/values/size`) across the join path, the
 * snapshot path, the purge path and the actor host. Replacing that map with the
 * store is the right change; rewriting all 20 sites in the same commit is a
 * large, hard-to-review diff that touches code unrelated to ownership.
 *
 * So the map stays — as a facade. Every operation forwards to the store, which
 * means ownership is enforced no matter which of those 20 sites touches the
 * data, and the migration can happen later at leisure. A `Map` subclass is used
 * rather than a plain object literal because the existing signatures already
 * demand `Map<string, WorldObjectState>` and a hand-rolled object would force
 * a cast at every one of them.
 *
 * The important asymmetry: this view is a *view*, not a second source of
 * truth. It holds no state of its own, so it cannot drift from the store.
 */

import { type WorldObjectState } from './WorldObjects';
import { type ManagedWorldObject, type WorldObjectStore } from './WorldObjectStore';

/**
 * Options forwarded to `WorldObjectStore.upsert` when a caller writes through
 * this view without naming an owner. A bare `set()` is not a statement about
 * ownership, so it never changes who may write the object afterwards.
 */
export interface WorldObjectMapWriteMeta {
  ownerPlayerId?: string | null;
  serverAuthoritative?: boolean;
}

export class WorldObjectMapView extends Map<string, WorldObjectState> {
  private readonly store: WorldObjectStore;
  private writeMeta: WorldObjectMapWriteMeta = {};

  constructor(store: WorldObjectStore) {
    // The base Map is never populated; every accessor below overrides.
    super();
    this.store = store;
  }

  /**
   * Set the ownership metadata applied to subsequent writes.
   *
   * Scoped and explicit rather than a global default, because "this write comes
   * from player X" is exactly the information the store needs and guessing it
   * would reintroduce the client-owned-ownership bug this whole module exists
   * to fix. The session sets it immediately around a legacy place/update and
   * clears it right after.
   */
  withWriteMeta(meta: WorldObjectMapWriteMeta, run: () => void): void {
    const previous = this.writeMeta;
    this.writeMeta = meta;
    try {
      run();
    } finally {
      this.writeMeta = previous;
    }
  }

  override get size(): number {
    return this.store.size;
  }

  override get(key: string): WorldObjectState | undefined {
    return this.store.get(key);
  }

  override set(key: string, value: WorldObjectState): this {
    this.store.upsert({ ...value, id: key }, this.writeMeta);
    return this;
  }

  override has(key: string): boolean {
    return this.store.get(key) !== undefined;
  }

  override delete(key: string): boolean {
    return this.store.delete(key);
  }

  override clear(): void {
    this.store.clear();
  }

  override keys(): IterableIterator<string> {
    return this.store.keys() as unknown as IterableIterator<string>;
  }

  override values(): IterableIterator<WorldObjectState> {
    return this.store.values() as unknown as IterableIterator<WorldObjectState>;
  }

  override entries(): IterableIterator<[string, WorldObjectState]> {
    return this.store.entries() as unknown as IterableIterator<[string, WorldObjectState]>;
  }

  override forEach(
    callback: (value: WorldObjectState, key: string, map: Map<string, WorldObjectState>) => void,
    thisArg?: unknown,
  ): void {
    for (const object of this.store.values()) {
      callback.call(thisArg, object, object.id, this);
    }
  }

  override [Symbol.iterator](): IterableIterator<[string, WorldObjectState]> {
    return this.entries();
  }

  /**
   * The store's richer view, for callers that legitimately need ownership.
   *
   * The plain `get` returns a `WorldObjectState` on purpose: the legacy callers
   * were written against that shape and widening it would silently let them
   * start reading server bookkeeping they should not care about.
   */
  getManaged(id: string): ManagedWorldObject | undefined {
    return this.store.get(id);
  }
}
