import { describe, expect, it } from 'vitest';
import { EASTER_EGGS, EASTER_EGG_COUNT, eggInNightWindow } from '../../packages/shared-contracts/src/gameplay/easterEggs';
import { EasterEggClaimService, type EggClaimPorts } from '../../server/src/gameplay/EasterEggClaimService';

function fakePorts(hour: number) {
  const claimed = new Set<string>();
  const buffs = new Set<string>();
  const ports: EggClaimPorts = {
    now: () => hour * 3600 * 1000,
    claim: (accountId, eggId) => {
      const k = `${accountId}:${eggId}`;
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
    releaseClaim: (accountId, eggId) => { claimed.delete(`${accountId}:${eggId}`); },
    grantReward: () => true,
    applyBuff: (accountId, buffId) => { buffs.add(`${accountId}:${buffId}`); return true; },
  };
  return { ports, claimed, buffs };
}

describe('Easter eggs (E25)', () => {
  it('ships ten eggs with DE/EN text and unique ids', () => {
    expect(EASTER_EGG_COUNT).toBe(10);
    const ids = new Set(EASTER_EGGS.map((e) => e.id));
    expect(ids.size).toBe(10);
    for (const e of EASTER_EGGS) {
      expect(e.textDe.length).toBeGreaterThan(0);
      expect(e.textEn.length).toBeGreaterThan(0);
      expect(e.position).toHaveLength(3);
      expect(e.trigger).toBeTruthy();
    }
  });

  it('grants once and rejects a second claim', () => {
    const { ports, claimed } = fakePorts(12); // noon, no night window needed
    const svc = new EasterEggClaimService(ports);
    const first = svc.claim('p1', 'egg_sunwell_stone');
    expect(first.ok).toBe(true);
    expect(first.grantedGold).toBe(25);
    const second = svc.claim('p1', 'egg_sunwell_stone');
    expect(second.ok).toBe(false);
    expect(second.reason).toBe('already_claimed');
    expect(claimed.size).toBe(1);
  });

  it('rejects night-window eggs outside their window and allows inside', () => {
    const nightEgg = EASTER_EGGS.find((e) => e.id === 'egg_midnight_penner')!;
    expect(nightEgg.nightWindow).toBeDefined();
    // 00:10 -> inside 00:00-00:20
    const inside = new EasterEggClaimService(fakePorts(0.166).ports);
    expect(inside.claim('p1', nightEgg.id).ok).toBe(true);
    // 12:00 -> outside
    const outside = new EasterEggClaimService(fakePorts(12).ports);
    const r = outside.claim('p2', nightEgg.id);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('night_window');
  });

  it('night window helper handles overnight wraps', () => {
    expect(eggInNightWindow({ ...EASTER_EGGS[0]!, nightWindow: { startHour: 22, endHour: 2 } }, 23)).toBe(true);
    expect(eggInNightWindow({ ...EASTER_EGGS[0]!, nightWindow: { startHour: 22, endHour: 2 } }, 1)).toBe(true);
    expect(eggInNightWindow({ ...EASTER_EGGS[0]!, nightWindow: { startHour: 22, endHour: 2 } }, 12)).toBe(false);
  });

  it('rejects an unknown egg id', () => {
    const svc = new EasterEggClaimService(fakePorts(12).ports);
    expect(svc.claim('p1', 'nope').reason).toBe('missing_egg');
  });
});
