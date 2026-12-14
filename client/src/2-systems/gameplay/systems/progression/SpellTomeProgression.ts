/**
 * SpellTomeProgression — the client bridge between the grid inventory, tome
 * eligibility, and the skill-cast path.
 *
 * THE MODEL (one rule, defined in shared contracts, read here):
 * A skill taught by a tome is castable only while (a) a tome item teaching it
 * is held in the inventory and (b) `evaluateTomeEligibility` passes against
 * the character's level + Frontier attributes. Tome progression (rank / xp /
 * upgrades) lives ON the tome item instance (`metadata.tomeState` on the
 * wire) — dropping the tome revokes access, never progress; re-acquiring the
 * same instance restores both.
 *
 * WHAT THIS BRIDGE DOES:
 *   - `sync()` rebuilds the held-tome registry from an inventory snapshot and
 *     re-evaluates eligibility for every tome-gated skill, notifying
 *     subscribers (and the gameBus) only on change.
 *   - The cast path asks `getEligibility` / `applyToResolved` — the adapter
 *     refuses locked casts with the first failure's reason, and bends the
 *     resolved build by tome rank + upgrades before execution, so tome
 *     investment is measurable in real damage/cooldown/mana/range/AoE.
 *   - `INVENTORY_OPEN_SKILL_TREE` (fired by the inventory UI's tome context
 *     action) syncs and republishes the held tome's inspect view for the
 *     skill panel.
 *
 * LEGACY TOMES: instances minted before per-instance tome state existed carry
 * no `metadata.tomeState`. They read as fresh rank-1 tomes (identity
 * modifiers) rather than being refused — a book that worked yesterday must
 * not stop working because its state field is new. The server writes real
 * state at drop time from now on (Phase 3); this is the migration read.
 *
 * AUTHORITY: this bridge is client prediction/UX. `ServerTomeService`
 * enforces the identical shared rule server-side; a disagreement resolves in
 * the server's favour.
 *
 * Layer: 2-systems/gameplay. Inventory and character facts arrive through
 * injected providers — no Engine facade, no network.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import {
  TOME_SKILL_LINKS,
  applyTomeModifiersToResolved,
  createFreshTomeState,
  describeTomeEligibilityFailure,
  evaluateTomeEligibility,
  linkForSkillId,
  linkForTomeItemId,
  parseTomeInstanceState,
  type ResolvedSkill,
  type SkillId,
  type TomeEligibilityResult,
  type TomeInstanceState,
  type TomePlayerSnapshot,
  type TomeSkillLink,
} from '@shared/contracts';

/** One inventory row as the bridge reads it — the grid item's identity + metadata bag. */
export interface TomeInventoryItemView {
  readonly itemId: string;
  readonly instanceId: string;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export interface SpellTomeProgressionDeps {
  /** Current inventory rows (grid items). Called on every sync. */
  getInventoryItems: () => readonly TomeInventoryItemView[];
  /** Character facts for eligibility: level + Frontier allocation + archetype. */
  getPlayerSnapshot: () => TomePlayerSnapshot;
}

/** Change notification for one tome-gated skill's eligibility. */
export interface TomeEligibilityChange {
  readonly skillId: SkillId;
  readonly tomeItemId: string;
  readonly ok: boolean;
  /** First unmet requirement in human text; null when castable. */
  readonly reason: string | null;
}

/** Full inspect view of one held tome instance, for UI surfaces. */
export interface TomeInspectView {
  readonly tomeItemId: string;
  readonly instanceId: string;
  readonly link: TomeSkillLink;
  readonly state: TomeInstanceState;
  readonly eligibility: TomeEligibilityResult;
  readonly blockedReason: string | null;
}

interface HeldTome {
  readonly instanceId: string;
  readonly tomeItemId: string;
  readonly link: TomeSkillLink;
  readonly state: TomeInstanceState;
}

const FALLBACK_REASON = 'Tome requirements not met.';

export class SpellTomeProgression {
  private readonly deps: SpellTomeProgressionDeps;
  private heldBySkill = new Map<string, HeldTome>();
  /** skillId → last notified reason (null = castable). Absence = never notified. */
  private lastNotifiedReason = new Map<string, string | null>();
  private readonly changeListeners = new Set<(change: TomeEligibilityChange) => void>();
  private unsubscribeInspect: (() => void) | null = null;
  private disposed = false;

  constructor(deps: SpellTomeProgressionDeps) {
    this.deps = deps;
    // The inventory UI's tome action ("Open Skill Tree") is the inspect entry
    // point. Sync first so the published view reflects the bag as it stands,
    // then broadcast the flat inspect payload for panel surfaces.
    this.unsubscribeInspect = gameBus.on('INVENTORY_OPEN_SKILL_TREE', ({ skillId }) => {
      if (this.disposed) return;
      this.sync();
      const view = this.inspect(skillId as SkillId);
      if (!view) return;
      gameBus.emit('SPELL_TOME_INSPECT_VIEW', {
        skillId: view.link.skillId as string,
        tomeItemId: view.tomeItemId,
        instanceId: view.instanceId,
        rank: view.state.rank,
        xp: view.state.xp,
        unspentPoints: view.state.unspentPoints,
        upgrades: { ...view.state.upgrades },
        ok: view.eligibility.ok,
        reason: view.blockedReason,
      });
    });
  }

  /**
   * Rebuild the held-tome registry from the inventory and notify eligibility
   * diffs. Idempotent: a sync with unchanged inputs notifies nobody.
   *
   * When two instances teach the same skill, the higher-ranked book wins —
   * the player reads their best copy, and the other remains a spare whose
   * progress is preserved untouched on its own instance.
   */
  sync(): void {
    if (this.disposed) return;
    const next = new Map<string, HeldTome>();
    for (const item of this.deps.getInventoryItems()) {
      const link = linkForTomeItemId(item.itemId);
      if (!link) continue;
      const parsed = item.metadata ? parseTomeInstanceState(item.metadata.tomeState) : null;
      const state = parsed ?? createFreshTomeState(link.skillId as string);
      const skillKey = link.skillId as string;
      const existing = next.get(skillKey);
      if (!existing || state.rank > existing.state.rank) {
        next.set(skillKey, {
          instanceId: item.instanceId,
          tomeItemId: item.itemId,
          link,
          state,
        });
      }
    }
    this.heldBySkill = next;

    const snapshot = this.deps.getPlayerSnapshot();
    for (const link of TOME_SKILL_LINKS) {
      const skillKey = link.skillId as string;
      const result = this.computeEligibility(link, snapshot);
      const reason = result.ok ? null : this.firstReason(result);
      const notified = this.lastNotifiedReason.has(skillKey);
      const previous = this.lastNotifiedReason.get(skillKey) ?? null;
      if (notified && previous === reason) continue;
      this.lastNotifiedReason.set(skillKey, reason);
      const change: TomeEligibilityChange = {
        skillId: link.skillId,
        tomeItemId: link.tomeItemId,
        ok: result.ok,
        reason,
      };
      gameBus.emit('SPELL_TOME_ELIGIBILITY_CHANGED', {
        skillId: skillKey,
        ok: result.ok,
        reason,
      });
      for (const listener of this.changeListeners) {
        try { listener(change); } catch { /* a listener must not break the sync */ }
      }
    }
  }

  /** Live eligibility for a skill. Ungated skills (no tome link) are always castable. */
  getEligibility(skillId: SkillId): TomeEligibilityResult {
    const link = linkForSkillId(skillId as string);
    if (!link) return { ok: true, failures: [] };
    return this.computeEligibility(link, this.deps.getPlayerSnapshot());
  }

  /** True when the skill may be cast right now (held tome + requirements met, or not tome-gated). */
  isUnlocked(skillId: SkillId): boolean {
    return this.getEligibility(skillId).ok;
  }

  /** Human reason the skill cannot be cast, or null when it can. */
  blockedReason(skillId: SkillId): string | null {
    const result = this.getEligibility(skillId);
    return result.ok ? null : this.firstReason(result);
  }

  /**
   * Locked reason for a tome ITEM id, for hotbar labels. Null when the item
   * teaches no tome-gated skill or its skill is castable.
   */
  lockedReasonForItem(itemId: string): string | null {
    const link = linkForTomeItemId(itemId);
    if (!link) return null;
    return this.blockedReason(link.skillId);
  }

  /** The held tome's progression state for a skill, or null when no such tome is held. */
  getTomeState(skillId: SkillId): TomeInstanceState | null {
    return this.heldBySkill.get(skillId as string)?.state ?? null;
  }

  /** The tome link for a skill, or null when the skill is not tome-gated. */
  getLink(skillId: SkillId): TomeSkillLink | null {
    return linkForSkillId(skillId as string);
  }

  /**
   * Bend a resolved build by the held tome's rank + upgrades.
   *
   * Identity for ungated skills, unheld tomes, and wrong-skill state (the
   * eligibility gate refuses those casts anyway — modifiers must never be
   * the thing that lets a wrong book through).
   */
  applyToResolved(skillId: SkillId, resolved: ResolvedSkill): ResolvedSkill {
    const link = linkForSkillId(skillId as string);
    if (!link) return resolved;
    const held = this.heldBySkill.get(skillId as string);
    if (!held || held.state.skillId !== (skillId as string)) return resolved;
    return applyTomeModifiersToResolved(resolved, held.state, link.upgradeNodes);
  }

  /** Inspect view of the held tome teaching a skill, or null when none is held. */
  inspect(skillId: SkillId): TomeInspectView | null {
    const held = this.heldBySkill.get(skillId as string);
    if (!held) return null;
    const eligibility = this.computeEligibility(held.link, this.deps.getPlayerSnapshot());
    return {
      tomeItemId: held.tomeItemId,
      instanceId: held.instanceId,
      link: held.link,
      state: held.state,
      eligibility,
      blockedReason: eligibility.ok ? null : this.firstReason(eligibility),
    };
  }

  /** Subscribe to eligibility diffs from `sync()`. Returns an unsubscribe function. */
  onEligibilityChanged(callback: (change: TomeEligibilityChange) => void): () => void {
    this.changeListeners.add(callback);
    return () => { this.changeListeners.delete(callback); };
  }

  /** Tear down subscriptions. A disposed bridge answers from its last sync and never notifies again. */
  dispose(): void {
    this.disposed = true;
    this.unsubscribeInspect?.();
    this.unsubscribeInspect = null;
    this.changeListeners.clear();
  }

  private computeEligibility(link: TomeSkillLink, snapshot: TomePlayerSnapshot): TomeEligibilityResult {
    const held = this.heldBySkill.get(link.skillId as string);
    return evaluateTomeEligibility(link.requirement, held?.state ?? null, snapshot);
  }

  private firstReason(result: TomeEligibilityResult): string {
    const first = result.failures[0];
    if (!first) return FALLBACK_REASON;
    return describeTomeEligibilityFailure(first);
  }
}
