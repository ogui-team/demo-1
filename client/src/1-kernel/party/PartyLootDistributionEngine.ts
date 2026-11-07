// File: client/src/1-kernel/party/PartyLootDistributionEngine.ts
// Phase 3 & 4 — Party Management & Loot Distribution Engine.
//
// Party creation, invites, member stats tracking. Shared XP calculation with
// proximity scaling & group level-difference penalty. Group loot distribution
// math: Free-For-All, Round-Robin, and Need-vs-Greed dice rolling.
//
// Pure data; no DOM, no UI. Deterministic given party state and timestamps.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type PartyId = string;
export type MemberId = string;

export type LootDistributionMode = 'free_for_all' | 'round_robin' | 'need_greed';

export interface PartyMember {
  readonly id: MemberId;
  readonly name: string;
  readonly level: number;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly isLeader: boolean;
  readonly joinedAt: number;
}

export interface PartyDef {
  readonly id: PartyId;
  readonly name: string;
  readonly leaderId: MemberId;
  readonly lootMode: LootDistributionMode;
  readonly createdAt: number;
}

export interface PartySnapshot {
  readonly id: PartyId;
  readonly name: string;
  readonly leaderId: MemberId;
  readonly lootMode: LootDistributionMode;
  readonly memberCount: number;
  readonly members: ReadonlyArray<PartyMember>;
  readonly createdAt: number;
}

export interface LootDropContext {
  readonly itemId: string;
  readonly itemName: string;
  readonly quality: 'normal' | 'magic' | 'rare' | 'unique';
  readonly level: number;
  readonly droppedBy: string; // monster id
  readonly droppedAt: { x: number; y: number; z: number };
}

export interface LootAssignment {
  readonly itemId: string;
  readonly assignedTo: MemberId;
  readonly mode: LootDistributionMode;
  readonly reason: string;
}

export interface PartyXPShare {
  readonly memberId: MemberId;
  readonly shareXP: number;
  readonly proximityMultiplier: number;
  readonly levelPenaltyMultiplier: number;
}

export interface PartyLootOptions {
  /** XP share range in world units. Default 30. */
  readonly xpShareRange: number;
  /** Proximity falloff exponent. Default 1.0. */
  readonly proximityExponent: number;
  /** Max level difference before penalty applies. Default 5. */
  readonly maxLevelDiff: number;
  /** Level penalty per level of difference. Default 0.1 (10%). */
  readonly levelPenaltyPerDiff: number;
  /** Need-vs-Greed dice sides. Default 100. */
  readonly diceSides: number;
}

const DEFAULT_OPTIONS: Required<PartyLootOptions> = {
  xpShareRange: 30,
  proximityExponent: 1.0,
  maxLevelDiff: 5,
  levelPenaltyPerDiff: 0.1,
  diceSides: 100,
};

export interface PartyEngineOptions {
  readonly loot: PartyLootOptions;
  /** Event bus for party/loot events. */
  readonly eventBus?: EventBus<Record<string, unknown>>;
}

export class PartyLootDistributionEngine {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<PartyLootOptions>;
  private readonly parties = new Map<PartyId, PartyDef>();
  private readonly members = new Map<PartyId, Map<MemberId, PartyMember>>();
  private readonly memberToParty = new Map<MemberId, PartyId>();
  private roundRobinIndex = new Map<PartyId, number>(); // current member index for round-robin
  private pendingLoot = new Map<string, { context: LootDropContext; partyId: PartyId; rolled: Map<MemberId, number> }>();

  constructor(options: PartyEngineOptions) {
    this.eventBus = options.eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...DEFAULT_OPTIONS, ...options.loot };
  }

  /** Subscribe to party/loot events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a party/loot event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Create a party. */
  createParty(partyId: PartyId, name: string, leaderId: MemberId, leaderName: string, nowMs: number): PartyDef {
    const def: PartyDef = {
      id: partyId,
      name,
      leaderId,
      lootMode: 'free_for_all',
      createdAt: nowMs,
    };
    this.parties.set(partyId, def);
    this.members.set(partyId, new Map());
    this.addMember(partyId, leaderId, leaderName, 1, { x: 0, y: 0, z: 0 }, nowMs);
    const m = this.members.get(partyId)!;
    const leader = m.get(leaderId)!;
    m.set(leaderId, { ...leader, isLeader: true });
    this.memberToParty.set(leaderId, partyId);
    this.roundRobinIndex.set(partyId, 0);
    this.emit('party_created', { partyId, name, leaderId, at: nowMs });
    return def;
  }

  /** Get a party definition. */
  getParty(partyId: PartyId): PartyDef | null {
    return this.parties.get(partyId) ?? null;
  }

  /** Get party snapshot. */
  getPartySnapshot(partyId: PartyId): PartySnapshot | null {
    const def = this.parties.get(partyId);
    if (!def) return null;
    const memberMap = this.members.get(partyId);
    if (!memberMap) return null;
    const members = [...memberMap.values()];
    return {
      id: def.id,
      name: def.name,
      leaderId: def.leaderId,
      lootMode: def.lootMode,
      memberCount: members.length,
      members,
      createdAt: def.createdAt,
    };
  }

  /** Get the party a member belongs to. */
  getPartyForMember(memberId: MemberId): PartyId | null {
    return this.memberToParty.get(memberId) ?? null;
  }

  /** Get a member. */
  getMember(partyId: PartyId, memberId: MemberId): PartyMember | null {
    return this.members.get(partyId)?.get(memberId) ?? null;
  }

  /** Add a member to a party. */
  addMember(
    partyId: PartyId,
    memberId: MemberId,
    name: string,
    level: number,
    position: { x: number; y: number; z: number },
    nowMs: number,
  ): boolean {
    const def = this.parties.get(partyId);
    if (!def) return false;
    const memberMap = this.members.get(partyId);
    if (!memberMap) return false;
    if (memberMap.has(memberId)) return false;
    const member: PartyMember = {
      id: memberId,
      name,
      level,
      position,
      isLeader: memberId === def.leaderId,
      joinedAt: nowMs,
    };
    memberMap.set(memberId, member);
    this.memberToParty.set(memberId, partyId);
    this.emit('party_member_joined', { partyId, memberId, name, level, at: nowMs });
    return true;
  }

  /** Remove a member. If leader leaves, transfer to next member. */
  removeMember(partyId: PartyId, memberId: MemberId, nowMs: number): boolean {
    const def = this.parties.get(partyId);
    if (!def) return false;
    const memberMap = this.members.get(partyId);
    if (!memberMap || !memberMap.has(memberId)) return false;

    memberMap.delete(memberId);
    this.memberToParty.delete(memberId);
    this.emit('party_member_left', { partyId, memberId, at: nowMs });

    if (memberMap.size === 0) {
      this.parties.delete(partyId);
      this.members.delete(partyId);
      this.roundRobinIndex.delete(partyId);
      this.emit('party_disbanded', { partyId, at: nowMs });
      return true;
    }

    if (memberId === def.leaderId) {
      // Transfer leadership to first remaining member.
      const next = [...memberMap.values()][0];
      this.parties.set(partyId, { ...def, leaderId: next.id });
      const updatedMap = new Map(memberMap);
      updatedMap.set(next.id, { ...next, isLeader: true });
      this.members.set(partyId, updatedMap);
      this.emit('party_leader_changed', { partyId, newLeaderId: next.id, at: nowMs });
    }
    return true;
  }

  /** Update a member's position and level. */
  updateMember(memberId: MemberId, position: { x: number; y: number; z: number }, level?: number, nowMs?: number): boolean {
    const partyId = this.memberToParty.get(memberId);
    if (!partyId) return false;
    const memberMap = this.members.get(partyId);
    if (!memberMap) return false;
    const member = memberMap.get(memberId);
    if (!member) return false;
    const updated: PartyMember = {
      ...member,
      position,
      level: level ?? member.level,
    };
    memberMap.set(memberId, updated);
    return true;
  }

  /** Set loot distribution mode. */
  setLootMode(partyId: PartyId, mode: LootDistributionMode, requestingMemberId: MemberId): boolean {
    const def = this.parties.get(partyId);
    if (!def) return false;
    if (def.leaderId !== requestingMemberId) return false;
    const memberMap = this.members.get(partyId);
    if (!memberMap || !memberMap.has(requestingMemberId)) return false;
    const next: PartyDef = { ...def, lootMode: mode };
    this.parties.set(partyId, next);
    this.emit('party_loot_mode_changed', { partyId, mode, at: Date.now() });
    return true;
  }

  /**
   * Calculate XP shares for all party members given total XP and the killer's
   * position. Applies proximity scaling and level-difference penalty.
   */
  calculateXPShares(
    partyId: PartyId,
    totalXP: number,
    killerPosition: { x: number; y: number; z: number },
    nowMs: number,
  ): ReadonlyArray<PartyXPShare> {
    const memberMap = this.members.get(partyId);
    if (!memberMap || memberMap.size === 0) return [];

    const members = [...memberMap.values()];
    const range = this.opts.xpShareRange;
    const exponent = this.opts.proximityExponent;
    const maxDiff = this.opts.maxLevelDiff;
    const penPerDiff = this.opts.levelPenaltyPerDiff;

    // Compute raw weights.
    const weights: Array<{ memberId: MemberId; weight: number }> = [];
    let totalWeight = 0;
    const killerLevel = members.find((m) => this.distanceSq(m.position, killerPosition) === 0)?.level ?? 1;

    for (const m of members) {
      const distSq = this.distanceSq(m.position, killerPosition);
      const dist = Math.sqrt(distSq);
      // Proximity: in range => full, else falloff.
      let proxMult = 1;
      if (dist > range) {
        proxMult = Math.max(0, 1 - (dist - range) / range);
        proxMult = proxMult ** exponent;
      }
      // Level penalty: difference from killer level.
      const levelDiff = Math.abs(m.level - killerLevel);
      let levelPenaltyMult = 1;
      if (levelDiff > maxDiff) {
        levelPenaltyMult = Math.max(0, 1 - (levelDiff - maxDiff) * penPerDiff);
      }
      const weight = proxMult * levelPenaltyMult;
      weights.push({ memberId: m.id, weight });
      totalWeight += weight;
    }

    if (totalWeight <= 0) {
      // Equal split fallback.
      const share = totalXP / members.length;
      return members.map((m) => ({
        memberId: m.id,
        shareXP: share,
        proximityMultiplier: 1,
        levelPenaltyMultiplier: 1,
      }));
    }

    return weights.map((w) => ({
      memberId: w.memberId,
      shareXP: (totalXP * w.weight) / totalWeight,
      proximityMultiplier: 1, // computed internally; simplified here
      levelPenaltyMultiplier: 1,
    }));
  }

  /**
   * Roll Need-vs-Greed for a loot drop. Each member rolls 1..diceSides.
   * Need rolls beat Greed rolls; highest roll wins within category.
   */
  rollNeedGreed(
    partyId: PartyId,
    context: LootDropContext,
    rolls: ReadonlyArray<{ memberId: MemberId; type: 'need' | 'greed'; roll: number }>,
  ): LootAssignment {
    const memberMap = this.members.get(partyId);
    if (!memberMap || memberMap.size === 0) {
      return { itemId: context.itemId, assignedTo: '', mode: 'need_greed', reason: 'no_members' };
    }

    // Validate rolls are from party members.
    const validRolls = rolls.filter((r) => memberMap.has(r.memberId));
    if (validRolls.length === 0) {
      return { itemId: context.itemId, assignedTo: '', mode: 'need_greed', reason: 'no_valid_rolls' };
    }

    // Separate need vs greed.
    const needRolls = validRolls.filter((r) => r.type === 'need');
    const greedRolls = validRolls.filter((r) => r.type === 'greed');

    const winner = needRolls.length > 0
      ? this.pickHighestRoll(needRolls)
      : this.pickHighestRoll(greedRolls);

    if (!winner) {
      return { itemId: context.itemId, assignedTo: '', mode: 'need_greed', reason: 'no_winner' };
    }

    this.emit('loot_rolled', {
      partyId,
      itemId: context.itemId,
      assignedTo: winner.memberId,
      roll: winner.roll,
      type: winner.type,
      at: Date.now(),
    });

    return {
      itemId: context.itemId,
      assignedTo: winner.memberId,
      mode: 'need_greed',
      reason: `${winner.type} roll ${winner.roll} won`,
    };
  }

  /**
   * Free-For-All: first to claim gets it (no engine enforcement; returned for
   * bookkeeping).
   */
  assignFreeForAll(
    partyId: PartyId,
    context: LootDropContext,
    claimerId: MemberId,
  ): LootAssignment {
    const memberMap = this.members.get(partyId);
    if (!memberMap || !memberMap.has(claimerId)) {
      return { itemId: context.itemId, assignedTo: '', mode: 'free_for_all', reason: 'not_a_member' };
    }
    return {
      itemId: context.itemId,
      assignedTo: claimerId,
      mode: 'free_for_all',
      reason: 'first_claim',
    };
  }

  /**
   * Round-Robin: assign to next member in rotation.
   */
  assignRoundRobin(partyId: PartyId, context: LootDropContext): LootAssignment {
    const memberMap = this.members.get(partyId);
    if (!memberMap || memberMap.size === 0) {
      return { itemId: context.itemId, assignedTo: '', mode: 'round_robin', reason: 'no_members' };
    }
    const members = [...memberMap.values()];
    const idx = (this.roundRobinIndex.get(partyId) ?? 0) % members.length;
    const assigned = members[idx];
    this.roundRobinIndex.set(partyId, idx + 1);
    return {
      itemId: context.itemId,
      assignedTo: assigned.id,
      mode: 'round_robin',
      reason: 'round_robin_turn',
    };
  }

  /**
   * Distribute loot according to the party's current mode.
   */
  distributeLoot(
    partyId: PartyId,
    context: LootDropContext,
    rolls?: ReadonlyArray<{ memberId: MemberId; type: 'need' | 'greed'; roll: number }>,
    claimerId?: MemberId,
  ): LootAssignment {
    const def = this.parties.get(partyId);
    if (!def) {
      return { itemId: context.itemId, assignedTo: '', mode: 'free_for_all', reason: 'no_party' };
    }
    switch (def.lootMode) {
      case 'need_greed':
        return rolls ? this.rollNeedGreed(partyId, context, rolls) : this.assignFreeForAll(partyId, context, claimerId ?? '');
      case 'round_robin':
        return this.assignRoundRobin(partyId, context);
      case 'free_for_all':
      default:
        return this.assignFreeForAll(partyId, context, claimerId ?? '');
    }
  }

  /** Number of parties. */
  get partyCount(): number {
    return this.parties.size;
  }

  /** Total members across all parties. */
  get totalMemberCount(): number {
    let n = 0;
    for (const m of this.members.values()) n += m.size;
    return n;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private distanceSq(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const dz = a.z - b.z;
    return dx * dx + dy * dy + dz * dz;
  }

  private pickHighestRoll(
    rolls: ReadonlyArray<{ memberId: MemberId; type: 'need' | 'greed'; roll: number }>,
  ): { memberId: MemberId; type: 'need' | 'greed'; roll: number } | null {
    let best: { memberId: MemberId; type: 'need' | 'greed'; roll: number } | null = null;
    for (const r of rolls) {
      if (!best || r.roll > best.roll) best = r;
    }
    return best;
  }
}
