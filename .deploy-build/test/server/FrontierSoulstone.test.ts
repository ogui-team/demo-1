/**
 * The soulstone station rules — the ledger and the fusion.
 *
 * THE ORDERINGS THIS PINS
 * ------------------------------------
 * A cooldown system has two failure modes that
 * look identical from outside: a refused use
 * that STAMPS the ledger (the rest extends
 * every time the player tries) and an
 * unknown-station id that reads a timestamp
 * at all. Both are pinned here by checking
 * the ledger contents after a refusal, not
 * just the return value.
 *
 * THE FUSION IS PURE
 * ---------------------
 * `fuseSoulstone` answers; it does not spend.
 * The caller consumes the reagents and credits
 * the stone only on `{ kind: 'fused' }` — the
 * same split `attemptSmithRoll` makes, for the
 * same reason: a refused fusion that had
 * already spent its reagents is a stone the
 * player never asked for.
 */

import { describe, expect, it } from 'vitest';
import {
  createSoulstoneLedger,
  fuseSoulstone,
  soulstoneCooldownFor,
  tryUseSoulstoneStation,
  type SoulstoneUseLedger,
} from '../../server/src/gameplay/FrontierSoulstone';
import {
  FRONTIER_SOULSTONE_COOLDOWN_MS,
  FRONTIER_SOULSTONE_STATION_IDS,
} from '@shared/contracts';

const T0 = 1_700_000_000_000;

describe('tryUseSoulstoneStation', () => {
  it('records a first use and refuses the second inside the hour', () => {
    const ledger = createSoulstoneLedger();
    const first = tryUseSoulstoneStation(ledger, 'usr_1', 'soulstone_crownspire', T0);
    expect(first).toEqual({ ok: true, stationId: 'soulstone_crownspire' });

    const second = tryUseSoulstoneStation(ledger, 'usr_1', 'soulstone_crownspire', T0 + 60_000);
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.reason).toBe('on-cooldown');
      expect(second.remainingMs).toBe(FRONTIER_SOULSTONE_COOLDOWN_MS - 60_000);
    }
  });

  it('is ready again exactly an hour later', () => {
    const ledger = createSoulstoneLedger();
    tryUseSoulstoneStation(ledger, 'usr_1', 'soulstone_crownspire', T0);
    const later = tryUseSoulstoneStation(
      ledger,
      'usr_1',
      'soulstone_crownspire',
      T0 + FRONTIER_SOULSTONE_COOLDOWN_MS,
    );
    expect(later).toEqual({ ok: true, stationId: 'soulstone_crownspire' });
  });

  it('is per player: one player\'s rest is not another\'s', () => {
    const ledger = createSoulstoneLedger();
    tryUseSoulstoneStation(ledger, 'usr_1', 'soulstone_crownspire', T0);
    const other = tryUseSoulstoneStation(ledger, 'usr_2', 'soulstone_crownspire', T0 + 1);
    expect(other.ok).toBe(true);
  });

  it('is per station: resting one stone leaves the others ready', () => {
    const ledger = createSoulstoneLedger();
    tryUseSoulstoneStation(ledger, 'usr_1', 'soulstone_crownspire', T0);
    const other = tryUseSoulstoneStation(ledger, 'usr_1', 'soulstone_eldergrove', T0 + 1);
    expect(other.ok).toBe(true);
  });

  it('refuses an unknown station without touching the ledger', () => {
    const ledger = createSoulstoneLedger();
    const result = tryUseSoulstoneStation(ledger, 'usr_1', 'soulstone_neverland', T0);
    expect(result).toEqual({ ok: false, reason: 'unknown-station', remainingMs: 0 });
    // The refusal wrote nothing: the player has no
    // entry at all, which is the "never used" state.
    expect(ledger.lastUsedAt.has('usr_1')).toBe(false);
  });

  it('a refused cooldown use does NOT extend the rest', () => {
    // THE trap: a ledger that stamps on refusal makes
    // every failed attempt push the ready time out
    // another hour, and the station never comes back.
    const ledger = createSoulstoneLedger();
    tryUseSoulstoneStation(ledger, 'usr_1', 'soulstone_crownspire', T0);
    for (let minute = 1; minute <= 30; minute += 1) {
      const refused = tryUseSoulstoneStation(
        ledger,
        'usr_1',
        'soulstone_crownspire',
        T0 + minute * 60_000,
      );
      expect(refused.ok).toBe(false);
    }
    const readyAt = T0 + FRONTIER_SOULSTONE_COOLDOWN_MS;
    const retry = tryUseSoulstoneStation(ledger, 'usr_1', 'soulstone_crownspire', readyAt);
    expect(retry.ok).toBe(true);
  });

  it('reports the live cooldown through the read-only view', () => {
    const ledger: SoulstoneUseLedger = createSoulstoneLedger();
    tryUseSoulstoneStation(ledger, 'usr_1', 'soulstone_willowmere', T0);
    expect(soulstoneCooldownFor(ledger, 'usr_1', 'soulstone_willowmere', T0 + 1_000)).toBe(
      FRONTIER_SOULSTONE_COOLDOWN_MS - 1_000,
    );
    // A player with no entry is always ready.
    expect(soulstoneCooldownFor(ledger, 'usr_9', 'soulstone_willowmere', T0)).toBe(0);
  });

  it('covers every authored station id', () => {
    const ledger = createSoulstoneLedger();
    for (const stationId of FRONTIER_SOULSTONE_STATION_IDS) {
      const result = tryUseSoulstoneStation(ledger, 'usr_1', stationId, T0);
      expect(result.ok).toBe(true);
    }
  });
});

describe('fuseSoulstone', () => {
  it('fuses one shard and one wardstone', () => {
    const outcome = fuseSoulstone({ shards: 1, wardstones: 1 });
    expect(outcome.kind).toBe('fused');
  });

  it('says WHICH reagent is missing, because the fix differs', () => {
    const noShard = fuseSoulstone({ shards: 0, wardstones: 5 });
    expect(noShard.kind).toBe('refused');
    if (noShard.kind === 'refused') {
      expect(noShard.reason).toBe('no-shard');
      expect(noShard.message).toContain('material_tempering_shard');
    }

    const noWardstone = fuseSoulstone({ shards: 5, wardstones: 0 });
    expect(noWardstone.kind).toBe('refused');
    if (noWardstone.kind === 'refused') {
      expect(noWardstone.reason).toBe('no-wardstone');
      expect(noWardstone.message).toContain('material_wardstone');
    }
  });

  it('does not spend: the request is untouched and the answer is repeatable', () => {
    const request = { shards: 3, wardstones: 2 };
    expect(fuseSoulstone(request)).toEqual(fuseSoulstone(request));
    expect(request).toEqual({ shards: 3, wardstones: 2 });
  });
});
