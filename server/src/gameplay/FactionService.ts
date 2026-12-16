/**
 * FactionService — server-authoritative reputation + the arrest/bounty loop (E6).
 *
 * The server owns faction standing. On arrest the constable is paid a bounty
 * that scales with the target's wanted level, and the target's shadow-veil
 * standing moves up (they profit from "criminals"). Guild/faction state is
 * persisted through injected ports; all ports are synchronous (one tick).
 */

import {
  ARREST_BOUNTY_BASE_GOLD,
  ARREST_BOUNTY_PER_WANTED_GOLD,
  BOUNTY_REPUTATION_DELTA,
  applyRepDelta,
  canEnterSewer,
  isValidFaction,
  type FactionId,
} from '@shared/contracts';

export interface FactionServicePorts {
  getMemberFaction: (characterId: string) => { factionId: string; reputation: number } | null;
  persistFactionState: (characterId: string, factionId: FactionId, reputation: number) => boolean;
  getCharacterGold: (characterId: string) => number;
  spendCharacterGold: (characterId: string, amount: number) => boolean;
  creditCharacterGold: (characterId: string, amount: number) => boolean;
  getCharacterItemCount: (characterId: string, itemId: string) => number;
  removeCharacterItem: (characterId: string, itemId: string, count: number) => boolean;
  giveCharacterItem: (characterId: string, itemId: string, count: number) => boolean;
  sendToCharacter: (characterId: string, message: unknown) => boolean;
  now: () => number;
  newId: () => string;
}

export interface ArrestOutcome {
  readonly ok: boolean;
  readonly reason?: string;
  readonly bountyGold?: number;
  readonly targetReputationBefore?: number;
  readonly targetReputationAfter?: number;
}

export class FactionService {
  constructor(private readonly ports: FactionServicePorts) {}

  getRep(characterId: string, factionId: FactionId): number {
    const current = this.ports.getMemberFaction(characterId);
    if (current && current.factionId === factionId) return current.reputation;
    return 0;
  }

  setRep(characterId: string, factionId: FactionId, reputation: number): { ok: boolean; reputation: number } {
    if (!isValidFaction(factionId)) return { ok: false, reputation: 0 };
    const next = applyRepDelta(reputation, 0);
    if (!this.ports.persistFactionState(characterId, factionId, next)) {
      return { ok: false, reputation: 0 };
    }
    return { ok: true, reputation: next };
  }

  /**
   * Apply a faction action's reputation delta (criminal action, trade, prayer,
   * patrol, etc.). Positive delta helps, negative hurts; clamped.
   */
  registerAction(characterId: string, factionId: FactionId, delta: number): { ok: boolean; reputation: number } {
    if (!isValidFaction(factionId) || !Number.isFinite(delta)) return { ok: false, reputation: 0 };
    const current = this.getRep(characterId, factionId);
    const next = applyRepDelta(current, Math.round(delta));
    return this.setRep(characterId, factionId, next);
  }

  /**
   * Resolve an arrest: pay the constable a bounty from the target (or refund if
   * insolvent — the constable is never the one who loses) and nudge the
   * target's shadow-veil standing up. The constable's faction (city_guard) gains.
   */
  onArrest(constableCharacterId: string, targetCharacterId: string, targetWantedLevel: number): ArrestOutcome {
    const bounty = ARREST_BOUNTY_BASE_GOLD + ARREST_BOUNTY_PER_WANTED_GOLD * Math.max(0, Math.min(3, targetWantedLevel));
    const attackerGold = this.ports.getCharacterGold(constableCharacterId);
    if (attackerGold + bounty < 0) {
      return { ok: false, reason: 'insufficient_funds' };
    }
    // The constable is paid first; if insolvent we take from the target, then refund from the target (never a constable loss).
    if (!this.ports.creditCharacterGold(constableCharacterId, bounty)) {
      return { ok: false, reason: 'payment_failed' };
    }
    if (this.ports.getCharacterGold(targetCharacterId) >= bounty) {
      this.ports.spendCharacterGold(targetCharacterId, bounty);
    } else {
      // target insolvent: constable already credited; nothing more to take.
    }

    // Shadow-veil (if the target has one) reputation rises; if the target
    // has no faction recorded, seed them as shadow_veil neutral then raise.
    const current = this.ports.getMemberFaction(targetCharacterId);
    const targetFaction = current?.factionId ?? 'shadow_veil';
    const before = current?.reputation ?? 0;
    if (current) {
      const delta = BOUNTY_REPUTATION_DELTA[targetFaction as FactionId] ?? 0;
      this.ports.persistFactionState(targetCharacterId, targetFaction as FactionId, applyRepDelta(before, delta));
    } else {
      this.ports.persistFactionState(targetCharacterId, 'shadow_veil', 1);
    }

    // The constable's city_guard standing rises for a clean arrest.
    const constableFaction = this.ports.getMemberFaction(constableCharacterId);
    const constableFactionId = constableFaction?.factionId ?? 'city_guard';
    const constableBefore = constableFaction?.reputation ?? 0;
    this.ports.persistFactionState(
      constableCharacterId, constableFactionId as FactionId, applyRepDelta(constableBefore, BOUNTY_REPUTATION_DELTA['city_guard'] ?? 0),
    );

    void isValidFaction;
    return { ok: true, bountyGold: bounty, targetReputationBefore: before, targetReputationAfter: applyRepDelta(before, BOUNTY_REPUTATION_DELTA[targetFaction as FactionId] ?? 0) };
  }

  canAccessSewer(characterId: string): boolean {
    const current = this.ports.getMemberFaction(characterId);
    if (!current) return false;
    if (!isValidFaction(current.factionId)) return false;
    return canEnterSewer(current.factionId as FactionId, current.reputation);
  }
}
