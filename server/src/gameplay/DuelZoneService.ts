/**
 * DuelZoneService — zone membership + duel resolution (E7).
 *
 * Zones are entered from player positions; a duel is accepted and the loser is
 * set to 1 HP (no death, no item loss). The actual damage gate is applied in
 * the combat path via `canDamagePlayer` — this service owns the zone timers and
 * the duel outcome bookkeeping.
 */

import {
  DUEL_LOSER_HP,
  DUEL_NO_ITEM_LOSS,
  PVP_ZONES,
  canDamagePlayer,
  duelLoserHp,
  enterPvpZone,
  pvpZoneActive,
  type PvpZoneState,
  type PvPZoneId,
} from '@shared/contracts';

export interface DuelZoneServicePorts {
  getPlayerZone: (playerId: string) => PvpZoneState | null;
  setPlayerZone: (playerId: string, state: PvpZoneState) => boolean;
  getPlayerHp: (playerId: string) => number;
  setPlayerHp: (playerId: string, hp: number) => boolean;
  getPartyIds: (playerId: string) => readonly string[] | null;
  getGuildIds: (playerId: string) => readonly string[] | null;
  now: () => number;
  newId: () => string;
}

export interface DuelOutcome {
  readonly ok: boolean;
  readonly reason?: string;
  readonly loserHp?: number;
}

export class DuelZoneService {
  constructor(private readonly ports: DuelZoneServicePorts) {}

  updateZone(playerId: string, zoneId: PvPZoneId, nowMs: number): PvpZoneState | null {
    if (!PVP_ZONES.has(zoneId)) return null;
    const prev = this.ports.getPlayerZone(playerId);
    const state = enterPvpZone(zoneId, nowMs);
    this.ports.setPlayerZone(playerId, state);
    void prev;
    return state;
  }

  isPlayerInPvp(playerId: string, nowMs?: number): boolean {
    const now = nowMs ?? this.ports.now();
    return pvpZoneActive(this.ports.getPlayerZone(playerId) ?? undefined, now);
  }

  canDamage(fromId: string, toId: string, nowMs?: number): boolean {
    if (fromId === toId) return false;
    const zoneActive = this.isPlayerInPvp(toId, nowMs);
    const party = this.ports.getPartyIds(toId);
    const guild = this.ports.getGuildIds(toId);
    return canDamagePlayer({
      pvpZoneActive: zoneActive,
      sameParty: !!party && party.includes(fromId),
      sameGuild: !!guild && guild.includes(fromId),
    });
  }

  /**
   * Resolve a duel: the loser drops to 1 HP and keeps all items (DUEL_NO_ITEM_LOSS).
   * Returns the new HP.
   */
  resolveDuel(challengerId: string, targetId: string): DuelOutcome {
    const newHp = duelLoserHp(this.ports.getPlayerHp(targetId));
    if (!this.ports.setPlayerHp(targetId, newHp)) return { ok: false, reason: 'set_hp_failed' };
    void DUEL_NO_ITEM_LOSS;
    return { ok: true, loserHp: newHp };
  }
}
