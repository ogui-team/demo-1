/**
 * File: test/client/network/ChunkTopicSubscriber.test.ts
 *
 * Pins the client's spatial interest manager:
 *   1. FIRST UPDATE commits the 3×3 set (subscribe only — nothing to leave).
 *   2. HYSTERESIS: crossing a border less than `hysteresisMeters` deep never
 *      moves the committed set; crossing deeper swaps exactly the 3 chunks
 *      that changed.
 *   3. DIFF ONLY: a swap touches the delta topics, never the whole set.
 *   4. MAP SWITCH commits immediately (different world, nothing overlaps).
 *   5. hysteresisMeters = 0 degenerates to immediate commit.
 *
 * Mutation-checked: removing the hysteresis check, committing the raw
 * center instead of the deep one, or subscribing the full set on every swap
 * each fail distinct tests here.
 */
import { describe, expect, it } from 'vitest';
import { ChunkTopicSubscriber, type ChunkTopicTransport } from '../../../client/src/3-network/network/ChunkTopicSubscriber';
import { CHUNK_SIZE_METERS } from '../../../packages/shared-contracts/src/world/chunk-topics';

interface RecorderTransport extends ChunkTopicTransport {
  subscribed: string[];
  unsubscribed: string[];
  log: Array<{ op: 'sub' | 'unsub'; topic: string }>;
}

function makeRecorder(): RecorderTransport {
  const transport: RecorderTransport = {
    subscribed: [],
    unsubscribed: [],
    log: [],
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
  };
  transport.subscribe = (topic: string) => {
    transport.subscribed.push(topic);
    transport.log.push({ op: 'sub', topic });
  };
  transport.unsubscribe = (topic: string) => {
    transport.unsubscribed.push(topic);
    transport.log.push({ op: 'unsub', topic });
  };
  return transport;
}

const MAP = 'aurelia_frontier';

function topicFor(cx: number, cz: number): string {
  return `world/${MAP}/chunk/${cx}_${cz}/snapshot`;
}

describe('ChunkTopicSubscriber — first commit', () => {
  it('subscribes the 3×3 set around the entered chunk, unsubscribe untouched', () => {
    const transport = makeRecorder();
    const subscriber = new ChunkTopicSubscriber({ transport });

    subscriber.update(MAP, 10, 10); // chunk (0,0)
    expect(transport.subscribed).toHaveLength(9);
    expect(transport.subscribed).toContain(topicFor(0, 0));
    expect(transport.subscribed).toContain(topicFor(1, 1));
    expect(transport.unsubscribed).toHaveLength(0);
    expect(transport.log).toHaveLength(9);
    expect(subscriber.getCommittedCenter()).toEqual({ x: 0, z: 0 });
  });

  it('walking inside the committed chunk changes nothing', () => {
    const transport = makeRecorder();
    const subscriber = new ChunkTopicSubscriber({ transport });
    subscriber.update(MAP, 10, 10);
    subscriber.update(MAP, 120, 120); // still chunk (0,0)
    expect(transport.log).toHaveLength(9);
  });
});

describe('ChunkTopicSubscriber — border hysteresis', () => {
  it('shallow border oscillation never moves the committed set', () => {
    const transport = makeRecorder();
    const subscriber = new ChunkTopicSubscriber({ transport, hysteresisMeters: 16 });
    subscriber.update(MAP, 10, 10); // commit chunk (0,0)
    expect(subscriber.getCommittedCenter()).toEqual({ x: 0, z: 0 });

    // 8 m into the next chunk: past the border, but shallow — the interest
    // set must hold. This is the strafing-on-the-border case.
    const deepIntoNext = CHUNK_SIZE_METERS + 8;
    subscriber.update(MAP, deepIntoNext, 10);
    expect(subscriber.getCommittedCenter()).toEqual({ x: 0, z: 0 });
    expect(transport.log).toHaveLength(9);

    // Back out again: still nothing.
    subscriber.update(MAP, 10, 10);
    expect(subscriber.getCommittedCenter()).toEqual({ x: 0, z: 0 });
    expect(transport.log).toHaveLength(9);
  });

  it('a deep crossing swaps exactly the three chunks that changed', () => {
    const transport = makeRecorder();
    const subscriber = new ChunkTopicSubscriber({ transport, hysteresisMeters: 16 });
    subscriber.update(MAP, 10, 10);

    // Far into chunk (1,0): past the border band.
    subscriber.update(MAP, CHUNK_SIZE_METERS + 40, 10);
    expect(subscriber.getCommittedCenter()).toEqual({ x: 1, z: 0 });
    // The set loses x = −1, gains x = 2: 3 leave, 3 enter.
    const left = transport.log.filter((e) => e.op === 'unsub');
    const entered = transport.log.filter((e) => e.op === 'sub' && !transport.subscribed.slice(0, 9).includes(e.topic));
    expect(left.map((e) => e.topic)).toEqual([topicFor(-1, -1), topicFor(-1, 0), topicFor(-1, 1)]);
    expect(entered.map((e) => e.topic)).toEqual([topicFor(2, -1), topicFor(2, 0), topicFor(2, 1)]);
    expect(transport.log).toHaveLength(15); // 9 initial + 3 unsub + 3 sub
  });
});

describe('ChunkTopicSubscriber — map switch and degenerate hysteresis', () => {
  it('a different map commits immediately with a full swap (nothing overlaps)', () => {
    const transport = makeRecorder();
    const subscriber = new ChunkTopicSubscriber({ transport });
    subscriber.update(MAP, 10, 10);
    expect(transport.log).toHaveLength(9);

    subscriber.update('verdant_deep', 10, 10);
    expect(subscriber.getCommittedCenter()).toEqual({ x: 0, z: 0 });
    expect(transport.unsubscribed).toHaveLength(9);
    expect(transport.subscribed).toHaveLength(18);
    expect(transport.subscribed.slice(9).every((t) => t.startsWith('world/verdant_deep/'))).toBe(true);
  });

  it('hysteresisMeters = 0 commits on the first raw crossing', () => {
    const transport = makeRecorder();
    const subscriber = new ChunkTopicSubscriber({ transport, hysteresisMeters: 0 });
    subscriber.update(MAP, 10, 10);
    subscriber.update(MAP, CHUNK_SIZE_METERS + 1, 10);
    expect(subscriber.getCommittedCenter()).toEqual({ x: 1, z: 0 });
  });

  it('reset unsubscribes everything and forgets the committed state', () => {
    const transport = makeRecorder();
    const subscriber = new ChunkTopicSubscriber({ transport });
    subscriber.update(MAP, 10, 10);
    subscriber.reset();
    expect(transport.unsubscribed).toHaveLength(9);
    expect(subscriber.getSubscribedTopics()).toHaveLength(0);
    expect(subscriber.getCommittedCenter()).toBeNull();
    // A re-entered session is a fresh commit.
    subscriber.update(MAP, 10, 10);
    expect(transport.subscribed).toHaveLength(18);
  });

  it('onInterestChanged sees the previous and the new set', () => {
    const seen: Array<{ prev: number; next: number }> = [];
    const subscriber = new ChunkTopicSubscriber({
      transport: makeRecorder(),
      onInterestChanged: (previous, topics) => seen.push({ prev: previous.length, next: topics.length }),
    });
    subscriber.update(MAP, 10, 10);
    subscriber.update(MAP, CHUNK_SIZE_METERS + 40, 10);
    expect(seen).toEqual([{ prev: 0, next: 9 }, { prev: 9, next: 9 }]);
  });
});
