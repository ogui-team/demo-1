/**
 * GM/admin command service (E10) — role-gated, server-validated, audited.
 *
 * Nothing here trusts a client flag: the caller supplies a verified role, and
 * every mutation writes an audit row through the injected ports. Teleport and
 * spawn are validated against the 10x10 km bounds before they execute.
 */

import { isValidFaction, MAX_FACTION_REPUTATION } from '@shared/contracts';

export type GmRole = 'admin' | 'gm';

export const GM_ROLES: readonly GmRole[] = ['admin', 'gm'];
export const WORLD_MIN_X = -5000;
export const WORLD_MAX_X = 5000;
export const WORLD_MIN_Z = -5000;
export const WORLD_MAX_Z = 5000;

export interface GmCommandPorts {
  getRole: (accountId: string) => GmRole | null;
  logAudit: (entry: { actorId: string; action: string; targetId?: string; detail: string; at: number }) => void;
  teleportPlayer: (playerId: string, x: number, y: number, z: number) => boolean;
  spawnMob: (archetypeId: string, x: number, y: number, z: number) => boolean;
  setWeather: (weather: string) => boolean;
  setTimeOfDay: (hours: number) => boolean;
  banner: (text: string) => boolean;
  now: () => number;
  newId: () => string;
}

export interface GmResult {
  readonly ok: boolean;
  readonly reason?: string;
}

export class GmCommandService {
  constructor(private readonly ports: GmCommandPorts) {}

  private requireRole(accountId: string): GmRole | null {
    return this.ports.getRole(accountId);
  }

  teleport(accountId: string, playerId: string, x: number, y: number, z: number): GmResult {
    if (!this.requireRole(accountId)) return { ok: false, reason: 'not_gm' };
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return { ok: false, reason: 'invalid_coords' };
    if (x < WORLD_MIN_X || x > WORLD_MAX_X || z < WORLD_MIN_Z || z > WORLD_MAX_Z || y < -500 || y > 5000) {
      return { ok: false, reason: 'out_of_bounds' };
    }
    if (!this.ports.teleportPlayer(playerId, x, y, z)) return { ok: false, reason: 'teleport_failed' };
    this.ports.logAudit({ actorId: accountId, action: 'gm_teleport', targetId: playerId, detail: `${x},${y},${z}`, at: this.ports.now() });
    return { ok: true };
  }

  spawnMob(accountId: string, archetypeId: string, x: number, y: number, z: number): GmResult {
    if (!this.requireRole(accountId)) return { ok: false, reason: 'not_gm' };
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return { ok: false, reason: 'invalid_coords' };
    if (x < WORLD_MIN_X || x > WORLD_MAX_X || z < WORLD_MIN_Z || z > WORLD_MAX_Z) return { ok: false, reason: 'out_of_bounds' };
    if (!this.ports.spawnMob(archetypeId, x, y, z)) return { ok: false, reason: 'spawn_failed' };
    this.ports.logAudit({ actorId: accountId, action: 'gm_spawn_mob', targetId: archetypeId, detail: `${x},${y},${z}`, at: this.ports.now() });
    return { ok: true };
  }

  setWeather(accountId: string, weather: string): GmResult {
    if (!this.requireRole(accountId)) return { ok: false, reason: 'not_gm' };
    if (!this.ports.setWeather(weather)) return { ok: false, reason: 'weather_failed' };
    this.ports.logAudit({ actorId: accountId, action: 'gm_set_weather', targetId: weather, detail: '', at: this.ports.now() });
    return { ok: true };
  }

  setTimeOfDay(accountId: string, hours: number): GmResult {
    if (!this.requireRole(accountId)) return { ok: false, reason: 'not_gm' };
    if (!Number.isFinite(hours)) return { ok: false, reason: 'invalid_hours' };
    if (!this.ports.setTimeOfDay(((hours % 24) + 24) % 24)) return { ok: false, reason: 'time_failed' };
    this.ports.logAudit({ actorId: accountId, action: 'gm_set_time', targetId: String(hours), detail: '', at: this.ports.now() });
    return { ok: true };
  }

  serverBanner(accountId: string, text: string): GmResult {
    if (!this.requireRole(accountId)) return { ok: false, reason: 'not_gm' };
    if (!text.trim()) return { ok: false, reason: 'empty_banner' };
    if (!this.ports.banner(text)) return { ok: false, reason: 'banner_failed' };
    this.ports.logAudit({ actorId: accountId, action: 'gm_banner', detail: text, at: this.ports.now() });
    return { ok: true };
  }

  // Kept for completeness of the E10 surface; not used by any command today.
  isRole(role: GmRole | null): role is GmRole {
    return role !== null && GM_ROLES.includes(role);
  }

  /** The four-faction sanity anchor: factions referenced by GM/legacy code stay valid. */
  static validFaction(id: string): boolean {
    return isValidFaction(id);
  }

  static maxReputation(): number {
    return MAX_FACTION_REPUTATION;
  }
}
