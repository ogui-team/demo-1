import { describe, expect, it } from 'vitest';
import { GmCommandService, type GmCommandPorts, type GmRole } from '../../server/src/admin/GmCommandService';

function fakeWorld(role: GmRole | null) {
  const audit: Array<{ actorId: string; action: string; detail: string }> = [];
  return {
    audit,
    ports: {
      getRole: () => role,
      logAudit: (e: { actorId: string; action: string; detail: string }) => audit.push(e),
      teleportPlayer: () => true,
      spawnMob: () => true,
      setWeather: () => true,
      setTimeOfDay: () => true,
      banner: () => true,
      now: () => Date.now(),
      newId: () => 'id',
    } satisfies GmCommandPorts,
  };
}

describe('GmCommandService', () => {
  it('rejects non-GM callers', () => {
    const w = fakeWorld(null);
    const svc = new GmCommandService(w.ports);
    expect(svc.teleport('u1', 'p1', 0, 0, 0).reason).toBe('not_gm');
    expect(svc.spawnMob('u1', 'pack_elite', 0, 0, 0).reason).toBe('not_gm');
  });

  it('teleports a GM within bounds and logs the audit row', () => {
    const w = fakeWorld('gm');
    const svc = new GmCommandService(w.ports);
    expect(svc.teleport('u1', 'p1', 100, 200, 300).ok).toBe(true);
    expect(w.audit).toHaveLength(1);
    expect(w.audit[0]!.action).toBe('gm_teleport');
  });

  it('refuses out-of-bounds coordinates', () => {
    const w = fakeWorld('admin');
    const svc = new GmCommandService(w.ports);
    expect(svc.teleport('u1', 'p1', 99999, 0, 0).reason).toBe('out_of_bounds');
    expect(svc.spawnMob('u1', 'pack_elite', 0, 0, -99999).reason).toBe('out_of_bounds');
  });

  it('validates time wrapping and rejects invalid hours', () => {
    const w = fakeWorld('gm');
    const svc = new GmCommandService(w.ports);
    expect(svc.setTimeOfDay('u1', 25).ok).toBe(true);
    expect(svc.setTimeOfDay('u1', Number.NaN).reason).toBe('invalid_hours');
  });

  it('requires a non-empty banner', () => {
    const w = fakeWorld('gm');
    const svc = new GmCommandService(w.ports);
    expect(svc.serverBanner('u1', '   ').reason).toBe('empty_banner');
    expect(svc.serverBanner('u1', 'Fire!').ok).toBe(true);
  });
});
