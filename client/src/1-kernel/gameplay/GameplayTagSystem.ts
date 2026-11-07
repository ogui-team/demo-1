/**
 * GameplayTagSystem — bitmask-based gameplay tags for high-performance status
 * queries.
 *
 * Tags (e.g. 'Stunned', 'IsAttacking', 'HasBuff', 'Invulnerable') are mapped to
 * bits in an arbitrarily wide mask (backed by `bigint`), so `hasAll`/`hasAny`
 * checks reduce to a handful of bitwise operations. This is the single source
 * of truth for status queries used by abilities, AI, animation, and UI.
 *
 * Tags are registered dynamically; the first time a name is seen it is
 * assigned the next free bit. Masks are plain `bigint` values, cheap to copy,
 * store on entities, and replicate over the network.
 *
 * Deterministic: tag -> bit assignment is stable for the lifetime of the
 * system (bits are never recycled), so masks built on one client compare
 * against masks built on another identically, provided both systems registered
 * the same tag set in the same order.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

export type TagMask = bigint;

export interface GameplayTagQuery {
  /** Mask that must be fully present (all bits set). */
  readonly all: TagMask;
  /** Mask of which at least one bit must be present. */
  readonly any: TagMask;
  /** Mask that must be fully absent (none of these bits set). */
  readonly none: TagMask;
}

export interface GameplayTagSystemOptions {
  /** Pre-register these tag names at construction. */
  readonly tags?: ReadonlyArray<string>;
}

export class GameplayTagSystem {
  private readonly tagToBit = new Map<string, TagMask>();
  private readonly bitToTag = new Map<TagMask, string>();
  private nextBitIndex = 0;

  constructor(options: GameplayTagSystemOptions = {}) {
    if (options.tags) {
      for (const tag of options.tags) {
        this.registerTag(tag);
      }
    }
  }

  /**
   * Register a tag name and return its bit. Calling again with the same name
   * returns the existing bit — idempotent.
   */
  registerTag(name: string): TagMask {
    const existing = this.tagToBit.get(name);
    if (existing !== undefined) return existing;
    const bit = 1n << BigInt(this.nextBitIndex);
    this.nextBitIndex += 1;
    this.tagToBit.set(name, bit);
    this.bitToTag.set(bit, name);
    return bit;
  }

  /** Resolve a previously registered tag to its bit, or undefined. */
  resolveTag(name: string): TagMask | undefined {
    return this.tagToBit.get(name);
  }

  /** True when the tag has been registered. */
  hasTag(name: string): boolean {
    return this.tagToBit.has(name);
  }

  /** Build a mask with the given tags OR'd together. Unknown tags are registered on first use. */
  makeMask(tags: ReadonlyArray<string>): TagMask {
    let mask = 0n;
    for (const tag of tags) {
      mask |= this.registerTag(tag);
    }
    return mask;
  }

  /** Build a mask from a single tag. */
  tagToMask(tag: string): TagMask {
    return this.registerTag(tag);
  }

  /** Combine multiple masks into one (OR). */
  combine(...masks: TagMask[]): TagMask {
    let out = 0n;
    for (const m of masks) out |= m;
    return out;
  }

  /** True when every bit in `required` is set in `mask`. */
  hasAll(mask: TagMask, required: TagMask): boolean {
    return (mask & required) === required;
  }

  /** True when at least one bit in `anyOf` is set in `mask`. */
  hasAny(mask: TagMask, anyOf: TagMask): boolean {
    return (mask & anyOf) !== 0n;
  }

  /** True when none of the bits in `forbidden` are set in `mask`. */
  hasNone(mask: TagMask, forbidden: TagMask): boolean {
    return (mask & forbidden) === 0n;
  }

  /** Add tags to a mask, returning a new mask. */
  add(mask: TagMask, tags: ReadonlyArray<string>): TagMask {
    let out = mask;
    for (const tag of tags) out |= this.registerTag(tag);
    return out;
  }

  /** Remove tags from a mask, returning a new mask. */
  remove(mask: TagMask, tags: ReadonlyArray<string>): TagMask {
    let out = mask;
    for (const tag of tags) {
      const bit = this.tagToBit.get(tag);
      if (bit !== undefined) out &= ~bit;
    }
    return out;
  }

  /** Evaluate a structured query against a mask. */
  matches(mask: TagMask, query: GameplayTagQuery): boolean {
    return (
      this.hasAll(mask, query.all) &&
      (query.any === 0n || this.hasAny(mask, query.any)) &&
      this.hasNone(mask, query.none)
    );
  }

  /**
   * Mutable active-tag mask convenience: adds tags to the active mask and
   * returns the new mask. Useful when a system (e.g. StatusEffectManager)
   * tracks which tags are currently granted by active effects.
   */
  private activeMask = 0n;

  addTags(tags: ReadonlyArray<string>): TagMask {
    for (const tag of tags) this.activeMask |= this.registerTag(tag);
    return this.activeMask;
  }

  /** Remove tags from the active mask and return the new mask. */
  removeTags(tags: ReadonlyArray<string>): TagMask {
    for (const tag of tags) {
      const bit = this.tagToBit.get(tag);
      if (bit !== undefined) this.activeMask &= ~bit;
    }
    return this.activeMask;
  }

  /** Current active mask. */
  get activeTagMask(): TagMask {
    return this.activeMask;
  }

  /** The number of registered tags. */
  get tagCount(): number {
    return this.tagToBit.size;
  }

  /** Debug: list registered tag names in registration order. */
  listTags(): string[] {
    return [...this.tagToBit.keys()];
  }
}

/** Convenience: the most common combat/status tags, pre-registered. */
export const COMMON_TAGS = [
  'Stunned',
  'IsAttacking',
  'IsCasting',
  'HasBuff',
  'HasDebuff',
  'Invulnerable',
  'CastingInterrupted',
  'Moving',
  'Grounded',
  'Airborne',
  'InCombat',
  'LowHealth',
  'CritImmune',
  'Silenced',
  'Disarmed',
] as const;

/**
 * Build a GameplayTagSystem pre-loaded with the common combat/status tags.
 */
export function createCommonTagSystem(): GameplayTagSystem {
  return new GameplayTagSystem({ tags: COMMON_TAGS });
}

/** Build a structured query from tag names. All/`any`/`none` may be empty. */
export function makeTagQuery(system: GameplayTagSystem, query: {
  readonly all?: ReadonlyArray<string>;
  readonly any?: ReadonlyArray<string>;
  readonly none?: ReadonlyArray<string>;
}): GameplayTagQuery {
  return {
    all: system.makeMask(query.all ?? []),
    any: system.makeMask(query.any ?? []),
    none: system.makeMask(query.none ?? []),
  };
}
