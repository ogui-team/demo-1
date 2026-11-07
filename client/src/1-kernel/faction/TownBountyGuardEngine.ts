// File: client/src/1-kernel/faction/TownBountyGuardEngine.ts
// Phase 3 & 4 — Crime & Bounty / Town Guard System.
//
// Tracks player criminality (bounty value, HostileGuard GameplayTag), Guard
// Arrest mechanics, Bounty Board listings, and regional faction reputation.
//
// Pure data; no DOM, no UI. All bounty values and reputation are deterministic.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type CrimeType = 'theft' | 'assault' | 'murder' | 'trespass' | 'smuggling';

export interface CrimeRecord {
  readonly crimeId: string;
  readonly type: CrimeType;
  readonly victimId: string | null;
  readonly bountyValue: number;
  readonly committedAt: number;
  readonly regionId: string;
  readonly witnessed: boolean;
}

export interface BountyBoardEntry {
  readonly criminalId: string;
  readonly bountyValue: number;
  readonly crimes: ReadonlyArray<CrimeType>;
  readonly lastSeenRegion: string;
  readonly lastSeenAt: number;
  readonly wantedDeadOrAlive: boolean;
}

export interface FactionReputation {
  readonly regionId: string;
  readonly standing: number; // -100..100
}

export interface GuardArrestResult {
  readonly ok: boolean;
  readonly criminalId: string;
  readonly bountyCollected: number;
  readonly reason?: string;
}

export interface TownBountyGuardOptions {
  /** Bounty multiplier per crime type. */
  readonly bountyMultipliers?: Partial<Record<CrimeType, number>>;
  /** Reputation loss per crime. Default 10. */
  readonly reputationLossPerCrime?: number;
  /** Bounty decay per second (bounty reduces over time if uncaught). Default 0. */
  readonly bountyDecayPerSecond?: number;
  /** Guard arrest range in world units. Default 8. */
  readonly guardArrestRange?: number;
}

const DEFAULT_OPTIONS: Required<TownBountyGuardOptions> = {
  bountyMultipliers: { theft: 1, assault: 3, murder: 10, trespass: 0.5, smuggling: 5 },
  reputationLossPerCrime: 10,
  bountyDecayPerSecond: 0,
  guardArrestRange: 8,
};

export interface CriminalProfile {
  readonly playerId: string;
  readonly bountyValue: number;
  readonly crimes: ReadonlyArray<CrimeRecord>;
  readonly isHostile: boolean; // HostileGuard tag active
  readonly hostileUntilMs: number;
}

export interface RegionRep {
  readonly regionId: string;
  readonly standing: number;
}

export class TownBountyGuardEngine {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<TownBountyGuardOptions>;
  private readonly criminals = new Map<string, { bountyValue: number; crimes: CrimeRecord[]; hostileUntilMs: number }>();
  private readonly regionRep = new Map<string, number>(); // regionId -> standing
  private readonly bountyBoard = new Map<string, BountyBoardEntry>(); // criminalId -> entry
  private crimeCounter = 0;

  constructor(tagSystem: GameplayTagSystem, options: Partial<TownBountyGuardOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.tagSystem = tagSystem;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...DEFAULT_OPTIONS, ...options };
  }

  /** Subscribe to crime/guard events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a crime/guard event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a region with default reputation. */
  registerRegion(regionId: string, initialStanding = 0): void {
    this.regionRep.set(regionId, Math.max(-100, Math.min(100, initialStanding)));
  }

  /** Get reputation for a region. */
  getReputation(regionId: string): number {
    return this.regionRep.get(regionId) ?? 0;
  }

  /** Set reputation for a region. */
  setReputation(regionId: string, standing: number): void {
    this.regionRep.set(regionId, Math.max(-100, Math.min(100, standing)));
  }

  /** Modify reputation by delta. */
  modifyReputation(regionId: string, delta: number): number {
    const cur = this.getReputation(regionId);
    const next = Math.max(-100, Math.min(100, cur + delta));
    this.regionRep.set(regionId, next);
    return next;
  }

  /** All regions tracked. */
  get regions(): ReadonlyArray<string> {
    return [...this.regionRep.keys()];
  }

  /** All bounty board entries (sorted by bounty desc). */
  get bountyBoardEntries(): ReadonlyArray<BountyBoardEntry> {
    return [...this.bountyBoard.values()].sort((a, b) => b.bountyValue - a.bountyValue);
  }

  /** Get criminal profile by player id. */
  getCriminalProfile(playerId: string): CriminalProfile | null {
    const c = this.criminals.get(playerId);
    if (!c) return null;
    return {
      playerId,
      bountyValue: c.bountyValue,
      crimes: [...c.crimes],
      isHostile: c.hostileUntilMs > 0,
      hostileUntilMs: c.hostileUntilMs,
    };
  }

  /** Whether a player is currently hostile to guards. */
  isHostile(playerId: string): boolean {
    const c = this.criminals.get(playerId);
    return !!c && c.hostileUntilMs > 0;
  }

  /** Commit a crime. Returns the crime record and bounty added. */
  commitCrime(
    playerId: string,
    type: CrimeType,
    regionId: string,
    nowMs: number,
    victimId: string | null = null,
    witnessed = true,
  ): { readonly crime: CrimeRecord; readonly bountyAdded: number; readonly totalBounty: number } {
    const base = this.opts.bountyMultipliers[type] ?? 1;
    const bountyAdded = Math.floor(base * 100); // base bounty units
    const crime: CrimeRecord = {
      crimeId: `crime_${this.crimeCounter++}`,
      type,
      victimId,
      bountyValue: bountyAdded,
      committedAt: nowMs,
      regionId,
      witnessed,
    };

    let c = this.criminals.get(playerId);
    if (!c) {
      c = { bountyValue: 0, crimes: [], hostileUntilMs: 0 };
      this.criminals.set(playerId, c);
    }
    c.bountyValue += bountyAdded;
    c.crimes.push(crime);

    // Witnessed crimes flag the player hostile for a window.
    const hostileWindowMs = witnessed ? 60000 : 0; // 1 minute hostile
    c.hostileUntilMs = nowMs + hostileWindowMs;

    // Reputation loss in region.
    this.modifyReputation(regionId, -this.opts.reputationLossPerCrime);

    // Update bounty board.
    this.updateBountyBoard(playerId, nowMs);

    // Apply HostileGuard tag if witnessed.
    if (witnessed) {
      this.tagSystem.addTags(['HostileGuard']);
    }

    this.emit('crime_committed', {
      playerId,
      crimeId: crime.crimeId,
      type,
      bountyValue: bountyAdded,
      totalBounty: c.bountyValue,
      regionId,
      witnessed,
      at: nowMs,
    });

    return { crime, bountyAdded, totalBounty: c.bountyValue };
  }

  /** Guard arrests a criminal. Collects bounty, clears hostility temporarily. */
  arrestCriminal(guardId: string, criminalId: string, nowMs: number): GuardArrestResult {
    const c = this.criminals.get(criminalId);
    if (!c) return { ok: false, criminalId, bountyCollected: 0, reason: 'no_criminal_record' };
    if (!c.hostileUntilMs || nowMs > c.hostileUntilMs) {
      return { ok: false, criminalId, bountyCollected: 0, reason: 'not_hostile' };
    }

    const bountyCollected = c.bountyValue;
    c.bountyValue = 0;
    c.hostileUntilMs = 0;
    c.crimes = [];

    // Remove from bounty board.
    this.bountyBoard.delete(criminalId);

    // Reputation gain for guard's region (guard regions tracked separately? use neutral).
    this.tagSystem.removeTags(['HostileGuard']);

    this.emit('criminal_arrested', { guardId, criminalId, bountyCollected, at: nowMs });
    return { ok: true, criminalId, bountyCollected };
  }

  /** Pay off bounty (player clears their own criminal record). */
  payBounty(playerId: string, amount: number, nowMs: number): { readonly ok: boolean; readonly remainder: number } {
    const c = this.criminals.get(playerId);
    if (!c) return { ok: false, remainder: 0 };
    const toPay = Math.min(amount, c.bountyValue);
    c.bountyValue -= toPay;
    if (c.bountyValue <= 0) {
      c.hostileUntilMs = 0;
      c.crimes = [];
      this.bountyBoard.delete(playerId);
      this.tagSystem.removeTags(['HostileGuard']);
    }
    this.updateBountyBoard(playerId, nowMs);
    return { ok: true, remainder: c.bountyValue };
  }

  /** Decay bounties over time. Call periodically. */
  decayBounties(nowMs: number): ReadonlyArray<{ readonly playerId: string; readonly bountyValue: number }> {
    const decayed: Array<{ playerId: string; bountyValue: number }> = [];
    const decayPerMs = this.opts.bountyDecayPerSecond / 1000;
    for (const [playerId, c] of this.criminals) {
      if (c.bountyValue <= 0) continue;
      c.bountyValue = Math.max(0, c.bountyValue - decayPerMs);
      if (c.bountyValue <= 0 && c.hostileUntilMs <= nowMs) {
        c.hostileUntilMs = 0;
        c.crimes = [];
        this.bountyBoard.delete(playerId);
        this.tagSystem.removeTags(['HostileGuard']);
      }
      this.updateBountyBoard(playerId, nowMs);
      decayed.push({ playerId, bountyValue: c.bountyValue });
    }
    return decayed;
  }

  /** Check whether a player can be arrested by a guard at range. */
  canArrest(guardId: string, criminalId: string, distance: number, nowMs: number): boolean {
    const c = this.criminals.get(criminalId);
    if (!c) return false;
    if (!c.hostileUntilMs || nowMs > c.hostileUntilMs) return false;
    return distance <= this.opts.guardArrestRange;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private updateBountyBoard(playerId: string, nowMs: number): void {
    const c = this.criminals.get(playerId);
    if (!c || c.bountyValue <= 0) {
      this.bountyBoard.delete(playerId);
      return;
    }
    const lastCrime = c.crimes[c.crimes.length - 1];
    this.bountyBoard.set(playerId, {
      criminalId: playerId,
      bountyValue: c.bountyValue,
      crimes: [...c.crimes.map((cr) => cr.type)],
      lastSeenRegion: lastCrime?.regionId ?? '',
      lastSeenAt: lastCrime?.committedAt ?? nowMs,
      wantedDeadOrAlive: c.bountyValue >= 500,
    });
  }

  /** Number of criminals tracked. */
  get criminalCount(): number {
    return this.criminals.size;
  }

  /** Number of active bounty board entries. */
  get bountyCount(): number {
    return this.bountyBoard.size;
  }

  /** Total bounty across all criminals. */
  get totalBountyValue(): number {
    let total = 0;
    for (const c of this.criminals.values()) total += c.bountyValue;
    return total;
  }
}
