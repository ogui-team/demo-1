/**
 * ItemSocketGemSystem — socketing logic for procedural weapons and armor.
 *
 * Items have a socket count determined by tier:
 *   Rusty     → 0..1 sockets
 *   Iron      → 1 socket
 *   Steel     → 1..2 sockets
 *   Obsidian  → 1..3 sockets
 *   Bloodglass→ 2..4 sockets
 *
 * Gems/runes add flat elemental damage (Fire, Cold, Lightning, Poison) or
 * resistance bonuses. Insertion validates socket availability and tier limits.
 * Each gem occupies one socket permanently until removed.
 *
 * Deterministic: socket counts and gem stats are plain numbers derived from
 * the item's tier; no Math.random, no DOM.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

export type GemElement = 'fire' | 'cold' | 'lightning' | 'poison' | 'none';

export interface GemDef {
  /** Stable gem id. */
  readonly id: string;
  readonly name: string;
  /** Flat elemental damage added per hit. */
  readonly elementalDamage: number;
  /** Elemental resistance 0..1 added. */
  readonly resistance: number;
  /** Element this gem imparts ('none' = generic stat gem). */
  readonly element: GemElement;
}

export interface SocketEntry {
  readonly socketIndex: number;
  gem: GemDef | null;
}

export interface SocketedItem {
  readonly itemId: string;
  readonly tier: 'Rusty' | 'Iron' | 'Steel' | 'Obsidian' | 'Bloodglass';
  readonly socketCount: number;
  readonly sockets: readonly SocketEntry[];
  /** Aggregated flat elemental damage from all socketed gems. */
  elementalDamage: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  /** Aggregated resistance from all socketed gems. */
  resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
}

export interface ItemSocketGemSystemOptions {
  /** Default max sockets per tier (overrides the built-in table). */
  readonly tierSocketLimits?: Partial<
    Record<'Rusty' | 'Iron' | 'Steel' | 'Obsidian' | 'Bloodglass', { min: number; max: number }>
  >;
}

export const DEFAULT_TIER_LIMITS: Record<
  'Rusty' | 'Iron' | 'Steel' | 'Obsidian' | 'Bloodglass',
  { min: number; max: number }
> = {
  Rusty:     { min: 0, max: 1 },
  Iron:      { min: 1, max: 1 },
  Steel:     { min: 1, max: 2 },
  Obsidian:  { min: 1, max: 3 },
  Bloodglass:{ min: 2, max: 4 },
};

function emptyElemMap(): Record<'fire' | 'cold' | 'lightning' | 'poison', number> {
  return { fire: 0, cold: 0, lightning: 0, poison: 0 };
}

export class ItemSocketGemSystem {
  private readonly tierLimits: Record<
    'Rusty' | 'Iron' | 'Steel' | 'Obsidian' | 'Bloodglass',
    { min: number; max: number }
  >;
  /** item id → socketed item state. */
  private readonly items = new Map<string, SocketedItem>();
  /** gem id → GemDef registry. */
  private readonly gems = new Map<string, GemDef>();

  constructor(options: ItemSocketGemSystemOptions = {}) {
    this.tierLimits = { ...DEFAULT_TIER_LIMITS, ...options.tierSocketLimits };
  }

  /** Register a gem definition. Re-registering overwrites. */
  registerGem(gem: GemDef): void {
    this.gems.set(gem.id, gem);
  }

  /** Get a registered gem by id. */
  getGem(gemId: string): GemDef | null {
    return this.gems.get(gemId) ?? null;
  }

  /** All registered gems. */
  get registeredGems(): readonly GemDef[] {
    return [...this.gems.values()];
  }

  /**
   * Create a socketed item for `itemId` of `tier`. Socket count is deterministic
   * within the tier's [min, max] range, derived from `seed`.
   */
  createSocketedItem(
    itemId: string,
    tier: 'Rusty' | 'Iron' | 'Steel' | 'Obsidian' | 'Bloodglass',
    seed: number,
  ): SocketedItem {
    const limit = this.tierLimits[tier];
    const range = limit.max - limit.min + 1;
    const socketCount = limit.min + (seed % range);
    const sockets: SocketEntry[] = [];
    for (let i = 0; i < socketCount; i += 1) {
      sockets.push({ socketIndex: i, gem: null });
    }
    const entry: SocketedItem = {
      itemId,
      tier,
      socketCount,
      sockets,
      elementalDamage: emptyElemMap(),
      resistance: emptyElemMap(),
    };
    this.items.set(itemId, entry);
    return entry;
  }

  /** Get the socketed state of an item. */
  getSocketedItem(itemId: string): SocketedItem | null {
    return this.items.get(itemId) ?? null;
  }

  /** Number of free sockets on an item (0 when not socketed). */
  freeSockets(itemId: string): number {
    const entry = this.items.get(itemId);
    if (!entry) return 0;
    let used = 0;
    for (const s of entry.sockets) if (s.gem) used += 1;
    return entry.socketCount - used;
  }

  /**
   * Insert `gemId` into the first free socket of `itemId`. Returns the socket
   * index used, or null when no free socket or the gem is unknown.
   */
  insertGem(itemId: string, gemId: string): { ok: boolean; socketIndex?: number; reason?: string } {
    const entry = this.items.get(itemId);
    if (!entry) return { ok: false, reason: 'itemNotFound' };
    const gem = this.gems.get(gemId);
    if (!gem) return { ok: false, reason: 'unknownGem' };

    for (const s of entry.sockets) {
      if (!s.gem) {
        s.gem = gem;
        this.recompute(entry);
        return { ok: true, socketIndex: s.socketIndex };
      }
    }
    return { ok: false, reason: 'noFreeSocket' };
  }

  /**
   * Insert `gemId` into a specific socket index. Fails when occupied or out of
   * range.
   */
  insertGemAt(
    itemId: string,
    socketIndex: number,
    gemId: string,
  ): { ok: boolean; reason?: string } {
    const entry = this.items.get(itemId);
    if (!entry) return { ok: false, reason: 'itemNotFound' };
    const gem = this.gems.get(gemId);
    if (!gem) return { ok: false, reason: 'unknownGem' };
    if (socketIndex < 0 || socketIndex >= entry.sockets.length) {
      return { ok: false, reason: 'socketOutOfRange' };
    }
    if (entry.sockets[socketIndex].gem) {
      return { ok: false, reason: 'socketOccupied' };
    }
    entry.sockets[socketIndex].gem = gem;
    this.recompute(entry);
    return { ok: true };
  }

  /** Remove the gem from a socket index, returning it (or null). */
  removeGem(itemId: string, socketIndex: number): GemDef | null {
    const entry = this.items.get(itemId);
    if (!entry) return null;
    if (socketIndex < 0 || socketIndex >= entry.sockets.length) return null;
    const gem = entry.sockets[socketIndex].gem;
    if (!gem) return null;
    entry.sockets[socketIndex].gem = null;
    this.recompute(entry);
    return gem;
  }

  /** Remove all gems from an item, returning them. */
  removeAllGems(itemId: string): GemDef[] {
    const entry = this.items.get(itemId);
    if (!entry) return [];
    const removed: GemDef[] = [];
    for (const s of entry.sockets) {
      if (s.gem) {
        removed.push(s.gem);
        s.gem = null;
      }
    }
    if (removed.length > 0) this.recompute(entry);
    return removed;
  }

  /** Aggregate elemental damage + resistance from all socketed items. */
  getAggregate(): {
    readonly elementalDamage: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
    readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  } {
    const ed = emptyElemMap();
    const res = emptyElemMap();
    for (const entry of this.items.values()) {
      for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
        ed[el] += entry.elementalDamage[el];
        res[el] += entry.resistance[el];
      }
    }
    for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
      res[el] = Math.max(0, Math.min(1, res[el]));
    }
    return { elementalDamage: ed, resistance: res };
  }

  /** Number of socketed items tracked. */
  get socketedItemCount(): number {
    return this.items.size;
  }

  /** Clear all socketed items. */
  clear(): void {
    this.items.clear();
  }

  // ─── Internal ────────────────────────────────────────────────────────────

  private recompute(entry: SocketedItem): void {
    const ed = emptyElemMap();
    const res = emptyElemMap();
    for (const s of entry.sockets) {
      if (!s.gem) continue;
      if (s.gem.element !== 'none') {
        ed[s.gem.element] += s.gem.elementalDamage;
      }
      for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
        res[el] += s.gem.resistance;
      }
    }
    entry.elementalDamage = ed;
    entry.resistance = res;
  }
}

/** Pre-defined gem definitions. */
export const GEMS: Record<string, GemDef> = {
  ruby: {
    id: 'gem_ruby',
    name: 'Ruby',
    elementalDamage: 3,
    resistance: 0.05,
    element: 'fire',
  },
  sapphire: {
    id: 'gem_sapphire',
    name: 'Sapphire',
    elementalDamage: 3,
    resistance: 0.05,
    element: 'cold',
  },
  topaz: {
    id: 'gem_topaz',
    name: 'Topaz',
    elementalDamage: 3,
    resistance: 0.05,
    element: 'lightning',
  },
  emerald: {
    id: 'gem_emerald',
    name: 'Emerald',
    elementalDamage: 3,
    resistance: 0.05,
    element: 'poison',
  },
  diamond: {
    id: 'gem_diamond',
    name: 'Diamond',
    elementalDamage: 0,
    resistance: 0.1,
    element: 'none',
  },
};
