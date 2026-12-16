import { describe, expect, it } from 'vitest';
import { FactionService, type FactionServicePorts } from '../../server/src/gameplay/FactionService';
import {
  ARREST_BOUNTY_BASE_GOLD,
  ARREST_BOUNTY_PER_WANTED_GOLD,
  MAX_FACTION_REPUTATION,
  applyRepDelta,
  canEnterSewer,
  reputationRank,
} from '../../packages/shared-contracts/src/social/factions';

// E6: factions — reputation bands, arrest bounty scaling, sewer access.
// All ports are synchronous; these drive the service through fake ports.

function fakeWorld() {
  const factions = new Map<string, { factionId: string; reputation: number }>();
  const gold = new Map<string, number>();
  return {
    factions, gold,
    ports: {
      getMemberFaction: (characterId: string) => factions.get(characterId) ?? null,
      persistFactionState: (characterId: string, factionId: string, reputation: number) => {
        factions.set(characterId, { factionId, reputation });
        return true;
      },
      getCharacterGold: (characterId: string) => gold.get(characterId) ?? 0,
      spendCharacterGold: (characterId: string, amount: number) => {
        if ((gold.get(characterId) ?? 0) < amount) return false;
        gold.set(characterId, (gold.get(characterId) ?? 0) - amount);
        return true;
      },
      creditCharacterGold: (characterId: string, amount: number) => {
        gold.set(characterId, (gold.get(characterId) ?? 0) + amount);
        return true;
      },
      getCharacterItemCount: () => 0,
      removeCharacterItem: () => false,
      giveCharacterItem: () => true,
      sendToCharacter: () => true,
      now: () => Date.now(),
      newId: () => 'id',
    } satisfies FactionServicePorts,
  };
}

describe('FactionService reputation', () => {
  it('clamps reputation to [-10, 10] and derives bands', () => {
    expect(applyRepDelta(9, 5)).toBe(MAX_FACTION_REPUTATION);
    expect(applyRepDelta(-9, -5)).toBe(-MAX_FACTION_REPUTATION);
    expect(reputationRank(10)).toBe('legend');
    expect(reputationRank(4)).toBe('allied');
    expect(reputationRank(1)).toBe('friendly');
    expect(reputationRank(0)).toBe('neutral');
    expect(reputationRank(-3)).toBe('hated');
  });

  it('tracks a faction slot and persists it', () => {
    const world = fakeWorld();
    world.gold.set('p1', 100);
    const service = new FactionService(world.ports);

    const r = service.registerAction('p1', 'shadow_veil', 3);
    expect(r.ok).toBe(true);
    expect(r.reputation).toBe(3);
    expect(world.factions.get('p1')).toEqual({ factionId: 'shadow_veil', reputation: 3 });
  });

  it('sewer access requires shadow_veil/pilgrim_circle with rep >= 1', () => {
    expect(canEnterSewer('shadow_veil', 1)).toBe(true);
    expect(canEnterSewer('shadow_veil', 0)).toBe(false);
    expect(canEnterSewer('city_guard', 5)).toBe(false);
    expect(canEnterSewer('pilgrim_circle', 2)).toBe(true);

    const world = fakeWorld();
    const service = new FactionService(world.ports);
    expect(service.canAccessSewer('p1')).toBe(false);
    service.registerAction('p1', 'shadow_veil', 2);
    expect(service.canAccessSewer('p1')).toBe(true);
  });
});

describe('FactionService arrest bounty', () => {
  it('pays the constable a bounty scaling with wanted level and raises shadow-veil standing', () => {
    const world = fakeWorld();
    world.gold.set('constable', 0);
    world.gold.set('target', 500);
    world.factions.set('target', { factionId: 'shadow_veil', reputation: 2 });
    const service = new FactionService(world.ports);

    const outcome = service.onArrest('constable', 'target', 3);

    expect(outcome.ok).toBe(true);
    expect(outcome.bountyGold).toBe(ARREST_BOUNTY_BASE_GOLD + ARREST_BOUNTY_PER_WANTED_GOLD * 3);
    // constable paid
    expect(world.gold.get('constable')).toBe(outcome.bountyGold!);
    // target paid the bounty (had enough) and shadow-veil standing rose by +1
    expect(world.gold.get('target')).toBe(500 - outcome.bountyGold!);
    expect(world.factions.get('target')!.reputation).toBe(3);
  });

  it('scales bounty down for a low wanted level and seeds a target with no faction', () => {
    const world = fakeWorld();
    world.gold.set('constable', 0);
    world.gold.set('target', 0);
    const service = new FactionService(world.ports);

    const outcome = service.onArrest('constable', 'target', 1);
    expect(outcome.bountyGold).toBe(ARREST_BOUNTY_BASE_GOLD + ARREST_BOUNTY_PER_WANTED_GOLD);
    // target had 0 gold: bounty credited to constable anyway (never a constable loss)
    expect(world.gold.get('constable')).toBe(outcome.bountyGold);
    // target seeded shadow_veil +1
    expect(world.factions.get('target')?.factionId).toBe('shadow_veil');
    expect(world.factions.get('target')!.reputation).toBe(1);
  });
});
