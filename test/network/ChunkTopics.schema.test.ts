/**
 * File: test/network/ChunkTopics.schema.test.ts
 *
 * Pins the spatial topic schema (packages/shared-contracts) — the one source
 * of truth both ends of the wire import. Mutation-checked: the floor
 * division (trunc breaks negative chunks), the segment validation and the
 * neighborhood order each fail distinct tests here.
 */
import { describe, expect, it } from 'vitest';
import {
  CHUNK_SIZE_METERS,
  CHUNK_TOPIC_CHANNELS,
  buildChunkTopic,
  chunkIndexAt,
  chunkKeyOf,
  chunkNeighborhood,
  chunkNeighborhoodTopics,
  parseChunkTopic,
} from '../../packages/shared-contracts/src/world/chunk-topics';

describe('chunkIndexAt — negative-safe floor division', () => {
  it('floors, never truncates: meter −1 is chunk −1, not chunk 0', () => {
    // JavaScript's `Math.trunc(−1 / 128)` is 0 — chunk 0 would then claim
    // both the last meter before the origin and the first 128 after it.
    expect(chunkIndexAt(-1, -1)).toEqual({ x: -1, z: -1 });
    expect(chunkIndexAt(-CHUNK_SIZE_METERS, -CHUNK_SIZE_METERS)).toEqual({ x: -1, z: -1 });
    expect(chunkIndexAt(-CHUNK_SIZE_METERS - 1, 0)).toEqual({ x: -2, z: 0 });
  });

  it("puts the origin and the chunk's last meter in chunk 0", () => {
    expect(chunkIndexAt(0, 0)).toEqual({ x: 0, z: 0 });
    expect(chunkIndexAt(CHUNK_SIZE_METERS - 1, CHUNK_SIZE_METERS - 1)).toEqual({ x: 0, z: 0 });
    expect(chunkIndexAt(CHUNK_SIZE_METERS, 0)).toEqual({ x: 1, z: 0 });
  });
});

describe('buildChunkTopic / parseChunkTopic — the wire round trip', () => {
  it('round trips a topic through both ends', () => {
    const topic = buildChunkTopic('aurelia_frontier', 3, -2, 'snapshot');
    expect(topic).toBe('world/aurelia_frontier/chunk/3_-2/snapshot');
    const parsed = parseChunkTopic(topic);
    expect(parsed).toEqual({ map: 'aurelia_frontier', chunk: { x: 3, z: -2 }, channel: 'snapshot' });
  });

  it('rejects foreign topics instead of mistaking them for spatial ones', () => {
    expect(parseChunkTopic('game/out/game_abc')).toBeNull();
    expect(parseChunkTopic('$CONTROL/dynamic-security/v1/response')).toBeNull();
    expect(parseChunkTopic('world/map/chunk/1_1')).toBeNull(); // no channel level
    expect(parseChunkTopic('world/map/chunk/notachunk/snapshot')).toBeNull();
    expect(parseChunkTopic('world/map/chunk/1_1/notachannel')).toBeNull();
    // Wildcards are for SUBSCRIPTIONS, never valid topic payloads.
    expect(parseChunkTopic('world/map/chunk/1_1/snap+')).toBeNull();
  });

  it('build throws on a malformed map, non-integer chunk or unknown channel', () => {
    expect(() => buildChunkTopic('bad/map', 0, 0, 'snapshot')).toThrow();
    expect(() => buildChunkTopic('map', 0.5, 0, 'snapshot')).toThrow();
    expect(() => buildChunkTopic('map', 0, 0, 'telepathy' as never)).toThrow();
  });
});

describe('chunkNeighborhood — the 3×3 interest set', () => {
  it('has nine entries, the center plus all eight neighbours, no duplicates', () => {
    const neighbors = chunkNeighborhood(0, 0);
    expect(neighbors).toHaveLength(9);
    expect(neighbors.filter((c) => c.x === 0 && c.z === 0)).toHaveLength(1);
    expect(new Set(neighbors.map(chunkKeyOf)).size).toBe(9);
    // Deterministic order: row-major from the north-west corner.
    expect(chunkKeyOf(neighbors[0])).toBe('-1_-1');
    expect(chunkKeyOf(neighbors[8])).toBe('1_1');
  });

  it('works across the negative boundary the same way', () => {
    const neighbors = chunkNeighborhood(-1, -1);
    expect(neighbors.map(chunkKeyOf)).toContain('-2_-2');
    expect(neighbors.map(chunkKeyOf)).toContain('0_0');
  });

  it('one topic per neighbour per channel', () => {
    const topics = chunkNeighborhoodTopics('map', 2, 2, CHUNK_TOPIC_CHANNELS);
    expect(topics).toHaveLength(27);
    expect(new Set(topics).size).toBe(27);
  });
});
