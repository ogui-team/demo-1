/**
 * FrontierSmithRoll — the server-side +1..+12 roll.
 *
 * WHY THE ROLL MOVED AND NOT THE RULES
 * ------------------------------------
 * The bands, costs, fallbacks and corruption rules all live in the client's
 * `FrontierAlchemySystem` and are copied here verbatim. That is not a
 * shortcut — it is the point. What makes a smith authoritative is *who draws
 * the number*, not who owns the table. The player must be able to predict the
 * odds exactly, and duplicating the table on both sides is the price of that
 * guarantee. A shared constants module would be nicer; it would also make the
 * client the place where the odds can be edited, and a client whose odds can
 * be edited is a client that rolls better.
 *
 * The numbers below are asserted against the client constants in
 * `test/server/FrontierSmithRoll.test.ts`, precisely so the two copies cannot
 * drift apart silently. That test is the real contract here.
 *
 * WHAT IS STILL MISSING, AND WHY IT MATTERS
 * -----------------------------------------
 * The metadata this rolls over does not exist on the server yet. It lives in
 * `GridItem.metadata` on the client, and the inventory mutation endpoints carry
 * no metadata bag — the plan's open question 4. So `attemptSmithRoll` is a
 * pure, fully-implemented function over a metadata bag that the server will one
 * day own, and the wiring that feeds it is deliberately absent rather than
 * faked: a server that accepted a client-sent `enhancementLevel` would be
 * trusting the client about the exact number the roll is supposed to decide.
 *
 * THE GRIND MATERIALS (2026-10-09)
 * ---------------------------------
 * Four reagents were added to the economy, and three of them change this
 * roll. All three rules live HERE, on the authority, for the same reason
 * the bands do: a client that can edit its own odds rolls better.
 *
 *   - `material_tempering_shard` — one shard per attempt above the Safe
 *     band (`FRONTIER_SHARD_COST`). The material sink the +12 grind
 *     needs: every meaningful climb consumes farmable shards.
 *   - `material_wardstone` — `useWardstone` converts a would-be
 *     corruption into `corruption-blocked`. The upgrade STILL fails;
 *     the stone protects against the corruption consequence only, and
 *     is consumed only when it actually blocks one.
 *   - `material_catalyst` — `useCatalyst` adds `FRONTIER_CATALYST_BONUS`
 *     to the success chance, capped at certainty. Consumed on the
 *     attempt whether it lands or not.
 *
 * The fourth, `material_purification_seal`, does not touch this roll:
 * it is the input to `attemptPurification` below, the one way back
 * from a corrupted item.
 *
 * A caller that passes `useWardstone`/`useCatalyst` is asserting it
 * holds the reagent. The pure function cannot see the inventory, so
 * ownership validation — and consumption — is the endpoint's job,
 * exactly as it is for the wallet.
 */

import { type Vec3 } from '../sessionContracts';

/** The maximum plus level. Mirrors `FRONTIER_MAX_PLUS` on the client. */
export const FRONTIER_MAX_PLUS = 12;

/** The plus level a failed Risk or High-stakes roll falls back to. */
export const FRONTIER_PLUS_FALLBACK = 3;

/** Durability lost permanently on corruption. */
export const FRONTIER_CORRUPTION_DURABILITY_LOSS = 0.5;

/**
 * How many tempering shards one attempt consumes.
 *
 * Zero in the Safe band (+1..+3) on purpose: the first three levels
 * are where a new player learns the anvil, and gating them on a
 * farmable material would make the tutorial a grind. Every attempt
 * ABOVE +3 costs one shard — which is the material sink the +12
 * goal needs, because a +7 miss sends you back to +3 and the climb
 * starts again, shards and all.
 */
export const FRONTIER_SHARD_COST = 1;

/**
 * The success-chance bonus one catalyst adds, in [0, 1].
 *
 * A flat additive bonus, not a multiplier: "15% better odds" is the
 * promise a player can reason about, and capping the result at 1.0
 * keeps a catalyst from ever making a Legendary attempt certain.
 */
export const FRONTIER_CATALYST_BONUS = 0.15;

/**
 * The base gold cost of purifying a corrupted item, before the
 * level scaling. See `purificationGoldCost`.
 */
export const FRONTIER_PURIFICATION_GOLD_BASE = 250;

/**
 * The success-chance bonus a soulstone adds: certainty itself.
 *
 * One whole point, so `min(1, chance + 1)` is always 1 — the
 * stone does not improve the odds, it removes them. The cap in
 * `attemptSmithRoll` is what keeps the arithmetic honest rather
 * than a special-cased branch that skips the roll entirely: the
 * roll is still drawn, it simply cannot lose.
 */
export const FRONTIER_SOULSTONE_BONUS = 1;

export interface FrontierPlusBand {
  readonly from: number;
  readonly to: number;
  readonly label: string;
  readonly successChance: number;
  readonly goldCost: number;
  readonly elixirCost: number;
}

/**
 * Mirrors `FRONTIER_PLUS_BANDS` in `FrontierAlchemySystem.ts`.
 *
 * Duplicated deliberately; see the file header. The drift test is the guard.
 */
export const FRONTIER_PLUS_BANDS: readonly FrontierPlusBand[] = [
  { from: 1,  to: 3,  label: 'Safe',        successChance: 1.0,  goldCost: 150,  elixirCost: 1 },
  { from: 4,  to: 6,  label: 'Risk',        successChance: 0.6,  goldCost: 600,  elixirCost: 2 },
  { from: 7,  to: 9,  label: 'High Stakes', successChance: 0.35, goldCost: 1400, elixirCost: 3 },
  { from: 10, to: 12, label: 'Legendary',   successChance: 0.15, goldCost: 3200, elixirCost: 5 },
];

/**
 * The highest target level that is free of tempering shards:
 * the top of the Safe band. Declared after `FRONTIER_PLUS_BANDS`
 * because it reads the band table's own edge — the rule and the
 * table cannot drift apart if the rule is derived from it.
 */
export const FRONTIER_TEMPERING_SHARD_COST_TARGET = FRONTIER_PLUS_BANDS[0].to;

/**
 * The per-item state a roll operates on.
 *
 * A structural copy of the client's `FrontierItemMetadata`, narrowed to the
 * fields the roll reads. Narrowed on purpose: a wider copy would drift toward
 * the client's shape and start importing fields this function must not trust.
 */
export interface SmithItemState {
  itemId: string;
  enhancementLevel: number;
  isCorrupted: boolean;
  soulbound: boolean;
  durabilitySlot: number;
}

export type SmithOutcome =
  | { readonly kind: 'success'; readonly level: number; readonly goldSpent: number; readonly elixersSpent: number; readonly shardsSpent: number; readonly soulstoneConsumed?: true }
  | { readonly kind: 'failure'; readonly level: number; readonly goldSpent: number; readonly elixersSpent: number; readonly shardsSpent: number; readonly soulstoneConsumed?: true; readonly message: string }
  | {
      /** A miss the wardstone caught. The item is unchanged — no fall, no brand. */
      readonly kind: 'corruption-blocked';
      readonly level: number;
      readonly goldSpent: number;
      readonly elixersSpent: number;
      readonly shardsSpent: number;
      /** Always true: this outcome IS the consumption event. */
      readonly wardstoneConsumed: true;
      readonly message: string;
    }
  | { readonly kind: 'corrupted'; readonly level: number; readonly goldSpent: number; readonly elixersSpent: number; readonly shardsSpent: number; readonly soulstoneConsumed?: true; readonly message: string }
  | { readonly kind: 'refused'; readonly reason: string; readonly message: string };

export type SmithRefusalReason =
  | 'no-system'
  | 'corrupted'
  | 'soulbound'
  | 'max-plus'
  | 'not-at-smith'
  | 'insufficient-gold'
  | 'insufficient-elixiers'
  | 'insufficient-shards';

export interface SmithWallet {
  gold: number;
  elixers: number;
  /**
   * Tempering shards. Required in the wallet because the Risk band
   * and above cannot attempt without one — an optional field would
   * let a caller forget it and discover the refusal only at +4.
   */
  shards: number;
}

export interface AttemptSmithRollOptions {
  item: SmithItemState;
  wallet: SmithWallet;
  /** Is the player standing at a smith? A server-side position check. */
  isAtSmith: boolean;
  /**
   * Seeded PRNG in [0, 1). Injected, never `Math.random()`, so a roll is
   * reproducible from the session seed and the determinism hash can cover it.
   */
  roll: () => number;
  /**
   * Spend a wardstone on this attempt: a miss that would corrupt
   * instead becomes `corruption-blocked`. The caller asserts it holds
   * the stone; the endpoint validates that against the inventory.
   */
  useWardstone?: boolean;
  /**
   * Spend a catalyst on this attempt: `+FRONTIER_CATALYST_BONUS` to
   * the success chance. Consumed on any non-refused outcome.
   */
  useCatalyst?: boolean;
  /**
   * Spend a soulstone on this attempt: the success chance
   * becomes CERTAIN. A soulstone is a fused Tempering Shard
   * and Wardstone, so the attempt's shard cost is waived —
   * charging a shard on top of the stone that already IS
   * one would double-charge the fusion.
   *
   * Consumed on any non-refused outcome, like the catalyst.
   */
  useSoulstone?: boolean;
}

/**
 * How many shards an attempt at `target` consumes.
 *
 * The Safe band (targets +1..+3) is free of shards; every band above
 * it costs `FRONTIER_SHARD_COST`. A rule, not per-band data, because
 * the boundary is the band's own edge — one predicate, no second table
 * to keep in step with `FRONTIER_PLUS_BANDS`.
 */
export function shardCostForTargetLevel(target: number): number {
  return target <= FRONTIER_TEMPERING_SHARD_COST_TARGET ? 0 : FRONTIER_SHARD_COST;
}

/** The band a target plus level falls into. */
export function getPlusBand(targetLevel: number): FrontierPlusBand {
  for (const band of FRONTIER_PLUS_BANDS) {
    if (targetLevel >= band.from && targetLevel <= band.to) return band;
  }
  return FRONTIER_PLUS_BANDS[FRONTIER_PLUS_BANDS.length - 1];
}

/**
 * Roll one reinforcement attempt.
 *
 * PURE: it reads the item and the wallet and returns an outcome. It does not
 * spend, does not mutate, does not broadcast. The caller applies the result,
 * and that split is what makes the rules testable without a session and what
 * keeps a refusal from having half-applied its cost.
 *
 * The ordering below is load-bearing and matches the client's:
 *   1. item-state refusals (corrupted / soulbound / max)
 *   2. proximity refusal
 *   3. affordability refusals
 *   4. the roll
 *
 * Affordability is checked BEFORE the roll on purpose. Refusing a roll the
 * player cannot pay for would burn a real chance for free, which is a far worse
 * outcome than a clear "you cannot afford this".
 */
export function attemptSmithRoll(options: AttemptSmithRollOptions): SmithOutcome {
  const { item, wallet, isAtSmith, roll } = options;

  if (item.isCorrupted) {
    return {
      kind: 'refused',
      reason: 'corrupted',
      message: 'This item is corrupted. It can never be improved again.',
    };
  }
  if (item.soulbound) {
    return {
      kind: 'refused',
      reason: 'soulbound',
      message: 'This item is soulbound to you and can never be improved again.',
    };
  }
  if (item.enhancementLevel >= FRONTIER_MAX_PLUS) {
    return { kind: 'refused', reason: 'max-plus', message: 'This item is already +12.' };
  }
  if (!isAtSmith) {
    return {
      kind: 'refused',
      reason: 'not-at-smith',
      message: 'Bring it to a smith in Willowmere or Crownspire.',
    };
  }

  const target = item.enhancementLevel + 1;
  const band = getPlusBand(target);
  // A soulstone IS a fused tempering shard, so a soulstone
  // attempt pays no shard: the fusion already spent one.
  const shardCost = options.useSoulstone ? 0 : shardCostForTargetLevel(target);

  if (wallet.gold < band.goldCost) {
    return {
      kind: 'refused',
      reason: 'insufficient-gold',
      message: `You need ${band.goldCost} gold for a +${target} roll.`,
    };
  }
  if (wallet.elixers < band.elixirCost) {
    return {
      kind: 'refused',
      reason: 'insufficient-elixiers',
      message: `You need ${band.elixirCost} refinement elixir(s) for a +${target} roll.`,
    };
  }
  if (wallet.shards < shardCost) {
    return {
      kind: 'refused',
      reason: 'insufficient-shards',
      message: `You need ${shardCost} tempering shard(s) for a +${target} roll.`,
    };
  }

  const spent = {
    goldSpent: band.goldCost,
    elixersSpent: band.elixirCost,
    shardsSpent: shardCost,
    ...(options.useSoulstone ? { soulstoneConsumed: true as const } : {}),
  };

  // ── The roll. Everything above this line is deterministic. ──────────────
  // A catalyst is luck for ONE roll: it moves the chance, never the cost,
  // and is spent whether the hammer lands or not. A soulstone removes the
  // luck: the chance is capped at certainty, and the roll still runs — it
  // simply cannot lose.
  const reagentBonus =
    (options.useCatalyst ? FRONTIER_CATALYST_BONUS : 0)
    + (options.useSoulstone ? FRONTIER_SOULSTONE_BONUS : 0);
  const successChance = Math.min(1, band.successChance + reagentBonus);
  if (roll() < successChance) {
    return { kind: 'success', level: target, ...spent };
  }

  // Risk zone (<= +6): a clean drop back to +3. No corruption, per the brief,
  // and therefore nothing a wardstone could protect.
  if (target <= 6) {
    return {
      kind: 'failure',
      level: FRONTIER_PLUS_FALLBACK,
      ...spent,
      message: `The hammer slips. Your item falls back to +${FRONTIER_PLUS_FALLBACK}.`,
    };
  }

  // High stakes (<= +9): an even coin between a fallback and a corruption.
  if (target <= 9) {
    if (roll() < 0.5) {
      return {
        kind: 'failure',
        level: FRONTIER_PLUS_FALLBACK,
        ...spent,
        message: `The hammer slips. Your item falls back to +${FRONTIER_PLUS_FALLBACK}.`,
      };
    }
    // The coin landed on corruption. A wardstone catches exactly this
    // outcome: the attempt still failed, but the item keeps its level and
    // its soul, and the stone is gone.
    if (options.useWardstone) {
      return {
        kind: 'corruption-blocked',
        level: item.enhancementLevel,
        ...spent,
        wardstoneConsumed: true,
        message:
          'The metal screams — and the wardstone answers. The attempt fails, but the item survives unbranded.',
      };
    }
    return {
      kind: 'corrupted',
      level: item.enhancementLevel,
      ...spent,
      message: 'The metal screams. Your item is corrupted — a branded relic now.',
    };
  }

  // Legendary (+10..+12): corruption is certain on a miss, and a wardstone
  // is the only thing that is not.
  if (options.useWardstone) {
    return {
      kind: 'corruption-blocked',
      level: item.enhancementLevel,
      ...spent,
      wardstoneConsumed: true,
      message:
        'The metal screams — and the wardstone answers. The attempt fails, but the item survives unbranded.',
    };
  }
  return {
    kind: 'corrupted',
    level: item.enhancementLevel,
    ...spent,
    message: 'The metal screams. Your item is corrupted — a branded relic now.',
  };
}

/**
 * Apply a successful or failed roll to an item's state.
 *
 * Returns a NEW object rather than mutating, matching the client's
 * `applyOutcome`, because the caller may be holding the same item in a save
 * buffer — an in-place write would be visible there before the roll was
 * confirmed.
 *
 * A refusal returns the input unchanged. `corruption-blocked` also
 * returns the input unchanged — that is the whole definition of the
 * outcome: the item survived, so its state did not move. Spending the
 * cost is a separate concern, handled by the caller, because a refusal
 * spends nothing and coupling the two would mean a declined roll quietly
 * drained a wallet.
 */
export function applySmithOutcome(item: SmithItemState, outcome: SmithOutcome): SmithItemState {
  switch (outcome.kind) {
    case 'refused':
    case 'corruption-blocked':
      return item;
    case 'success':
      return { ...item, enhancementLevel: outcome.level };
    case 'failure':
      return { ...item, enhancementLevel: outcome.level };
    case 'corrupted':
      return {
        ...item,
        enhancementLevel: outcome.level,
        isCorrupted: true,
        durabilitySlot: Math.max(0, item.durabilitySlot - FRONTIER_CORRUPTION_DURABILITY_LOSS),
      };
    default:
      return item;
  }
}

/**
 * Where the smiths are, for the server-side proximity check.
 *
 * A tiny table rather than a search: the frontier has a handful of named
 * settlements and the check is "is the player near one of them", which a
 * linear scan over four points answers faster than any index would. The
 * coordinates are the authored settlement anchors; if those move, this is the
 * one place to change.
 */
export const FRONTIER_SMITH_ANCHORS: readonly { id: string; name: string; position: Vec3; radius: number }[] = [
  { id: 'smith_willowmere', name: 'Willowmere', position: { x: -180, y: 0, z: 120 }, radius: 12 },
  { id: 'smith_crownspire', name: 'Crownspire', position: { x: 0, y: 0, z: 96 }, radius: 12 },
  { id: 'smith_sunwell', name: 'Sunwell Meadow', position: { x: 120, y: 0, z: -60 }, radius: 12 },
];

/**
 * Is a player position close enough to a smith?
 *
 * Server-side on purpose: "am I at the anvil" is a position question, and the
 * server has positions. A client-supplied boolean would let a player smith from
 * across the map, which costs nothing to prevent and is very visible when it
 * happens.
 */
export function isAtFrontierSmith(position: Vec3): boolean {
  for (const anchor of FRONTIER_SMITH_ANCHORS) {
    const dx = position.x - anchor.position.x;
    const dy = position.y - anchor.position.y;
    const dz = position.z - anchor.position.z;
    if (dx * dx + dy * dy + dz * dz <= anchor.radius * anchor.radius) return true;
  }
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// Purification — the way back from corruption
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The gold cost of cleansing an item at `enhancementLevel`.
 *
 * Linear in the plus level: a +11 relic costs twelve times a +0
 * scrap to cleanse, which is the "significant cost" the seal's
 * rarity already promises in the other direction. The seal is
 * the rare reagent; the gold is the scale.
 */
export function purificationGoldCost(enhancementLevel: number): number {
  return FRONTIER_PURIFICATION_GOLD_BASE * (enhancementLevel + 1);
}

export type PurificationRefusalReason = 'not-corrupted' | 'no-seal' | 'insufficient-gold';

export type PurificationOutcome =
  | { readonly kind: 'refused'; readonly reason: PurificationRefusalReason; readonly message: string }
  | { readonly kind: 'purified'; readonly goldSpent: number; readonly message: string };

export interface PurificationRequest {
  item: SmithItemState;
  /** Gold on hand. The seal itself is asserted, not held: see the note below. */
  gold: number;
  /**
   * Does the player hold a purification seal? A boolean rather
   * than a count, because the caller asserts it holds one and
   * the endpoint validates that against the inventory — the same
   * split as the wardstone on the roll above.
   */
  hasSeal: boolean;
}

/**
 * Roll the cleansing of a corrupted item.
 *
 * PURE, like the smith roll: it reads the request and answers,
 * it does not spend, consume or mutate. A refusal spends
 * nothing; a success spends the seal (the caller, on the
 * strength of `hasSeal`) and the gold reported in the outcome.
 *
 * A purified item keeps its enhancement level. Corruption cost
 * it half a durability point when it happened; taking the
 * level too would make the cleanse a second corruption, and
 * the seal-plus-gold is already the price of undoing a brand.
 */
export function attemptPurification(request: PurificationRequest): PurificationOutcome {
  if (!request.item.isCorrupted) {
    return {
      kind: 'refused',
      reason: 'not-corrupted',
      message: 'Only a corrupted item needs cleansing.',
    };
  }
  if (!request.hasSeal) {
    return {
      kind: 'refused',
      reason: 'no-seal',
      message: 'A purification seal is required to cleanse a corrupted item.',
    };
  }
  const cost = purificationGoldCost(request.item.enhancementLevel);
  if (request.gold < cost) {
    return {
      kind: 'refused',
      reason: 'insufficient-gold',
      message: `Cleansing this item costs ${cost} gold.`,
    };
  }
  return {
    kind: 'purified',
    goldSpent: cost,
    message: 'The seal burns away the brand. The item is itself again.',
  };
}

/**
 * Apply a purification outcome to an item's state.
 *
 * A refusal returns the input unchanged (identity, not a copy —
 * the caller may hold the same reference in a save buffer). A
 * success returns a clean copy at the same plus level.
 */
export function applyPurificationOutcome(
  item: SmithItemState,
  outcome: PurificationOutcome,
): SmithItemState {
  if (outcome.kind !== 'purified') return item;
  return { ...item, isCorrupted: false };
}
