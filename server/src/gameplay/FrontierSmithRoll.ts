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
 */

import { type Vec3 } from '../sessionContracts';

/** The maximum plus level. Mirrors `FRONTIER_MAX_PLUS` on the client. */
export const FRONTIER_MAX_PLUS = 12;

/** The plus level a failed Risk or High-stakes roll falls back to. */
export const FRONTIER_PLUS_FALLBACK = 3;

/** Durability lost permanently on corruption. */
export const FRONTIER_CORRUPTION_DURABILITY_LOSS = 0.5;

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
  | { readonly kind: 'success'; readonly level: number; readonly goldSpent: number; readonly elixersSpent: number }
  | { readonly kind: 'failure'; readonly level: number; readonly goldSpent: number; readonly elixersSpent: number; readonly message: string }
  | { readonly kind: 'corrupted'; readonly level: number; readonly goldSpent: number; readonly elixersSpent: number; readonly message: string }
  | { readonly kind: 'refused'; readonly reason: string; readonly message: string };

export type SmithRefusalReason =
  | 'no-system'
  | 'corrupted'
  | 'soulbound'
  | 'max-plus'
  | 'not-at-smith'
  | 'insufficient-gold'
  | 'insufficient-elixiers';

export interface SmithWallet {
  gold: number;
  elixers: number;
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

  // ── The roll. Everything above this line is deterministic. ──────────────
  if (roll() < band.successChance) {
    return { kind: 'success', level: target, goldSpent: band.goldCost, elixersSpent: band.elixirCost };
  }

  // Risk zone (<= +6): a clean drop back to +3. No corruption, per the brief.
  if (target <= 6) {
    return {
      kind: 'failure',
      level: FRONTIER_PLUS_FALLBACK,
      goldSpent: band.goldCost,
      elixersSpent: band.elixirCost,
      message: `The hammer slips. Your item falls back to +${FRONTIER_PLUS_FALLBACK}.`,
    };
  }

  // High stakes (<= +9): an even coin between a fallback and a corruption.
  if (target <= 9) {
    if (roll() < 0.5) {
      return {
        kind: 'failure',
        level: FRONTIER_PLUS_FALLBACK,
        goldSpent: band.goldCost,
        elixersSpent: band.elixirCost,
        message: `The hammer slips. Your item falls back to +${FRONTIER_PLUS_FALLBACK}.`,
      };
    }
    return {
      kind: 'corrupted',
      level: item.enhancementLevel,
      goldSpent: band.goldCost,
      elixersSpent: band.elixirCost,
      message: 'The metal screams. Your item is corrupted — a branded relic now.',
    };
  }

  // Legendary (+10..+12): corruption is certain on a miss.
  return {
    kind: 'corrupted',
    level: item.enhancementLevel,
    goldSpent: band.goldCost,
    elixersSpent: band.elixirCost,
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
 * A refusal returns the input unchanged. Spending the cost is a separate
 * concern, handled by the caller, because a refusal spends nothing and
 * coupling the two would mean a declined roll quietly drained a wallet.
 */
export function applySmithOutcome(item: SmithItemState, outcome: SmithOutcome): SmithItemState {
  switch (outcome.kind) {
    case 'refused':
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
