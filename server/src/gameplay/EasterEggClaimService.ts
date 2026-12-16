import { EASTER_EGGS, EASTER_EGG_BY_ID, eggInNightWindow, type EasterEgg } from '@shared/contracts';

export interface EggClaimPorts {
  readonly now: () => number;
  /** Atomically marks the account/egg as claimed; true only once. */
  claim: (accountId: string, eggId: string) => boolean;
  /** Releases a claim (only on a failed reward, so a retry is possible). */
  releaseClaim?: (accountId: string, eggId: string) => void;
  /** Grants the reward (gold/item) once; the caller persists it. */
  grantReward: (accountId: string, egg: EasterEgg) => boolean;
  /** Applies the egg's buff if present, respecting a cooldown. */
  applyBuff: (accountId: string, buffId: string, seconds: number) => boolean;
}

export interface ClaimResult {
  readonly ok: boolean;
  readonly reason?: 'already_claimed' | 'night_window' | 'missing_egg' | 'reward_failed';
  readonly grantedGold?: number;
}

/**
 * One-time-per-account egg claims. The claim is atomic: a second click for the
 * same account/egg is rejected, so an egg can never pay twice. Night-window
 * eggs are gated on the server clock, and buffs are subject to the port's cooldown.
 */
export class EasterEggClaimService {
  constructor(private readonly ports: EggClaimPorts) {}

  claim(accountId: string, eggId: string): ClaimResult {
    const egg = EASTER_EGG_BY_ID.get(eggId);
    if (!egg) return { ok: false, reason: 'missing_egg' };

    if (egg.nightWindow && !eggInNightWindow(egg, (this.ports.now() / 3600000) % 24)) {
      return { ok: false, reason: 'night_window' };
    }

    if (!this.ports.claim(accountId, eggId)) return { ok: false, reason: 'already_claimed' };

    if (!this.ports.grantReward(accountId, egg)) {
      // Release the claim so a transient reward failure can be retried.
      this.ports.releaseClaim?.(accountId, eggId);
      return { ok: false, reason: 'reward_failed' };
    }

    if (egg.buff && !this.ports.applyBuff(accountId, egg.buff.id, egg.buff.seconds)) {
      // Non-fatal: the gold/item reward stands; the buff is a bonus.
    }

    return { ok: true, grantedGold: egg.rewardGold };
  }
}

export const EASTER_EGG_COUNT = EASTER_EGGS.length;
