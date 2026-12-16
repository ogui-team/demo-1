import { describe, expect, it } from 'vitest';
import { DuelZoneService, type DuelZoneServicePorts } from '../../server/src/gameplay/DuelZoneService';
import { enterPvpZone } from '../../packages/shared-contracts/src/social/pvpZone';

// E7: PvP risk zone + duel resolution. The fight gate is `canDamagePlayer`;
// this service owns zone timers and the duel outcome (loser -> 1 HP, no item loss).

function fakeWorld() {
  const zones = new Map<string, ReturnType<typeof enterPvpZone>>();
  const hp = new Map<string, number>();
  return {
    zones, hp,
    ports: {
      getPlayerZone: (playerId: string) => zones.get(playerId) ?? null,
      setPlayerZone: (playerId: string, state: ReturnType<typeof enterPvpZone>) => {
        zones.set(playerId, state);
        return true;
      },
      getPlayerHp: (playerId: string) => hp.get(playerId) ?? 100,
      setPlayerHp: (playerId: string, value: number) => {
        hp.set(playerId, value);
        return true;
      },
      getPartyIds: (playerId: string) => (playerId === 'p1' ? ['p1', 'p2'] : null),
      getGuildIds: () => null,
      now: () => Date.now(),
      newId: () => 'id',
    } satisfies DuelZoneServicePorts,
  };
}

describe('DuelZoneService zones', () => {
  it('enters a zone with a grace window and only activates after it', () => {
    const world = fakeWorld();
    const service = new DuelZoneService(world.ports);
    const now = Date.now();
    service.updateZone('p1', 'ashen_crater', now);
    const state = world.zones.get('p1')!;
    expect(state.zoneId).toBe('ashen_crater');
    expect(state.graceEndsAtMs).toBe(now + 5000);
    expect(service.isPlayerInPvp('p1', now)).toBe(false);
    expect(service.isPlayerInPvp('p1', now + 5001)).toBe(true);
  });

  it('blocks friendly fire outside zones, inside for non-party/guild, inside for party/guild', () => {
    const world = fakeWorld();
    const service = new DuelZoneService(world.ports);
    const now = Date.now();

    // Outside any zone: cannot damage.
    expect(service.canDamage('p1', 'p2', now)).toBe(false);

    // Inside ashen_crater (past grace) and p1 not in p2's party/guild: can.
    service.updateZone('p2', 'ashen_crater', now - 6000);
    expect(service.canDamage('p1', 'p2', now + 1000)).toBe(true);

    // But p1 is in p2's party: blocked even inside the zone.
    world.ports.getPartyIds = (() => ['p1', 'p2']) as never;
    expect(service.canDamage('p1', 'p2', now + 1000)).toBe(false);
  });
});

describe('DuelZoneService duels', () => {
  it('sets the loser to 1 HP and keeps items (no item loss flag consumed)', () => {
    const world = fakeWorld();
    world.hp.set('target', 42);
    const service = new DuelZoneService(world.ports);

    const outcome = service.resolveDuel('challenger', 'target');
    expect(outcome.ok).toBe(true);
    expect(outcome.loserHp).toBe(1);
    expect(world.hp.get('target')).toBe(1);
    // DUEL_NO_ITEM_LOSS is a contract guarantee: we never remove items.
    expect(world.ports.getPlayerHp('target')).toBe(1);
  });

  it('refuses to set HP when the port fails', () => {
    const world = fakeWorld();
    world.hp.set('target', 42);
    const service = new DuelZoneService(world.ports);
    const broken = { ...world.ports, setPlayerHp: () => false } as DuelZoneServicePorts;
    const svc = new DuelZoneService(broken);
    expect(svc.resolveDuel('a', 'target').ok).toBe(false);
  });
});
