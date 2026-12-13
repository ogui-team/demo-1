/**
 * PoiseStorage — per-entity posture, in the kernel's own SoA idiom.
 *
 * WHAT PROBLEM THIS SOLVES
 * -----------------------
 * Without it, every hit interrupts an enemy. A mob flinching on every hit is a mob
 * the player can lock in place by clicking, which removes the decision from the
 * fight entirely: the answer to any encounter becomes "hold mouse". Poise is the
 * budget that makes an enemy flinch a FEW times and then stand its ground, so
 * that interrupting it is something the player has to earn with a heavy enough hit
 * rather than something they get for free.
 *
 * THE TWO OUTCOMES ARE THE POINT
 * ------------------------------
 * A hit that the poise budget absorbs must NOT interrupt. It produces a micro
 * flinch — a geometry wobble, nothing more — and the attack animation continues.
 * Only a hit that drives poise to zero produces a real stagger. An engine that
 * has one reaction and applies it to everything has no hierarchy, and a hierarchy
 * is what makes a light hit and a charged swing feel like different events.
 *
 * WHY IT LIVES HERE AND NOT IN THE FEEL LAYER
 * -------------------------------------------
 * Exactly the reason `HitstopStorage` does: it has to be swapped during
 * `SimulationKernel.destroyEntity`, and 1-kernel cannot import from 2-systems
 * without breaking the layering `npm run validate:architecture` enforces. The
 * taxonomy — "a two-handed axe costs this much poise, a rapier costs that much" —
 * therefore lives upstream, in 2-systems. This storage takes a NUMBER and decides
 * only what happens when the budget runs out.
 *
 * MEMORY LAYOUT (one Uint32 per dense index)
 * -----------------------------------------
 *   bits [0-7]   current poise
 *   bits [8-15]  max poise
 *   bits [16-23] regen timer, in ticks, before regeneration resumes
 *   bits [24-31] flinch tier raised by the most recent hit
 *
 * ONE WORD PER ENTITY, NOT THREE
 * ------------------------------
 * The obvious layout is three typed arrays — current, max, timer — which is what
 * `HitstopStorage` does. This is packed instead, and the reason is cache: a horde
 * is walked in one pass, and three separate arrays means three cache streams and
 * three chances to miss on the same entity. One `Uint32Array` is one cache line
 * per entity and one stream. The cost is a handful of shifts in `applyDamagePoise`,
 * which runs once per landed hit — orders of magnitude less often than the walk.
 *
 * Bit 31 is deliberately the tier and not a generation counter: unlike a hitstop
 * request, a flinch is NOT merged by taking a maximum, because a hard stagger must
 * be allowed to replace a micro flinch from the same tick. Overwriting is the
 * correct behaviour, so nothing needs to remember what came before.
 */

/**
 * How visible a hit's reaction is.
 *
 * Ordered, and the ordering is the contract: a tier may only ever REPLACE a
 * reaction with an equal or stronger one. Nothing here is a state machine — an
 * entity in a hard stumble is not "in" a micro flinch — which is why the values
 * are small integers rather than flags.
 */
export const FlinchTier = {
  /** The poise budget absorbed the hit. No interruption at all. */
  None: 0,
  /** Geometry wobble only. The attack animation continues uninterrupted. */
  MicroFlinch: 1,
  /** The mob is knocked back and its action is cancelled. */
  HardStumble: 2,
  /** Fully downed. The long, obvious punish window. */
  Knockdown: 3,
} as const;
export type FlinchTier = (typeof FlinchTier)[keyof typeof FlinchTier];

/** Ceiling on max poise, from the 8-bit field. Also the default a mob spawns with. */
export const MAX_POISE = 255;

const CURRENT_MASK = 0xff;
const CURRENT_SHIFT = 0;
const MAX_SHIFT = 8;
const TIMER_MASK = 0xff;
const TIMER_SHIFT = 16;
const TIER_SHIFT = 24;

const TIER_MASK = 0xff;

/**
 * Ceiling on the regen delay, in ticks.
 *
 * 8 bits of timer against a 0-255 poise budget. A delay longer than 255 ticks
 * (4.25 s at 60 Hz) cannot be expressed, and clamping it is right anyway: poise
 * that takes longer than four seconds to start coming back is not posture, it is
 * a stun-lock.
 */
export const MAX_POISE_REGEN_DELAY_TICKS = 255;

export interface PoiseConfig {
  /** Ticks before regeneration begins after a break. */
  regenDelayTicks: number;
  /** Poise restored per tick once regeneration has started. */
  regenPerTick: number;
  /**
   * Tier a break produces.
   *
   * The reason this is configuration rather than a constant: a poot bouncing
   * should not be knocked flat by the same hit that staggers a boss. The storage
   * has no opinion about what a break MEANS; the mob's own definition does.
   */
  breakTier: FlinchTier;
}

const DEFAULT_POISE_CONFIG: PoiseConfig = {
  regenDelayTicks: 90,
  regenPerTick: 2,
  breakTier: FlinchTier.HardStumble,
};

export type PoiseOutcome = 'ignored' | 'absorbed' | 'broken';

export class PoiseStorage {
  private readonly capacity: number;
  private readonly poiseBuffer: Uint32Array;
  /** Separate array: read on every hit, written only by the AI. */
  private readonly superArmorBuffer: Uint8Array;
  /**
   * Per-entity tier a break produces.
   *
   * SEPARATE FROM THE PACKED WORD, and deliberately so: bits 24-31 of the packed
   * layout hold the tier that was RAISED, which is a piece of event data and is
   * consumed once. This holds the tier that will be raised, which is a property of
   * the mob. Two different lifetimes, so two different homes — squashing the
   * configured tier into the packed word would mean it occupied the very bits the
   * event needs, or that the two had to share a field with an encoding.
   *
   * ZERO MEANS "use the storage default". That is the reason this is a Uint8Array
   * and not a boolean-plus-value pair: an unset entry has to be distinguishable
   * from a configured `None`, and 0 is the one value that means "nothing was
   * configured" because `FlinchTier.None` is a raise-nothing tier that no mob
   * should ever be permanently stuck with.
   */
  private readonly breakTierBuffer: Uint8Array;
  private readonly config: PoiseConfig;
  private activeCount = 0;

  /** Diagnostics. */
  private breakCount = 0;
  private absorbedCount = 0;
  private armoredHitCount = 0;

  constructor(capacity: number, config?: Partial<PoiseConfig>) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error('PoiseStorage capacity must be a positive integer');
    }
    this.capacity = capacity;
    this.poiseBuffer = new Uint32Array(capacity);
    this.superArmorBuffer = new Uint8Array(capacity);
    this.breakTierBuffer = new Uint8Array(capacity);
    this.config = { ...DEFAULT_POISE_CONFIG, ...config };
  }

  get maxCapacity(): number { return this.capacity; }

  /** Exposed for the kernel's CRC32 state hash — see KernelStateHash. */
  getPoiseBuffer(): Uint32Array { return this.poiseBuffer; }
  getSuperArmorBuffer(): Uint8Array { return this.superArmorBuffer; }
  getBreakTierBuffer(): Uint8Array { return this.breakTierBuffer; }

  /**
   * Give an entity its poise budget AND the tier a break produces for it.
   *
   * The two are set together because they are the same statement: "this is what it
   * takes to interrupt this mob, and this is what interrupting it looks like". A
   * caller that set the budget and left the tier would get a brute that folds over
   * like a husk, which is a tier the animation layer has no way to honour anyway.
   *
   * A BUDGET OF ZERO IS LEGAL AND MEANS UNBREAKABLE — `applyDamagePoise` treats it
   * as an infinite budget, so such an entity shrugs off everything and cannot be
   * staggered. That is not a degenerate value, it is the one a mob with no stance
   * to break needs: something hovering in the air has nothing to stagger about.
   *
   * The guard against a misconfiguration producing an unbeatable mob therefore
   * lives one layer up, in the content: the poise taxonomy gives every recognised
   * stance a real budget and gives an UNRECOGNISED one a generous default, so the
   * only way to reach zero is to ask for it by name. Clamping here instead would
   * have meant the one caller with a legitimate reason for zero could not use it.
   *
   * `breakTier` is clamped to the legal range, and `FlinchTier.None` restores the
   * storage default rather than pinning the mob to "no reaction" — a mob that can be
   * interrupted but shows nothing when it is would be indistinguishable from one
   * that cannot be interrupted at all.
   */
  setPoise(denseIndex: number, maxPoise: number, breakTier?: FlinchTier): void {
    if (denseIndex < 0 || denseIndex >= this.capacity) return;
    const max = Math.max(0, Math.min(MAX_POISE, Math.floor(maxPoise)));
    this.poiseBuffer[denseIndex] = (max << MAX_SHIFT) | (max << CURRENT_SHIFT);
    if (breakTier !== undefined && breakTier > FlinchTier.None && breakTier <= FlinchTier.Knockdown) {
      this.breakTierBuffer[denseIndex] = breakTier;
    } else {
      this.breakTierBuffer[denseIndex] = 0;
    }
  }

  /**
   * Mark an entity as executing an uninterruptible action.
   *
   * Super armour is the boss answer to poise: the health bar says the fight is
   * long, and the swing it is winding up must not be cancelled by a jab. Implemented
   * as a flag rather than as extra poise because "this specific swing cannot be
   * interrupted" and "this mob has a large poise pool" are different statements —
   * a boss with 255 poise is still interruptible, just expensive, and conflating
   * the two makes every boss trivially cancellable with enough chip damage.
   */
  setSuperArmor(denseIndex: number, active: boolean): void {
    if (denseIndex < 0 || denseIndex >= this.capacity) return;
    this.superArmorBuffer[denseIndex] = active ? 1 : 0;
  }

  isSuperArmored(denseIndex: number): boolean {
    if (denseIndex < 0 || denseIndex >= this.capacity) return false;
    return this.superArmorBuffer[denseIndex] !== 0;
  }

  setActiveCount(count: number): void {
    const next = Math.max(0, Math.min(this.capacity, Math.floor(count)));
    // Clear the vacated tail — same reasoning as `HitstopStorage.setActiveCount`:
    // `tick()` reads every active row once per tick, long before any writer
    // touches it, so a row left dirty by a destroy would be inherited by
    // whichever entity takes that slot next. A mob would spawn at half poise, or
    // worse, already broken, with nothing having hit it.
    for (let i = next; i < this.activeCount; i++) {
      this.poiseBuffer[i] = 0;
      this.superArmorBuffer[i] = 0;
      this.breakTierBuffer[i] = 0;
    }
    this.activeCount = next;
  }

  /**
   * Spend `damagePoise` from an entity's budget.
   *
   * @returns whether the hit was absorbed, broke the entity, or was ignored
   *   entirely because the entity is in super armour. The caller needs all three:
   *   a broken entity cancels its action, an absorbed one does not, and an ignored
   *   one should not even spend a flinch animation on a blow that is defined to
   *   do nothing.
   */
  applyDamagePoise(denseIndex: number, damagePoise: number): PoiseOutcome {
    if (denseIndex < 0 || denseIndex >= this.capacity) return 'ignored';
    if (!Number.isFinite(damagePoise) || damagePoise <= 0) return 'ignored';

    if (this.superArmorBuffer[denseIndex] !== 0) {
      this.armoredHitCount += 1;
      return 'ignored';
    }

    const packed = this.poiseBuffer[denseIndex];
    const maxPoise = (packed >>> MAX_SHIFT) & CURRENT_MASK;
    const current = (packed >>> CURRENT_SHIFT) & CURRENT_MASK;
    // Zero max means the entity was never given a budget. Treating that as
    // "infinite" rather than "zero" is what keeps a mob whose `setPoise` was
    // simply never called from being permanently staggered.
    if (maxPoise === 0) return 'ignored';

    const remaining = current - Math.floor(damagePoise);

    if (remaining > 0) {
      this.poiseBuffer[denseIndex] = (packed & ~CURRENT_MASK) | remaining;
      this.absorbedCount += 1;
      return 'absorbed';
    }

    // BROKEN. The budget is refilled to full and the regen timer is armed: the
    // delay is what makes the stagger a punish window instead of a thing the
    // player can immediately stun-lock by standing next to the mob and clicking.
    //
    // The tier is written, not merged — see the layout note. A hard stagger has to
    // be able to replace a micro flinch raised earlier in the same tick.
    const tier = this.breakTierBuffer[denseIndex] || this.config.breakTier;
    this.poiseBuffer[denseIndex] =
      (maxPoise << MAX_SHIFT)
      | maxPoise
      | (Math.min(this.config.regenDelayTicks, MAX_POISE_REGEN_DELAY_TICKS) << TIMER_SHIFT)
      | (tier << TIER_SHIFT);
    this.breakCount += 1;
    return 'broken';
  }

  /**
   * The tier raised by the most recent hit, cleared as it is read.
   *
   * CONSUMED, not latched: the animation layer asks "did anything happen to me
   * this tick?" and this returns the answer exactly once. A latched tier would
   * make a mob re-play its stagger every frame for as long as the bit stayed set,
   * which is why it is cleared here rather than in the animation layer — only
   * this class knows which tick the bit was written in.
   */
  consumeFlinchTier(denseIndex: number): FlinchTier {
    if (denseIndex < 0 || denseIndex >= this.capacity) return FlinchTier.None;
    const packed = this.poiseBuffer[denseIndex];
    const tier = (packed >>> TIER_SHIFT) & TIER_MASK;
    if (tier === FlinchTier.None) return FlinchTier.None;
    this.poiseBuffer[denseIndex] = packed & ~(TIER_MASK << TIER_SHIFT);
    return tier as FlinchTier;
  }

  currentPoise(denseIndex: number): number {
    if (denseIndex < 0 || denseIndex >= this.capacity) return 0;
    return (this.poiseBuffer[denseIndex] >>> CURRENT_SHIFT) & CURRENT_MASK;
  }

  maxPoise(denseIndex: number): number {
    if (denseIndex < 0 || denseIndex >= this.capacity) return 0;
    return (this.poiseBuffer[denseIndex] >>> MAX_SHIFT) & CURRENT_MASK;
  }

  /** Fraction of the budget remaining, 0..1. For a posture bar. */
  poiseFraction(denseIndex: number): number {
    if (denseIndex < 0 || denseIndex >= this.capacity) return 1;
    const packed = this.poiseBuffer[denseIndex];
    const max = (packed >>> MAX_SHIFT) & CURRENT_MASK;
    if (max === 0) return 1;
    return ((packed >>> CURRENT_SHIFT) & CURRENT_MASK) / max;
  }

  /** Ticks of regen delay left. Zero means poise is regenerating now. */
  regenTicksRemaining(denseIndex: number): number {
    if (denseIndex < 0 || denseIndex >= this.capacity) return 0;
    return (this.poiseBuffer[denseIndex] >>> TIMER_SHIFT) & TIMER_MASK;
  }

  /**
   * Advance one tick: run the regen delay down and, once it has expired, restore
   * poise.
   *
   * Regeneration is DELAYED after a break rather than merely slow. A mob whose
   * poise trickles back the instant it is staggered can be stun-locked by anyone
   * willing to keep hitting it, and the delay is the only thing standing between
   * a poise system and that outcome.
   *
   * PRECONDITION: `setActiveCount` must have been called. The walk is bounded by
   * the live count, which is how this avoids touching a hundred-thousand-row
   * buffer to service thirty mobs — and which means a storage nobody has told how
   * many entities are alive ticks nothing at all, silently. `SimulationKernel.tickOnce`
   * calls it every tick; a test that drives `tick()` by hand has to as well.
   */
  tick(): void {
    const limit = this.activeCount;
    const regen = Math.max(0, Math.floor(this.config.regenPerTick));
    for (let i = 0; i < limit; i++) {
      const packed = this.poiseBuffer[i];
      const max = (packed >>> MAX_SHIFT) & CURRENT_MASK;
      if (max === 0) continue;

      const timer = (packed >>> TIMER_SHIFT) & TIMER_MASK;
      if (timer > 0) {
        this.poiseBuffer[i] = packed - (1 << TIMER_SHIFT);
        continue;
      }

      if (regen === 0) continue;
      const current = (packed >>> CURRENT_SHIFT) & CURRENT_MASK;
      if (current >= max) continue;
      const next = Math.min(max, current + regen);
      this.poiseBuffer[i] = (packed & ~CURRENT_MASK) | next;
    }
  }

  /**
   * Moves one dense index's data onto another, after a registry swap-remove.
   * REQUIRED: registered in `SimulationKernel.destroyEntity`, or a staggered mob
   * that dies hands its stagger to whichever entity slides into the vacated slot.
   */
  swapDense(from: number, to: number): void {
    if (from === to) return;
    if (!Number.isInteger(from) || !Number.isInteger(to)) return;
    if (from < 0 || to < 0 || from >= this.capacity || to >= this.capacity) return;

    this.poiseBuffer[to] = this.poiseBuffer[from];
    this.superArmorBuffer[to] = this.superArmorBuffer[from];
    // The configured break tier travels with the entity. Left behind, the mob that
    // slides into the vacated row would inherit a brute's knockdown — or, worse, a
    // husk would inherit nothing and fall back to the storage default, which is not
    // the same mob any more.
    this.breakTierBuffer[to] = this.breakTierBuffer[from];
    this.poiseBuffer[from] = 0;
    this.superArmorBuffer[from] = 0;
    this.breakTierBuffer[from] = 0;
  }

  clear(): void {
    this.poiseBuffer.fill(0);
    this.superArmorBuffer.fill(0);
    this.breakTierBuffer.fill(0);
    this.breakCount = 0;
    this.absorbedCount = 0;
    this.armoredHitCount = 0;
  }

  get brokenEntityCount(): number {
    let n = 0;
    for (let i = 0; i < this.activeCount; i++) {
      const packed = this.poiseBuffer[i];
      const max = (packed >>> MAX_SHIFT) & CURRENT_MASK;
      if (max === 0) continue;
      if (((packed >>> CURRENT_SHIFT) & CURRENT_MASK) < max) n++;
    }
    return n;
  }

  getBreakTier(denseIndex: number): FlinchTier {
    if (denseIndex < 0 || denseIndex >= this.capacity) return this.config.breakTier;
    const configured = this.breakTierBuffer[denseIndex];
    return configured > FlinchTier.None ? configured as FlinchTier : this.config.breakTier;
  }

  get breakTotal(): number { return this.breakCount; }
  get absorbedTotal(): number { return this.absorbedCount; }
  get armoredHitTotal(): number { return this.armoredHitCount; }
}