/**
 * ServerTomeService — server authority for spell-tome possession, progression
 * and upgrades.
 *
 * THE MODEL (shared rule, server-enforced):
 * A tome-gated skill is castable only while the caster HOLDS a tome instance
 * teaching it AND meets its level + Frontier-attribute requirements
 * (`evaluateTomeEligibility`, shared contracts). Tome progression — rank, xp,
 * purchased upgrades — lives ON the tome item instance
 * (`metadata.tomeState`), never in a player-keyed side table: dropping the
 * tome revokes access but preserves progress, and re-acquiring the same
 * instance restores both. The client bridge (`SpellTomeProgression`)
 * evaluates the identical rule for prediction/UX; every disagreement
 * resolves here, in the server's favour.
 *
 * WHAT THIS SERVICE OWNS:
 *   - `validateCast` — the cast gate the `use_ability` command consults
 *     before mana/cooldown are spent.
 *   - `awardTomeXp` — tome XP on cast/hit. Applies the pure contracts math
 *     (`grantTomeXp`) and persists the result onto the instance.
 *   - `upgradeTome` — spends unspent points on upgrade axes with full
 *     validation (instance ownership, node existence, rank gate, max ranks).
 *     No client number is trusted: points, ranks and caps are re-derived
 *     from the stored instance state on every call.
 *   - `prepareCreditMetadata` — minting at credit time: fresh tome state for
 *     tome drops, a rolled weapon-appearance seed for weapon drops. This is
 *     the single mint site, so no credit path can produce a stateless tome
 *     or a skinless weapon by forgetting to ask.
 *
 * WRITE PATH DISCIPLINE: `setInstanceMetadata` REPLACES the metadata bag, so
 * every write here re-reads the instance's current bag, spreads it, and
 * replaces only `tomeState`. Other keys (enhancement, affixes, skin seed)
 * survive untouched — replacing the whole bag from a stale copy is how a
 * tome XP grant would silently strip a weapon's +level.
 *
 * The service is ports-based (`ServerTomePorts`): inventory access, metadata
 * writes and the player snapshot come from the composition root
 * (GameSession). Tests drive it with in-memory ports — no GameSession, no
 * sockets, no disk.
 */

import {
  ITEM_CATALOG,
  createFreshTomeState,
  describeTomeEligibilityFailure,
  evaluateTomeEligibility,
  grantTomeXp,
  linkForSkillId,
  linkForTomeItemId,
  mulberry32,
  parseTomeInstanceState,
  type FrontierCreditedItemMetadata,
  type TomeInstanceState,
  type TomePlayerSnapshot,
  type TomeSkillLink,
  type TomeUpgradeAxis,
  type TomeUpgradeNode,
  type WeaponAppearanceSeed,
  type WeaponFinishTier,
} from '@shared/contracts';
import type { GridInventory, GridItem } from '../system/InventoryManager';

/** What the composition root must provide. Deliberately narrower than InventoryManager: tome logic needs exactly these three facts. */
export interface ServerTomePorts {
  /** The player's current inventory, or null when unloaded. */
  getInventory(playerId: string): GridInventory | null;
  /** Replace one instance's metadata bag. Returns false when the instance is gone. */
  setInstanceMetadata(playerId: string, instanceId: string, metadata: Record<string, unknown>): boolean;
  /** Level + Frontier allocation + archetype for eligibility. */
  getSnapshot(playerId: string): TomePlayerSnapshot;
}

/** Where tome XP came from. Amounts live below; the kind is recorded for telemetry/tests. */
export type TomeXpSource = 'cast' | 'hit' | 'kill';

/** Tome XP per successful cast. Mirrors the skill-XP cast award. */
export const TOME_CAST_XP = 10;
/** Tome XP per landed hit. */
export const TOME_HIT_XP = 15;
/** Tome XP per confirmed kill credited to the tome's caster. */
export const TOME_KILL_XP = 30;

export interface TomeCastValidation {
  readonly ok: boolean;
  /** First unmet requirement, human text. Absent when `ok`. */
  readonly reason?: string;
}

export interface TomeXpAward {
  readonly skillId: string;
  readonly rank: number;
  readonly xp: number;
  readonly unspentPoints: number;
  readonly rankedUp: boolean;
  readonly pointsGranted: number;
}

export interface TomeUpgradeResult {
  readonly ok: boolean;
  readonly reason?: string;
  /** The persisted state after a successful spend. */
  readonly state?: TomeInstanceState;
}

interface HeldTomeRecord {
  readonly instanceId: string;
  readonly tomeItemId: string;
  readonly state: TomeInstanceState;
}

const ZERO_ALLOCATION_SNAPSHOT: TomePlayerSnapshot = {
  level: 1,
  allocation: { strength: 0, dexterity: 0, vitality: 0, energy: 0 },
};

const TOME_UPGRADE_AXES: readonly TomeUpgradeAxis[] = ['damage', 'cooldown', 'mana_cost', 'range', 'aoe'];

/** Weapon template ids — the only items that receive a minted skin seed. */
const WEAPON_ITEM_IDS: ReadonlySet<string> = new Set(
  ITEM_CATALOG.filter((entry) => entry.type === 'weapon').map((entry) => entry.id),
);

export function isWeaponTemplate(itemId: string): boolean {
  return WEAPON_ITEM_IDS.has(itemId);
}

/**
 * Roll a weapon appearance seed from the service RNG.
 *
 * Wear skews light (most drops arrive carried, not war-torn); finish tiers
 * skew common. The seed itself is opaque uint32 — meaning comes only from
 * `resolveWeaponAppearanceRecipe` (shared contracts), which client and
 * server read identically.
 */
export function rollWeaponAppearance(rng: () => number): WeaponAppearanceSeed {
  const skinSeed = Math.floor(rng() * 4294967296) >>> 0;
  const wearRoll = rng();
  const wear = wearRoll < 0.7 ? rng() * 0.3 : 0.3 + rng() * 0.7;
  const tierRoll = rng();
  const finishTier: WeaponFinishTier =
    tierRoll < 0.55 ? 'standard'
    : tierRoll < 0.8 ? 'etched'
    : tierRoll < 0.95 ? 'gilded'
    : 'void_prismatic';
  return { skinSeed, wear, finishTier };
}

export class ServerTomeService {
  private readonly ports: ServerTomePorts;
  private readonly rng: () => number;

  constructor(ports: ServerTomePorts, rng: () => number = mulberry32(0x5eed)) {
    this.ports = ports;
    this.rng = rng;
  }

  /**
   * May this player cast this skill right now?
   *
   * Ungated skills (no tome link) always pass. Gated skills run the shared
   * eligibility rule against the held tome instance (or its absence) and the
   * player's current snapshot — the identical function the client bridge
   * uses, so prediction and authority cannot disagree about the rule, only
   * about facts the server corrects.
   */
  validateCast(playerId: string, skillId: string): TomeCastValidation {
    const link = linkForSkillId(skillId);
    if (!link) return { ok: true };
    const held = this.findHeldTome(playerId, link);
    const snapshot = this.safeSnapshot(playerId);
    const result = evaluateTomeEligibility(link.requirement, held?.state ?? null, snapshot);
    if (result.ok) return { ok: true };
    const first = result.failures[0];
    return { ok: false, reason: first ? describeTomeEligibilityFailure(first) : 'Tome requirements not met.' };
  }

  /**
   * Award tome XP to the held tome teaching `skillId`.
   *
   * Returns null when the skill is not tome-gated, no such tome is held, or
   * the instance vanished mid-write — XP that cannot be persisted must not
   * be reported as granted. Legacy tomes without stored state are minted
   * fresh and then granted in the same write (one bag replacement).
   */
  awardTomeXp(playerId: string, skillId: string, source: TomeXpSource): TomeXpAward | null {
    const link = linkForSkillId(skillId);
    if (!link) return null;
    const held = this.findHeldTome(playerId, link);
    if (!held) return null;
    // A wrong-skill state means the instance's bookkeeping disagrees with
    // its template. Refuse to grow it: validateCast already refuses the
    // cast, and XP here would entrench the corruption silently.
    if (held.state.skillId !== (skillId as string)) return null;

    const amount = source === 'cast' ? TOME_CAST_XP : source === 'hit' ? TOME_HIT_XP : TOME_KILL_XP;
    const granted = grantTomeXp(held.state, amount);
    if (!this.writeTomeState(playerId, held.instanceId, granted.state)) return null;
    return {
      skillId,
      rank: granted.state.rank,
      xp: granted.state.xp,
      unspentPoints: granted.state.unspentPoints,
      rankedUp: granted.rankedUp,
      pointsGranted: granted.pointsGranted,
    };
  }

  /**
   * Spend one unspent point on an upgrade axis of one held tome instance.
   *
   * Every number is re-derived from the stored instance: the client names
   * (instance, axis) and nothing else — not points, not rank, not current
   * purchases. Unknown axis, insufficient points, rank gate and max ranks
   * all refuse with a reason; nothing is clamped into looking legal.
   */
  upgradeTome(playerId: string, instanceId: string, axisRaw: string): TomeUpgradeResult {
    const inventory = this.ports.getInventory(playerId);
    const item = inventory?.items.find((candidate) => candidate.instanceId === instanceId);
    if (!item) return { ok: false, reason: 'Item not found.' };

    const link = linkForTomeItemId(item.itemId);
    if (!link) return { ok: false, reason: 'Not a spell tome.' };

    if (!(TOME_UPGRADE_AXES as readonly string[]).includes(axisRaw)) {
      return { ok: false, reason: 'Unknown upgrade.' };
    }
    const axis = axisRaw as TomeUpgradeAxis;
    const node = link.upgradeNodes.find((candidate) => candidate.id === axis);
    if (!node) return { ok: false, reason: 'Unknown upgrade.' };

    const parsed = item.metadata ? parseTomeInstanceState(item.metadata.tomeState) : null;
    const state = parsed ?? createFreshTomeState(link.skillId as string);
    if (state.skillId !== (link.skillId as string)) {
      return { ok: false, reason: 'Tome state mismatch.' };
    }
    if (state.unspentPoints < 1) return { ok: false, reason: 'No unspent tome points.' };
    if (state.rank < node.requiredRank) {
      return { ok: false, reason: `Requires tome rank ${node.requiredRank}.` };
    }
    const purchased = state.upgrades[axis] ?? 0;
    if (purchased >= node.maxRanks) return { ok: false, reason: 'Upgrade maxed.' };

    const nextState: TomeInstanceState = {
      ...state,
      unspentPoints: state.unspentPoints - 1,
      upgrades: { ...state.upgrades, [axis]: purchased + 1 },
    };
    if (!this.writeTomeState(playerId, instanceId, nextState)) {
      return { ok: false, reason: 'Could not persist the tome.' };
    }
    return { ok: true, state: nextState };
  }

  /**
   * Enrich credit metadata with minted per-instance payloads.
   *
   * Tomes gain a fresh `tomeState` (rank 1, seeded); weapons gain a rolled
   * `weaponAppearance`. Existing values are never overwritten — a caller
   * that minted deliberately (loot table, smith) keeps its roll. Returns the
   * input unchanged when nothing was minted, so plain items keep the plain
   * (stacking) credit path.
   */
  prepareCreditMetadata(
    itemId: string,
    metadata: FrontierCreditedItemMetadata | undefined,
  ): FrontierCreditedItemMetadata | undefined {
    let mintedTomeState: TomeInstanceState | undefined;
    let mintedAppearance: WeaponAppearanceSeed | undefined;

    const link = linkForTomeItemId(itemId);
    if (link && metadata?.tomeState === undefined) {
      const tomeSeed = Math.floor(this.rng() * 4294967296) >>> 0;
      mintedTomeState = createFreshTomeState(link.skillId as string, tomeSeed);
    }
    if (WEAPON_ITEM_IDS.has(itemId) && metadata?.weaponAppearance === undefined) {
      mintedAppearance = rollWeaponAppearance(this.rng);
    }

    if (!mintedTomeState && !mintedAppearance) return metadata;
    return {
      ...(metadata ?? {}),
      ...(mintedTomeState ? { tomeState: mintedTomeState } : {}),
      ...(mintedAppearance ? { weaponAppearance: mintedAppearance } : {}),
    };
  }

  /**
   * The best held tome teaching `skillId`'s link — highest rank wins, same
   * rule the client bridge applies, so both sides read the same book as
   * "the" tome. State is parsed strictly; a missing/malformed state reads
   * as a fresh book for the link's skill (minted on first write), while a
   * well-formed state naming a DIFFERENT skill is returned verbatim so
   * eligibility can refuse it as wrong-skill instead of silently healing it.
   */
  private findHeldTome(playerId: string, link: TomeSkillLink): HeldTomeRecord | null {
    const inventory = this.ports.getInventory(playerId);
    if (!inventory) return null;
    let best: HeldTomeRecord | null = null;
    for (const item of inventory.items) {
      if (linkForTomeItemId(item.itemId)?.skillId !== link.skillId) continue;
      const parsed = item.metadata ? parseTomeInstanceState(item.metadata.tomeState) : null;
      const state: TomeInstanceState = parsed
        ?? createFreshTomeState(link.skillId as string);
      if (!best || state.rank > best.state.rank) {
        best = { instanceId: item.instanceId, tomeItemId: item.itemId, state };
      }
    }
    return best;
  }

  /**
   * Persist new tome state onto its instance, preserving every other
   * metadata key. `setInstanceMetadata` replaces the bag, so the current
   * bag is re-read and spread — never reconstructed from a stale copy.
   */
  private writeTomeState(playerId: string, instanceId: string, state: TomeInstanceState): boolean {
    const inventory = this.ports.getInventory(playerId);
    const item: GridItem | undefined = inventory?.items.find(
      (candidate) => candidate.instanceId === instanceId,
    );
    if (!item) return false;
    const currentBag = item.metadata ?? {};
    return this.ports.setInstanceMetadata(playerId, instanceId, {
      ...currentBag,
      tomeState: state,
    });
  }

  private safeSnapshot(playerId: string): TomePlayerSnapshot {
    try {
      return this.ports.getSnapshot(playerId);
    } catch {
      // A snapshot port that throws must close the gates, not crash the cast
      // path — zero allocation fails every attribute demand honestly.
      return ZERO_ALLOCATION_SNAPSHOT;
    }
  }
}

/** The upgrade node for an axis on a link, or null. Exported for UI/tests that render purchase options. */
export function tomeUpgradeNodeFor(link: TomeSkillLink, axis: TomeUpgradeAxis): TomeUpgradeNode | null {
  return link.upgradeNodes.find((node) => node.id === axis) ?? null;
}
