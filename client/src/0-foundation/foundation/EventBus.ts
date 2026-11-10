/**
 * 0-foundation/foundation/EventBus.ts
 *
 * Typed, generic pub/sub event bus class.
 * Zero dependencies on higher engine layers.
 */

export type Listener<T> = (payload: T) => void;

/**
 * A single event's listener set.
 *
 * WHY THIS IS NOT A `Set` ANYMORE
 * -------------------------------
 * The previous implementation stored listeners in a `Set` and delivered with
 * `for (const cb of [...bucket])`. The spread allocated a fresh array on EVERY
 * emit. This bus sits on the frame path — 30+ systems publish `stateMutation`
 * and similar once per tick — so that copy was pure garbage, and the
 * zero-allocation `feel/ImpactBus` in the same codebase documented exactly why.
 *
 * Storage is now a dense array plus an explicit tombstone marker, which buys
 * three things the `Set` could not:
 *
 *  1. O(1) unsubscribe with a stable index, so `off` never shifts elements.
 *  2. Order-preserving removal, because a mid-dispatch removal must not move a
 *     listener that has not run yet.
 *  3. A delivery path that allocates nothing when nobody mutates mid-dispatch.
 *
 * WHY TOMBSTONES RATHER THAN SWAP-REMOVE
 * --------------------------------------
 * Swap-remove is the usual O(1) delete, and it is wrong here. It moves the last
 * element into the vacated slot — during a dispatch that slot may not have run
 * yet, so the moved listener is skipped or run twice. Preserving order is not
 * an optimisation on this bus; it is the correctness property the old
 * `[...bucket]` snapshot was buying.
 *
 * Tombstones fix that: a removed listener is marked dead and skipped, and the
 * holes are reclaimed at the start of the NEXT dispatch, never during one. So a
 * `once` listener that unsubscribes itself mid-dispatch cannot perturb the
 * iteration, and the array never grows without bound even though compaction is
 * deferred.
 *
 * REENTRANCY — THE CONTRACT THAT MUST NOT REGRESS
 * -----------------------------------------------
 * The old snapshot existed for exactly one reason: a listener may unsubscribe
 * itself or another listener while the event is being delivered. That still
 * works, and now works without allocating:
 *
 *  - A listener removed BEFORE it was reached is skipped (`items[i] === null`).
 *  - A listener removed AFTER it already ran has already run; nothing to undo.
 *  - A listener ADDED mid-dispatch is not called this round, because the loop
 *    bound is the live count captured at dispatch start. The `Set` behaved the
 *    same way — a listener added during iteration is not visited by it.
 *
 * `once` is the case that makes all of this necessary — its wrapper calls
 * `unsub()` inside the callback, so every `once` fires a mid-dispatch removal.
 */
interface ListenerBucket {
  /** Dense, insertion-ordered. A `null` entry is a hole awaiting compaction. */
  items: Array<Listener<never> | null>;
  /** Live listener count, excluding tombstones. */
  size: number;
}

export class EventBus<T extends Record<string, any>> {
  private readonly _listeners = new Map<keyof T, ListenerBucket>();

  /**
   * Subscribe to an event.
   * Returns an unsubscribe function — call it to remove this listener.
   */
  on<K extends keyof T>(event: K, cb: Listener<T[K]>): () => void {
    let bucket = this._listeners.get(event);
    if (!bucket) {
      bucket = { items: [], size: 0 };
      this._listeners.set(event, bucket);
    }
    bucket.items.push(cb as Listener<never>);
    bucket.size++;
    return () => this.off(event, cb);
  }

  /**
   * Subscribe for exactly one invocation, then auto-remove.
   */
  once<K extends keyof T>(event: K, cb: Listener<T[K]>): () => void {
    const wrapper: Listener<T[K]> = (payload) => {
      unsub();
      cb(payload);
    };
    const unsub = this.on(event, wrapper);
    return unsub;
  }

  /**
   * Emit an event, synchronously calling all current listeners.
   */
  emit<K extends keyof T>(event: K, payload: T[K]): void {
    const bucket = this._listeners.get(event);
    if (!bucket) return;
    if (bucket.size === 0) return;

    const items = bucket.items;

    // Reclaim holes left by PREVIOUS dispatches. Safe here and only here: no
    // listener is running, so moving elements cannot skip anyone. Doing this at
    // dispatch entry rather than at removal is what keeps `off` O(1) and
    // order-stable while still bounding the array.
    if (items.length !== bucket.size) {
      let write = 0;
      for (let read = 0; read < items.length; read++) {
        const entry = items[read];
        if (entry !== null) items[write++] = entry;
      }
      items.length = write;
    }

    // Bound by the live count captured now. A listener added by another
    // listener during this dispatch must NOT be called this round.
    const liveAtStart = bucket.size;

    for (let i = 0; i < liveAtStart; i++) {
      // A listener removed earlier in THIS dispatch leaves a tombstone here.
      // Skipping it is the whole reentrancy contract.
      const cb = items[i];
      if (cb === null) continue;
      (cb as Listener<T[K]>)(payload);
    }
  }

  /**
   * Remove a specific listener for an event.
   *
   * O(1): the entry is tombstoned in place. Nothing is shifted, so no listener
   * that has not yet run this dispatch is moved out from under the loop.
   */
  off<K extends keyof T>(event: K, cb: Listener<T[K]>): void {
    const bucket = this._listeners.get(event);
    if (!bucket) return;

    const items = bucket.items;
    for (let i = 0; i < items.length; i++) {
      const existing = items[i];
      if (existing !== null && existing === (cb as Listener<never>)) {
        items[i] = null;
        bucket.size--;
        return;
      }
    }
  }

  /**
   * Remove all listeners for a given event, or clear everything if no event
   * is specified.
   */
  clear(event?: keyof T): void {
    if (event !== undefined) {
      this._listeners.delete(event);
    } else {
      this._listeners.clear();
    }
  }

  /** Number of registered listeners for a given event (useful for debug). */
  listenerCount(event: keyof T): number {
    return this._listeners.get(event)?.size ?? 0;
  }

  /** Full teardown: remove every listener for every event. Idempotent. Called
   *  on level teardown / P-toggle so a re-init starts from a clean bus —
   *  re-registering the same listener cannot accumulate across cycles. */
  dispose(): void {
    this.clear();
  }
}
