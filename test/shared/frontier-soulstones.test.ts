/**
 * The soulstone stations — world content, pinned.
 *
 * THE PROPERTIES THAT MATTER
 * ------------------------------------
 * Stations are places: a station that is not
 * where the server thinks it is is a cooldown
 * the player serves in the wrong district. The
 * proximity rule is per-station (each stone
 * screens by ITS radius), the cooldown clock
 * is arithmetic over injected timestamps, and
 * the ids are the contract the server ledger
 * keys on.
 */

import { describe, expect, it } from 'vitest';
import {
  FRONTIER_SOULSTONE_COOLDOWN_MS,
  FRONTIER_SOULSTONE_FUSION,
  FRONTIER_SOULSTONE_STATIONS,
  formatSoulstoneCooldown,
  isSoulstoneStationId,
  nearestSoulstoneStation,
  soulstoneCooldownRemainingMs,
} from '@shared/contracts';

describe('FRONTIER_SOULSTONE_STATIONS', () => {
  it('has unique ids, and every id is recognised', () => {
    const ids = FRONTIER_SOULSTONE_STATIONS.map((station) => station.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(isSoulstoneStationId(id)).toBe(true);
    expect(isSoulstoneStationId('soulstone_nowhere')).toBe(false);
    expect(isSoulstoneStationId('')).toBe(false);
  });

  it('sits inside the map the zone table covers', () => {
    // The zone table spans roughly -3200..2500 on both
    // axes; a station outside the world is a station
    // nobody reaches.
    for (const station of FRONTIER_SOULSTONE_STATIONS) {
      expect(station.x).toBeGreaterThan(-3300);
      expect(station.x).toBeLessThan(2600);
      expect(station.z).toBeGreaterThan(-2500);
      expect(station.z).toBeLessThan(3900);
    }
  });

  it('screens by its OWN radius, not a shared one', () => {
    const crownspire = FRONTIER_SOULSTONE_STATIONS.find(
      (station) => station.id === 'soulstone_crownspire',
    );
    const elder = FRONTIER_SOULSTONE_STATIONS.find(
      (station) => station.id === 'soulstone_eldergrove',
    );
    expect(crownspire).toBeDefined();
    expect(elder).toBeDefined();
    // Both are within 6 m of their own centre...
    expect(nearestSoulstoneStation(crownspire!.x + 5, crownspire!.z)).toBe(crownspire);
    // ...and the settlement stone's 6 m does not reach
    // a point 7 m out, even though the elder stone's
    // 8 m radius is wider.
    expect(nearestSoulstoneStation(crownspire!.x + 7, crownspire!.z)).toBeNull();
    expect(nearestSoulstoneStation(elder!.x + 7, elder!.z)).toBe(elder);
  });

  it('answers null outside every radius, and nearest inside two', () => {
    expect(nearestSoulstoneStation(10_000, 10_000)).toBeNull();
    // Crownspire (0, 96) and Willowmere (-180, 120) are
    // far apart; a point near one must not name the other.
    const near = nearestSoulstoneStation(2, 98);
    expect(near?.id).toBe('soulstone_crownspire');
  });

  it('does not place a station in the blocked Sunwell Meadow spawn region (178, 128)', () => {
    const ids = FRONTIER_SOULSTONE_STATIONS.map((station) => station.id);
    expect(ids).not.toContain('soulstone_sunwell_spawn');
    const blocked = FRONTIER_SOULSTONE_STATIONS.find(
      (station) => station.x === 178 && station.z === 128,
    );
    expect(blocked).toBeUndefined();
    // No station may sit inside the spawn point's own radius.
    expect(nearestSoulstoneStation(178, 128)).toBeNull();
  });
});

describe('the cooldown clock', () => {
  it('is ready when never used, and exactly an hour after a use', () => {
    expect(soulstoneCooldownRemainingMs(0, 1_000_000)).toBe(0);
    expect(soulstoneCooldownRemainingMs(1_000_000, 1_000_000 + FRONTIER_SOULSTONE_COOLDOWN_MS)).toBe(0);
  });

  it('counts down, and never goes negative', () => {
    const usedAt = 10_000;
    const halfway = usedAt + FRONTIER_SOULSTONE_COOLDOWN_MS / 2;
    expect(soulstoneCooldownRemainingMs(usedAt, halfway)).toBe(
      FRONTIER_SOULSTONE_COOLDOWN_MS / 2,
    );
    // Past the hour: zero, not a debt.
    expect(soulstoneCooldownRemainingMs(usedAt, usedAt + FRONTIER_SOULSTONE_COOLDOWN_MS + 5_000)).toBe(0);
  });

  it('is one hour, by the brief', () => {
    expect(FRONTIER_SOULSTONE_COOLDOWN_MS).toBe(60 * 60 * 1000);
  });
});

describe('formatSoulstoneCooldown', () => {
  it('rounds up to whole minutes, and names hours over an hour', () => {
    // 59m plus a millisecond rounds UP to a whole
    // minute — and a whole hour is an hour, not
    // sixty minutes.
    expect(formatSoulstoneCooldown(59 * 60_000 + 1)).toBe('1h');
    expect(formatSoulstoneCooldown(59 * 60_000)).toBe('59m');
    expect(formatSoulstoneCooldown(61 * 60_000)).toBe('1h 1m');
    expect(formatSoulstoneCooldown(2 * 60 * 60_000)).toBe('2h');
  });
});

describe('the fusion recipe', () => {
  it('is a shard and a wardstone, into a soulstone', () => {
    // The recipe is data, and the data is the contract
    // the server rules and the client panel both read.
    expect(FRONTIER_SOULSTONE_FUSION.shardId).toBe('material_tempering_shard');
    expect(FRONTIER_SOULSTONE_FUSION.wardstoneId).toBe('material_wardstone');
    expect(FRONTIER_SOULSTONE_FUSION.resultId).toBe('material_soulstone');
  });
});
