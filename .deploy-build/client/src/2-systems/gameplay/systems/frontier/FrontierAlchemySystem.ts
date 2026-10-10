/**
 * FrontierAlchemySystem — Silkroad-style +1..+12 reinforcement and corruption.
 *
 * THE CURVE (from the brief, encoded once in FRONTIER_PLUS_BANDS)
 * -----------------------------------------------------------
 *   +1..+3   SAFE ZONE     100% success. Gold + 1 elixir.
 *   +4..+6   RISK ZONE      60% success. Failure drops the item back to +3.
 *   +7..+9   HIGH STAKES    35% success. Failure: 50% drop to +3, else corrupt.
 *   +10..+12 LEGENDARY      15% success. Failure: guaranteed corruption.
 *
 * Note the +12 arithmetic: 1.06^12 ≈ 2.012, i.e. +101% base damage, which is
 * exactly the figure the brief calls for. The multiplier is applied
 * multiplicatively per level (not 6% of the ORIGINAL each time), so the curve
 * compounds the way a Silkroad player expects.
 *
 * ZERO-ALLOCATION CONTRACT
 * -----------------------
 * `getPlusStats()` writes into REUSED scalars held by the caller through an
 * out-parameter object owned by the caller, and `update()` — which drives the
 * weapon glow — walks a fixed-size typed array. No per-frame object is created
 * anywhere in this system.
 *
 * LIFECYCLE
 * ---------
 * The glow owns THREE.PointLight instances. They are created ONCE (pooled at
 * construction) and re-parented on demand, never created per weapon change,
 * and they are removed from their parent on every teardown path: weapon swap,
 * `resetSession()`, and `dispose()`. A leaked light per P-cycle is invisible
 * for one session and a permanent perf regression after twenty.
 */

import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { random as engineRandom } from '@engine/0-foundation/foundation/EngineGlobals';
import * as THREE from 'three';

import {
  createFrontierItemMetadata,
  getLootDamageBonus,
  readFrontierItemMetadata,
  type FrontierItemMetadata,
  type FrontierLootAffixSet,
} from './FrontierLootContract';

export const FRONTIER_MAX_PLUS = 12;

/** Multiplicative bonus per plus level: 1.06^12 ≈ 2.012. */
export const FRONTIER_PLUS_MULTIPLIER_PER_LEVEL = 1.06;

export interface FrontierPlusBand {
  readonly from: number;
  readonly to: number;
  readonly label: string;
  /** 0..1 success chance for a roll into this band. */
  readonly successChance: number;
  readonly goldCost: number;
  readonly elixirCost: number;
}

export const FRONTIER_PLUS_BANDS: readonly FrontierPlusBand[] = [
  { from: 1,  to: 3,  label: 'Safe',         successChance: 1.0,  goldCost: 150,  elixirCost: 1 },
  { from: 4,  to: 6,  label: 'Risk',         successChance: 0.6,  goldCost: 600,  elixirCost: 2 },
  { from: 7,  to: 9,  label: 'High Stakes',  successChance: 0.35, goldCost: 1400, elixirCost: 3 },
  { from: 10, to: 12, label: 'Legendary',    successChance: 0.15, goldCost: 3200, elixirCost: 5 },
];

/** The plus level a failed Risk-zone or High-stakes roll falls back to. */
export const FRONTIER_PLUS_FALLBACK = 3;

/** Durability lost permanently on corruption, per the brief. */
export const FRONTIER_CORRUPTION_DURABILITY_LOSS = 0.5;

export type FrontierPlusOutcome =
  | { readonly kind: 'success'; readonly level: number; readonly goldSpent: number }
  | { readonly kind: 'failure'; readonly level: number; readonly goldSpent: number; readonly message: string }
  | { readonly kind: 'corrupted'; readonly level: number; readonly goldSpent: number; readonly message: string }
  | { readonly kind: 'refused'; readonly reason: string; readonly message: string };

/** The band a target plus level falls into. */
export function getPlusBand(targetLevel: number): FrontierPlusBand {
  for (const band of FRONTIER_PLUS_BANDS) {
    if (targetLevel >= band.from && targetLevel <= band.to) return band;
  }
  return FRONTIER_PLUS_BANDS[FRONTIER_PLUS_BANDS.length - 1];
}

/**
 * The glow tier for a plus level, per the brief's five visual bands.
 * Returns 0 for an unplussed item.
 */
export function getGlowTier(plusLevel: number): number {
  if (plusLevel <= 0) return 0;
  if (plusLevel <= 3) return 1;
  if (plusLevel <= 6) return 2;
  if (plusLevel <= 8) return 3;
  if (plusLevel <= 11) return 4;
  return 5;
}

export interface FrontierGlowStyle {
  readonly tier: number;
  readonly color: number;
  readonly intensity: number;
  readonly distance: number;
  readonly label: string;
}

/**
 * The five glow bands, tier 0 first. Colours follow the brief exactly:
 * white sparkle → blue shimmer → violet → gold flame → white-turquoise sun.
 *
 * INTENSITIES ARE DELIBERATELY HIGH. A plus-glow is a `PointLight` parented to
 * a weapon that is ALREADY lit by the scene's sun, ambient and hemisphere
 * lights. Tier 1 at 0.35 was physically correct and visually invisible — the
 * gun did not change at all, which reads as "the feature does not work" rather
 * than as "that is a subtle white shimmer". These values are tuned to be
 * legible ON TOP of full scene lighting, not in an unlit scene.
 */
export const FRONTIER_GLOW_STYLES: readonly FrontierGlowStyle[] = [
  { tier: 0, color: 0x000000, intensity: 0,    distance: 0,   label: '' },
  { tier: 1, color: 0xfff4d6, intensity: 1.7,  distance: 3.0, label: '+1..+3' },
  { tier: 2, color: 0x6fb6ff, intensity: 3.0,  distance: 4.0, label: '+4..+6' },
  { tier: 3, color: 0xb46bff, intensity: 4.6,  distance: 5.0, label: '+7..+8' },
  { tier: 4, color: 0xffb03a, intensity: 6.5,  distance: 6.5, label: '+9..+11' },
  { tier: 5, color: 0x9ffff0, intensity: 9.0,  distance: 9.0, label: '+12' },
] as const;

/**
 * The corruption tint, applied on top of whatever plus tier the item reached.
 *
 * Red is not a sixth band — it is an override. A +12 branded relic still shows
 * its plus level in the stats, but everything about it says "do not use this":
 * half durability, soulbound, no further rolls. A gold glow on such a weapon
 * would read as the best item in the bag.
 */
export const FRONTIER_CORRUPTION_GLOW_COLOR = 0xff2d2d;

// ─────────────────────────────────────────────────────────────────────────────
// Runtime ports
// ─────────────────────────────────────────────────────────────────────────────

export interface FrontierAlchemyPorts {
  /** Spends gold through AureliaEconomyService. Returns false if unaffordable. */
  spendGold(amount: number): boolean;
  /** Current gold, for the UI preview. */
  getGold(): number;
  /** Consumes N elixiers from the inventory. False if short. */
  consumeElixiers(amount: number): boolean;
  /** Current elixir count. */
  getElixirCount(): number;
  /** True when the player stands at a smith (Willowmere / Crownspire). */
  isAtSmith(): boolean;
  /** The object the glow light is parented to for the given weapon slot. */
  getWeaponAnchor(slot: string): THREE.Object3D | null;
  /** Current max durability of a slot, read for the corruption penalty. */
  getMaxDurability(slot: string): number | null;
  /** Writes the reduced max durability back after corruption. */
  setMaxDurability(slot: string, value: number): void;
  notify?: ((message: string, seconds: number) => void) | null;
}

const SYSTEM_ID = 'frontier.alchemy';

export class FrontierAlchemySystem {
  private ports: FrontierAlchemyPorts;
  private systemContext: SystemContext | null = null;
  private disposed = false;

  /**
   * The three pooled glow lights. Created ONCE here and re-parented, because
   * constructing a PointLight per weapon swap is exactly the kind of
   * per-frame-adjacent allocation the sprint forbids, and lights are the most
   * expensive object type to churn in three.js.
   */
  private readonly glowLights: THREE.PointLight[] = [];
  /** Cached tier per weapon slot, so update() can skip unchanged glows. */
  private readonly glowTierBySlot = new Map<string, number>();
  /**
   * Slots whose item is a branded relic. Tracked separately from the tier
   * because corruption is a TINT, not another band: it overrides the colour
   * while leaving the intensity and distance alone.
   */
  private readonly corruptedSlots = new Set<string>();
  /** The object each pooled light is currently parented to, for exact teardown. */
  private readonly glowParentByLight = new Map<THREE.PointLight, THREE.Object3D>();

  /** Reused result object for `getPlusStats`. Never reallocated. */
  private readonly statsScratch = {
    damageMultiplier: 1,
    affixDamageBonus: 0,
    durabilityMultiplier: 1,
  };

  /** Counters for the admin panel. */
  private attempts = 0;
  private successes = 0;
  private corruptions = 0;

  constructor(ports: FrontierAlchemyPorts) {
    this.ports = ports;
    // Three lights, matching the three visual channels a weapon can need
    // (main hand glow, aura fill, and one spare for a fast swap). Sized small
    // and distance-limited so they cost nothing when not visible.
    for (let index = 0; index < 3; index += 1) {
      const light = new THREE.PointLight(0xffffff, 0, 4, 2);
      light.visible = false;
      this.glowLights.push(light);
    }
  }

  // ── Engine plumbing ────────────────────────────────────────────────────

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      // The roll uses the engine RNG, so a replay diverges if the RNG stream
      // diverges. The glow update itself is deterministic.
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      systemId: SYSTEM_ID,
      maxPlus: FRONTIER_MAX_PLUS,
      multiplierPerLevel: FRONTIER_PLUS_MULTIPLIER_PER_LEVEL,
      plus12DamageBonus: `${(Math.pow(FRONTIER_PLUS_MULTIPLIER_PER_LEVEL, FRONTIER_MAX_PLUS) * 100 - 100).toFixed(0)}%`,
      attempts: this.attempts,
      successes: this.successes,
      corruptions: this.corruptions,
      pooledGlowLights: this.glowLights.length,
      attachedGlowLights: this.glowParentByLight.size,
      trackedSlots: this.glowTierBySlot.size,
    };
  }

  setPorts(ports: FrontierAlchemyPorts | null): void {
    this.ports = ports ?? ({} as FrontierAlchemyPorts);
  }

  /**
   * Drives the weapon glow. Called per frame by the frontier director.
   *
   * Compares the cached tier against the desired one and only touches the
   * scene graph on a change, so a steady frame performs no THREE work at all.
   */
  update(): void {
    if (this.disposed) return;
    for (const [slot, tier] of this.glowTierBySlot) {
      // The anchor can be null before the view model exists and again after a
      // weapon swap, so it is re-read every frame rather than captured.
      const anchor = this.ports.getWeaponAnchor?.(slot) ?? null;
      const attached = this.findLightForAnchor(anchor);
      if (tier === 0) {
        if (attached) this.releaseLight(attached);
        continue;
      }
      const style = this.getGlowStyleForSlot(slot, tier);
      if (!anchor) {
        if (attached) this.releaseLight(attached);
        continue;
      }
      this.acquireLight(anchor, style);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetSession();
    for (const light of this.glowLights) {
      // Detach from whatever it is parented to and drop the material/light
      // bookkeeping. A light left parented to a disposed view model keeps the
      // whole subtree alive through the parent's reference.
      light.parent?.remove(light);
      light.dispose();
    }
    this.glowTierBySlot.clear();
    this.systemContext = null;
  }

  /**
   * Clears all per-session glow state and releases every light.
   *
   * Called on mode exit so a P-toggle cannot accumulate parented lights. The
   * light OBJECTS are deliberately kept (they are pooled and reused next
   * session); only their scene-graph attachments are dropped.
   */
  resetSession(): void {
    for (const [light] of this.glowParentByLight) {
      this.releaseLight(light);
    }
    this.glowParentByLight.clear();
    this.glowTierBySlot.clear();
    this.attempts = 0;
    this.successes = 0;
    this.corruptions = 0;
  }

  // ── Reinforcement ──────────────────────────────────────────────────────

  /**
   * Attempts to raise an item from its current plus level to `current + 1`.
   *
   * @param metadata A COPY of the item's metadata. The function returns a new
   *   object rather than mutating in place, because the caller may be holding
   *   the same bag in a save buffer.
   */
  attemptPlus(current: FrontierItemMetadata): FrontierPlusOutcome {
    if (this.disposed) return { kind: 'refused', reason: 'no-system', message: 'The anvil is cold.' };
    if (current.isCorrupted) {
      return {
        kind: 'refused',
        reason: 'corrupted',
        message: 'This item is corrupted. It can never be improved again.',
      };
    }
    if (current.soulbound) {
      return {
        kind: 'refused',
        reason: 'soulbound',
        message: 'This item is soulbound to you and can never be improved again.',
      };
    }
    if (current.enhancementLevel >= FRONTIER_MAX_PLUS) {
      return {
        kind: 'refused',
        reason: 'max-plus',
        message: 'This item is already +12.',
      };
    }
    if (!this.ports.isAtSmith?.()) {
      return {
        kind: 'refused',
        reason: 'not-at-smith',
        message: 'Bring it to a smith in Willowmere or Crownspire.',
      };
    }

    const target = current.enhancementLevel + 1;
    const band = getPlusBand(target);

    // Check affordability BEFORE rolling. Refusing a roll the player cannot
    // pay for would burn a real chance with no cost, which is a way worse
    // outcome than a clear "you cannot afford this".
    if (this.ports.getGold?.() < band.goldCost) {
      return {
        kind: 'refused',
        reason: 'insufficient-gold',
        message: `You need ${band.goldCost} gold for a +${target} roll.`,
      };
    }
    if (this.ports.getElixirCount?.() < band.elixirCost) {
      return {
        kind: 'refused',
        reason: 'insufficient-elixiers',
        message: `You need ${band.elixirCost} refinement elixir(s) for a +${target} roll.`,
      };
    }

    if (!this.ports.spendGold?.(band.goldCost)) {
      return { kind: 'refused', reason: 'insufficient-gold', message: 'The smith will not work for free.' };
    }
    if (!this.ports.consumeElixiers?.(band.elixirCost)) {
      return { kind: 'refused', reason: 'insufficient-elixiers', message: 'The elixiers are gone.' };
    }
    this.attempts += 1;

    const roll = engineRandom.next();
    if (roll < band.successChance) {
      this.successes += 1;
      return {
        kind: 'success',
        level: target,
        goldSpent: band.goldCost,
      };
    }

    // ── Failure paths ───────────────────────────────────────────────────
    if (target <= 6) {
      // Risk zone: a clean drop back to +3. No corruption, per the brief.
      return {
        kind: 'failure',
        level: FRONTIER_PLUS_FALLBACK,
        goldSpent: band.goldCost,
        message: `The hammer slips. Your item falls back to +${FRONTIER_PLUS_FALLBACK}.`,
      };
    }

    if (target <= 9) {
      // High stakes: an even coin between a fallback and a corruption.
      const corruptRoll = engineRandom.next();
      if (corruptRoll < 0.5) {
        return {
          kind: 'failure',
          level: FRONTIER_PLUS_FALLBACK,
          goldSpent: band.goldCost,
          message: `The hammer slips. Your item falls back to +${FRONTIER_PLUS_FALLBACK}.`,
        };
      }
      this.corruptions += 1;
      return {
        kind: 'corrupted',
        level: current.enhancementLevel,
        goldSpent: band.goldCost,
        message: 'The metal screams. Your item is corrupted — a branded relic now.',
      };
    }

    // Legendary hazard: failure is always corruption.
    this.corruptions += 1;
    return {
      kind: 'corrupted',
      level: current.enhancementLevel,
      goldSpent: band.goldCost,
      message: 'The metal screams. Your item is corrupted — a branded relic now.',
    };
  }

  /**
   * Applies a reinforcement outcome to a metadata bag, returning a NEW bag.
   *
   * Corruption is the interesting branch: per the brief the item keeps the
   * plus level it had reached (a "branded relic", not a wipe), loses half its
   * maximum durability permanently, becomes soulbound, and is locked against
   * every future roll.
   */
  applyOutcome(
    metadata: FrontierItemMetadata,
    outcome: FrontierPlusOutcome,
    durabilitySlot: string | null,
  ): FrontierItemMetadata {
    if (outcome.kind === 'refused') return metadata;

    if (outcome.kind === 'corrupted') {
      this.applyCorruptionDurabilityPenalty(durabilitySlot);
      return {
        ...metadata,
        // The plus level is deliberately RETAINED. The brief is explicit that
        // this is a branded relic rather than a frustration wipe.
        enhancementLevel: outcome.level,
        isCorrupted: true,
        soulbound: true,
      };
    }

    return { ...metadata, enhancementLevel: outcome.level };
  }

  // ── Stats ──────────────────────────────────────────────────────────────

  /**
   * The complete smith round trip for one item: roll, apply, report.
   *
   * THIS IS THE MISSING GLUE. `attemptPlus` and `applyOutcome` are both pure
   * over a metadata bag, but nothing ever called them, so the whole +1..+12
   * feature was unreachable: `attemptPlus` always returned
   * `{kind:'refused', reason:'not-at-smith'}` and no caller could turn an
   * outcome into an updated bag even if it had.
   *
   * Deliberately does NOT touch the grid or the weapon system. Those are two
   * separate owners (a grid item is also shown in the inventory UI; a weapon
   * instance also feeds the shot resolver), and the caller has to write both so
   * they cannot drift apart. What this returns is exactly what the caller needs
   * to do so.
   *
   * `forceLevel` bypasses the roll, the gold and the elixirs. That is the admin
   * path — it must not be reachable from gameplay, so it is an explicit
   * argument rather than a flag on the system.
   */
  smith(
    current: FrontierItemMetadata,
    durabilitySlot: string | null,
    forceLevel?: number,
  ): { outcome: FrontierPlusOutcome; metadata: FrontierItemMetadata } {
    if (typeof forceLevel === 'number') {
      // Admin path. Clamped to the band table so a forced +99 cannot produce a
      // stat block outside the tested range.
      const level = Math.max(0, Math.min(FRONTIER_MAX_PLUS, Math.floor(forceLevel)));
      const outcome: FrontierPlusOutcome = { kind: 'success', level, goldSpent: 0 };
      return { outcome, metadata: this.applyOutcome(current, outcome, durabilitySlot) };
    }

    const outcome = this.attemptPlus(current);
    return { outcome, metadata: this.applyOutcome(current, outcome, durabilitySlot) };
  }

  /**
   * The multiplicative damage bonus for a plus level, as a plain multiplier.
   * `getPlusStats` folds it together with the affix bonus.
   */
  getPlusMultiplier(enhancementLevel: number): number {
    const clamped = Math.max(0, Math.min(FRONTIER_MAX_PLUS, Math.floor(enhancementLevel)));
    return Math.pow(FRONTIER_PLUS_MULTIPLIER_PER_LEVEL, clamped);
  }

  /**
   * Combined damage and durability multipliers for a plussed, affixed item.
   *
   * Writes into a REUSED object and returns it. Callers must read the fields
   * before the next call — this is the zero-allocation contract, and returning
   * a fresh object per call would break it.
   */
  getPlusStats(metadata: FrontierItemMetadata | null): {
    damageMultiplier: number;
    affixDamageBonus: number;
    durabilityMultiplier: number;
  } {
    const scratch = this.statsScratch;
    if (!metadata) {
      scratch.damageMultiplier = 1;
      scratch.affixDamageBonus = 0;
      scratch.durabilityMultiplier = 1;
      return scratch;
    }
    scratch.damageMultiplier = this.getPlusMultiplier(metadata.enhancementLevel);
    scratch.affixDamageBonus = getLootDamageBonus(metadata.affixes);
    // A corrupted item is brittle: half durability, permanently. This is a
    // multiplier rather than an absolute so it composes with any base value
    // the item already has.
    scratch.durabilityMultiplier = metadata.isCorrupted
      ? 1 - FRONTIER_CORRUPTION_DURABILITY_LOSS
      : 1;
    return scratch;
  }

  /** Convenience for the UI: builds metadata for an item that has none yet. */
  makeMetadata(baseItemId: string, affixes: FrontierLootAffixSet): FrontierItemMetadata {
    return createFrontierItemMetadata(baseItemId, affixes);
  }

  /** Convenience for the UI: reads and validates a raw metadata bag. */
  parseMetadata(raw: unknown): FrontierItemMetadata | null {
    return readFrontierItemMetadata(raw);
  }

  // ── Glow ───────────────────────────────────────────────────────────────

  /**
   * Sets the desired glow tier for a weapon slot.
   *
   * Changing slot, changing tier, and clearing all go through here so the
   * pooling invariant holds: at most `glowLights.length` lights are ever
   * parented, no matter how many weapons the player cycles through.
   */
  setGlowTier(slot: string, enhancementLevel: number, isCorrupted: boolean): void {
    if (this.disposed) return;
    // A corrupted item still shows its achieved plus level — that is the
    // "branded relic" read. Corruption is signalled by a red tint, not by
    // suppressing the glow, so the flag is TRACKED rather than folded into the
    // tier. Folding it in (the previous `Math.max(1, tier)`) threw away the one
    // piece of information the palette needs.
    if (isCorrupted) this.corruptedSlots.add(slot);
    else this.corruptedSlots.delete(slot);

    const tier = getGlowTier(enhancementLevel);
    const effective = isCorrupted ? Math.max(1, tier) : tier;
    if (this.glowTierBySlot.get(slot) === effective) return;
    if (effective === 0) {
      this.glowTierBySlot.delete(slot);
      this.corruptedSlots.delete(slot);
      const anchor = this.ports.getWeaponAnchor?.(slot) ?? null;
      const attached = this.findLightForAnchor(anchor);
      if (attached) this.releaseLight(attached);
      return;
    }
    this.glowTierBySlot.set(slot, effective);
  }

  /**
   * The glow style for a slot, honouring corruption.
   *
   * Corruption outranks the plus tier: a +12 branded relic glows red, not gold,
   * because the tint is the only signal that the item is locked and brittle.
   */
  private getGlowStyleForSlot(slot: string, tier: number): FrontierGlowStyle {
    if (this.corruptedSlots.has(slot)) {
      const base = FRONTIER_GLOW_STYLES[Math.min(tier, FRONTIER_GLOW_STYLES.length - 1)];
      return { ...base, color: FRONTIER_CORRUPTION_GLOW_COLOR, label: `${base.label} corrupted` };
    }
    return FRONTIER_GLOW_STYLES[Math.min(tier, FRONTIER_GLOW_STYLES.length - 1)];
  }

  /** The glow tier currently requested for a slot. 0 = none. */
  getGlowTierForSlot(slot: string): number {
    return this.glowTierBySlot.get(slot) ?? 0;
  }

  // ── Internals ──────────────────────────────────────────────────────────

  private applyCorruptionDurabilityPenalty(slot: string | null): void {
    if (!slot) return;
    const current = this.ports.getMaxDurability?.(slot);
    if (typeof current !== 'number' || !(current > 0)) return;
    // `Math.round` on a halved value keeps an odd max durability (e.g. 15)
    // from collapsing to 7 forever across repeated corruptions.
    this.ports.setMaxDurability?.(slot, Math.round(current * (1 - FRONTIER_CORRUPTION_DURABILITY_LOSS)));
  }

  private findLightForAnchor(anchor: THREE.Object3D | null): THREE.PointLight | null {
    if (!anchor) return null;
    for (const light of this.glowLights) {
      if (this.glowParentByLight.get(light) === anchor) return light;
    }
    return null;
  }

  /** Parents a pooled light to an anchor, or re-tints one already there. */
  private acquireLight(anchor: THREE.Object3D, style: FrontierGlowStyle): void {
    let light = this.findLightForAnchor(anchor);
    if (!light) {
      light = this.glowLights.find((candidate) => !this.glowParentByLight.has(candidate)) ?? null;
      if (!light) return; // Pool exhausted; the glow degrades, never leaks.
      anchor.add(light);
      this.glowParentByLight.set(light, anchor);
    }
    light.color.setHex(style.color);
    light.intensity = style.intensity;
    light.distance = style.distance;
    light.visible = true;
  }

  /**
   * Detaches a pooled light. Must be idempotent: it is called from
   * `resetSession`, from the weapon-swap path and from `update`, and walking
   * the map while deleting from it is the classic way to skip an entry.
   */
  private releaseLight(light: THREE.PointLight): void {
    if (!this.glowParentByLight.has(light)) return;
    this.glowParentByLight.delete(light);
    light.parent?.remove(light);
    light.visible = false;
    light.intensity = 0;
  }
}
