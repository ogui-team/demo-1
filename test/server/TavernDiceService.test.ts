import { describe, expect, it } from 'vitest';
import { TavernDiceService } from '../../server/src/gameplay/TavernDiceService';

// E8: server-authoritative dice + escrow/refund + arena-match reset premise.

function fakeWorld() {
  const gold = new Map<string, number>();
  return {
    gold,
    ports: {
      getPlayerGold: (id: string) => gold.get(id) ?? 0,
      spendPlayerGold: (id: string, amount: number) => {
        if ((gold.get(id) ?? 0) < amount) return false;
        gold.set(id, (gold.get(id) ?? 0) - amount);
        return true;
      },
      creditPlayerGold: (id: string, amount: number) => {
        gold.set(id, (gold.get(id) ?? 0) + amount);
        return true;
      },
      now: () => Date.now(),
      newId: () => `d${gold.size}`,
    },
  };
}

describe('TavernDiceService', () => {
  it('escrows stakes and pays the winner the pot minus cut', () => {
    const world = fakeWorld();
    world.gold.set('a', 1000);
    world.gold.set('b', 1000);
    const rng = { next: () => 0.9 }; // deterministic: b wins
    const seqRng = { next: (() => { const vals = [0.1, 0.9]; let i = 0; return () => vals[i++] ?? 0.5; })() };
    const service = new TavernDiceService(world.ports, seqRng);

    const created = service.createGame('bone_table', ['a', 'b'], 0);
    expect(created.ok).toBe(true);
    expect(created.game!.pot).toBe(100); // 2 x stake 50

    const settled = service.rollAndSettle(created.game!);
    expect(settled.ok).toBe(true);
    expect(settled.winner).toBe('b');
    expect(settled.payout).toBe(Math.floor(100 * 0.95)); // 95
    // escrow net: a lost 50, b lost 50 and got 95 -> b net +45
    expect(world.gold.get('a')).toBe(950);
    expect(world.gold.get('b')).toBe(1045);
  });

  it('refunds stakes on abort', () => {
    const world = fakeWorld();
    world.gold.set('a', 100);
    world.gold.set('b', 100);
    const service = new TavernDiceService(world.ports, { next: () => 0.5 });
    const created = service.createGame('bone_table', ['a', 'b'], 0);
    service.refund(created.game!);
    expect(world.gold.get('a')).toBe(100);
    expect(world.gold.get('b')).toBe(100);
  });

  it('rejects a game where a player cannot cover the stake', () => {
    const world = fakeWorld();
    world.gold.set('a', 100);
    world.gold.set('b', 10);
    const service = new TavernDiceService(world.ports, { next: () => 0.5 });
    const created = service.createGame('bone_table', ['a', 'b'], 0);
    expect(created.ok).toBe(false);
    expect(created.reason).toBe('insufficient_gold');
  });

  it('rejects unknown tables and bad player counts', () => {
    const world = fakeWorld();
    world.gold.set('a', 1000);
    world.gold.set('b', 1000);
    const service = new TavernDiceService(world.ports, { next: () => 0.5 });
    expect(service.createGame('nope', ['a', 'b'], 0).reason).toBe('unknown_table');
    expect(service.createGame('nope', ['a', 'b'], 0).reason).toBe('unknown_table');
    expect(service.createGame('bone_table', [], 0).reason).toBe('bad_player_count');
    expect(service.createGame('bone_table', ['a', 'b', 'c', 'd', 'e'], 0).reason).toBe('bad_player_count');
  });
});
