import { describe, expect, it } from 'vitest';
import { ChronicleRingBuffer, MercenaryContractService } from '../../server/src/gameplay/ChronicleAndMercenary';

// E13: chronicle ring buffer (max 50) + mercenary escrow atomicity/idempotency.

describe('ChronicleRingBuffer', () => {
  it('caps at the configured size and returns the newest first', () => {
    const ring = new ChronicleRingBuffer(50);
    for (let i = 0; i < 60; i += 1) ring.append({ title: `E${i}`, body: 'b', kind: 'test' }, i);
    const latest = ring.latest(3);
    expect(latest.length).toBe(3);
    expect(latest[0]!.title).toBe('E59');
    expect(latest[2]!.title).toBe('E57'); // 60 entries, cap 50 -> earliest dropped
    expect(ring.latest(100).length).toBe(50);
  });
});

describe('MercenaryContractService', () => {
  function fakeWorld() {
    const gold = new Map<string, number>();
    const claimed = new Set<string>();
    return {
      gold, claimed,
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
        claimContract: (contractId: string, mercenaryId: string) => {
          if (claimed.has(contractId)) return false;
          claimed.add(contractId);
          return true;
        },
        now: () => Date.now(),
        newId: () => 'id',
      },
    };
  }

  it('escrows the gold on creation and refuses invalid contracts', () => {
    const w = fakeWorld();
    w.gold.set('poster', 1000);
    w.gold.set('merc', 0);
    const service = new MercenaryContractService(w.ports);

    expect(service.create('poster', 'merc', 'deliver 20 ore', 250, 60000)).toMatchObject({ ok: true });
    expect(w.gold.get('poster')).toBe(750);
    expect(w.gold.get('merc')).toBe(0); // not paid yet

    expect(service.create('poster', 'merc', '', 250, 60000).reason).toBe('empty_description');
    expect(service.create('poster', 'merc', 'x', 0, 60000).reason).toBe('invalid_escrow');
    expect(service.create('poster', 'merc', 'x', 999999, 60000).reason).toBe('insufficient_gold');
    expect(service.create('a', 'a', 'x', 100, 60000).reason).toBe('same_player');
  });

  it('pays the mercenary once and refuses a second claim', () => {
    const w = fakeWorld();
    w.gold.set('poster', 1000);
    w.gold.set('merc', 0);
    const service = new MercenaryContractService(w.ports);
    const created = service.create('poster', 'merc', 'deliver', 250, 60000);
    if (!created.ok) throw new Error('create failed');
    const contract = created.contract!;

    const first = service.fulfill(contract, 'merc');
    expect(first.ok).toBe(true);
    expect(first.paid).toBe(250);
    expect(w.gold.get('merc')).toBe(250);

    const second = service.fulfill(contract, 'merc');
    expect(second.ok).toBe(false);
    expect(second.reason).toBe('already_claimed');
    expect(w.gold.get('merc')).toBe(250); // not paid twice
  });
});
