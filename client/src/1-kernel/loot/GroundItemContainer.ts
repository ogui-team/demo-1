/**
 * GroundItemContainer — lifecycle management for item drops on the ground.
 *
 * Tracks dropped items with a world position, a pickup radius, and a despawn
 * timer. Callers query `itemsInRange(playerPosition, radius)` for pickup
 * candidates and `update(deltaMs)` to advance expiration timers. Expired items
 * are removed and returned so the render layer can despawn their visuals.
 *
 * Deterministic: positions are plain numbers, timers use caller-supplied
 * monotonic ms. No DOM, no rendering, no physics.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

export type GroundItemKind = 'weapon' | 'armor' | 'gem' | 'gold' | 'misc';

export interface GroundItem {
  /** Stable drop id. */
  readonly id: string;
  readonly kind: GroundItemKind;
  /** World position. */
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  /** Descriptive label (e.g. item name or "Gold: 42"). */
  readonly label: string;
  /** Monotonic ms when this item was dropped. */
  readonly droppedAt: number;
  /** Despawn TTL in ms (0 or negative = never expires). */
  readonly ttlMs: number;
  /** Opaque payload the owner interprets (weapon def id, gold amount, …). */
  readonly payload: Record<string, unknown>;
}

export interface GroundItemContainerOptions {
  /** Default pickup radius in world units. Default 1.5. */
  readonly defaultPickupRadius?: number;
  /** Default despawn TTL in ms. Default 300000 (5 minutes). */
  readonly defaultTTLMs?: number;
  /** Max items tracked before oldest expire. Default 512. */
  readonly maxItems?: number;
}

export interface PickupCandidate {
  readonly item: GroundItem;
  /** Distance from the query position to the item. */
  readonly distance: number;
}

export class GroundItemContainer {
  private readonly defaultPickupRadius: number;
  private readonly defaultTTLMs: number;
  private readonly maxItems: number;
  private readonly items = new Map<string, GroundItem>();
  private insertionOrder: string[] = [];
  private counter = 0;

  constructor(options: GroundItemContainerOptions = {}) {
    this.defaultPickupRadius = Math.max(0, options.defaultPickupRadius ?? 1.5);
    this.defaultTTLMs = Math.max(0, options.defaultTTLMs ?? 300000);
    this.maxItems = Math.max(1, options.maxItems ?? 512);
  }

  /**
   * Drop an item into the world at `position`. Returns the created GroundItem.
   * `nowMs` is the caller-supplied monotonic time (default 0). When over
   * capacity, the oldest item is expired first.
   */
  drop(
    id: string,
    kind: GroundItemKind,
    position: { x: number; y: number; z: number },
    options: {
      readonly label?: string;
      readonly ttlMs?: number;
      readonly payload?: Record<string, unknown>;
      readonly nowMs?: number;
    } = {},
  ): GroundItem {
    const now = options.nowMs ?? 0;
    if (this.items.has(id)) {
      // Re-dropping an existing id refreshes its position/ttl instead of duplicating.
      const existing = this.items.get(id)!;
      const item: GroundItem = {
        ...existing,
        position: { x: position.x, y: position.y, z: position.z },
        droppedAt: now,
        ttlMs: options.ttlMs ?? this.defaultTTLMs,
        label: options.label ?? existing.label,
        payload: options.payload ?? existing.payload,
      };
      this.items.set(id, item);
      return item;
    }

    if (this.items.size >= this.maxItems) {
      this.expireOldest();
    }

    const item: GroundItem = {
      id,
      kind,
      position: { x: position.x, y: position.y, z: position.z },
      label: options.label ?? `${kind} item`,
      droppedAt: options.nowMs ?? 0,
      ttlMs: options.ttlMs ?? this.defaultTTLMs,
      payload: options.payload ?? {},
    };
    this.items.set(id, item);
    this.insertionOrder.push(id);
    this.counter += 1;
    return item;
  }

  /** Get a ground item by id. */
  getItem(id: string): GroundItem | null {
    return this.items.get(id) ?? null;
  }

  /** All tracked ground items. */
  get allItems(): readonly GroundItem[] {
    return [...this.items.values()];
  }

  /** Number of tracked items. */
  get itemCount(): number {
    return this.items.size;
  }

  /**
   * Find items within `radius` of `position`, sorted by distance ascending.
   * Defaults to the container's default pickup radius.
   */
  itemsInRange(
    position: { x: number; y: number; z: number },
    radius?: number,
  ): PickupCandidate[] {
    const r = radius ?? this.defaultPickupRadius;
    const rSq = r * r;
    const out: PickupCandidate[] = [];
    for (const item of this.items.values()) {
      const dx = item.position.x - position.x;
      const dy = item.position.y - position.y;
      const dz = item.position.z - position.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq <= rSq) {
        out.push({ item, distance: Math.sqrt(distSq) });
      }
    }
    out.sort((a, b) => a.distance - b.distance);
    return out;
  }

  /** Pick up (remove and return) an item by id. */
  pickup(id: string): GroundItem | null {
    const item = this.items.get(id);
    if (!item) return null;
    this.items.delete(id);
    this.insertionOrder = this.insertionOrder.filter((i) => i !== id);
    return item;
  }

  /** Remove an item without returning it (e.g. despawned visually). */
  remove(id: string): boolean {
    const had = this.items.delete(id);
    if (had) {
      this.insertionOrder = this.insertionOrder.filter((i) => i !== id);
    }
    return had;
  }

  /**
   * Advance expiration timers. `nowMs` is the caller-supplied monotonic time.
   * Returns ids of items that expired and were removed this tick.
   */
  update(deltaMs: number, nowMs: number): string[] {
    if (deltaMs <= 0) return [];
    const expired: string[] = [];
    for (const [id, item] of this.items) {
      if (item.ttlMs <= 0) continue;
      if (nowMs - item.droppedAt >= item.ttlMs) {
        expired.push(id);
      }
    }
    for (const id of expired) {
      this.remove(id);
    }
    return expired;
  }

  /** Check whether any item would expire within `withinMs` at time `nowMs`. */
  itemsExpiringSoon(withinMs: number, nowMs: number): string[] {
    const out: string[] = [];
    for (const [id, item] of this.items) {
      if (item.ttlMs <= 0) continue;
      if (nowMs - item.droppedAt + withinMs >= item.ttlMs) out.push(id);
    }
    return out;
  }

  /** Clear all ground items. */
  clear(): void {
    this.items.clear();
    this.insertionOrder = [];
  }

  /** Number of drops ever created (replay/debugging). */
  get dropCount(): number {
    return this.counter;
  }

  // ─── Internal ────────────────────────────────────────────────────────────

  private expireOldest(): void {
    if (this.insertionOrder.length === 0) return;
    const oldest = this.insertionOrder.shift();
    if (oldest) this.items.delete(oldest);
  }
}
