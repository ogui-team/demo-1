/**
 * File: client/src/3-network/network/ChunkTopicSubscriber.ts
 *
 * THE CLIENT SIDE OF SPATIAL INTEREST: subscribe to what the player can see,
 * unsubscribe from what they left — with hysteresis at chunk borders.
 *
 * THE SHAPE IT AVOIDS
 * -------------------
 * A naive interest manager recomputes its subscription set from the raw
 * chunk index every frame. A player standing ON a chunk border crosses it
 * repeatedly while strafing, and every crossing costs a subscribe +
 * unsubscribe pair on the broker — a burst the ACL updates (see
 * `MqttGameGateway`'s dynamic-security control topic) make far more
 * expensive than the bytes they manage. So the COMMITTED center chunk only
 * moves once the player has walked `hysteresisMeters` past the border INTO
 * the new chunk; small oscillations inside that band never touch the
 * subscription set.
 *
 * THE DIFF CONTRACT
 * -----------------
 * A border crossing changes THREE of the nine chunks (one row or column
 * leaves, one enters). The subscriber issues subscribe/unsubscribe ONLY for
 * the delta topics, never the whole set — a whole-set resubscribe is the
 * same "rewrite the world because a corner moved" waste the hysteresis
 * guards against.
 *
 * LAYER: 3-network. The transport is an injected seam (subscribe/unsubscribe
 * strings), so `MqttTransportSocket` stays unmodified and tests drive a
 * recorder. Authority note: the server stays the owner of what a client may
 * receive — these topics are the ASK; the broker ACLs (per-credential, built
 * server-side) decide whether the ask is granted.
 */

import {
  CHUNK_SIZE_METERS,
  chunkIndexAt,
  chunkKeyOf,
  chunkNeighborhood,
  chunkNeighborhoodTopics,
  type ChunkCoord,
  type ChunkTopicChannel,
} from '@shared/contracts';

/** The narrow seam the subscriber drives. */
export interface ChunkTopicTransport {
  subscribe(topic: string): void;
  unsubscribe(topic: string): void;
}

export interface ChunkTopicSubscriberOptions {
  transport: ChunkTopicTransport;
  /** Channels to hold open per chunk. Default: snapshots only. */
  channels?: readonly ChunkTopicChannel[];
  /**
   * Meters a player must be PAST a committed chunk border before the
   * interest set moves. Default 16 m. 0 disables the hysteresis (every raw
   * chunk crossing commits immediately).
   */
  hysteresisMeters?: number;
  /** Notified after every commit, with the previous and new topic sets. */
  onInterestChanged?: (previousTopics: string[], topics: string[]) => void;
}

export class ChunkTopicSubscriber {
  private readonly transport: ChunkTopicTransport;
  private readonly channels: readonly ChunkTopicChannel[];
  private readonly hysteresisMeters: number;
  private readonly onInterestChanged: ((previous: string[], topics: string[]) => void) | null;

  private committedMap: string | null = null;
  private committedCenter: ChunkCoord | null = null;
  private committedTopics: string[] = [];

  constructor(options: ChunkTopicSubscriberOptions) {
    this.transport = options.transport;
    this.channels = options.channels ?? ['snapshot'];
    this.hysteresisMeters = Math.max(0, options.hysteresisMeters ?? 16);
    this.onInterestChanged = options.onInterestChanged ?? null;
  }

  /** The topic set currently held open (unsorted; commit order). */
  getSubscribedTopics(): readonly string[] {
    return this.committedTopics;
  }

  /** The committed center chunk, or null before the first commit. */
  getCommittedCenter(): ChunkCoord | null {
    return this.committedCenter ? { ...this.committedCenter } : null;
  }

  /**
   * Feed the player's position. Committing is THE ONLY mutation of the
   * subscription set, and a commit moves the center at most across ONE
   * chunk per axis per update (a teleport across many chunks commits to the
   * new center directly — the delta is then the full swap, which is the
   * honest cost of a teleport).
   */
  update(map: string, metersX: number, metersZ: number): void {
    const rawCenter = chunkIndexAt(metersX, metersZ);

    if (this.committedMap !== map || this.committedCenter === null) {
      this.commit(map, rawCenter);
      return;
    }

    if (rawCenter.x === this.committedCenter.x && rawCenter.z === this.committedCenter.z) {
      return; // Still inside the committed chunk — nothing to do.
    }

    // Past the border. Only move the center when the player is far enough
    // INTO the new chunk, per changed axis. Measuring penetration against
    // the COMMITTED chunk's border is what makes the band stable: the
    // boundary does not move when the raw center does.
    const changedAxes: Array<'x' | 'z'> = [];
    if (rawCenter.x !== this.committedCenter.x) changedAxes.push('x');
    if (rawCenter.z !== this.committedCenter.z) changedAxes.push('z');
    const deepEnough = changedAxes.every((axis) => {
      const committed = this.committedCenter![axis];
      const raw = rawCenter[axis];
      const borderMeters = raw > committed
        ? (committed + 1) * CHUNK_SIZE_METERS
        : committed * CHUNK_SIZE_METERS;
      const metersOnAxis = axis === 'x' ? metersX : metersZ;
      const penetration = raw > committed ? metersOnAxis - borderMeters : borderMeters - metersOnAxis;
      return penetration >= this.hysteresisMeters;
    });

    if (deepEnough) {
      this.commit(map, rawCenter);
    }
  }

  /** Drops every subscription and forgets the committed state. */
  reset(): void {
    for (const topic of this.committedTopics) {
      this.transport.unsubscribe(topic);
    }
    const previous = this.committedTopics;
    this.committedTopics = [];
    this.committedCenter = null;
    this.committedMap = null;
    this.onInterestChanged?.(previous, []);
  }

  private commit(map: string, center: ChunkCoord): void {
    const nextTopics = chunkNeighborhoodTopics(map, center.x, center.z, this.channels);
    const nextKeys = new Set(nextTopics);
    const previousKeys = new Set(this.committedTopics);

    // Delta only: unsubscribe what left, subscribe what entered. The
    // overlapping six topics are untouched.
    for (const topic of this.committedTopics) {
      if (!nextKeys.has(topic)) this.transport.unsubscribe(topic);
    }
    for (const topic of nextTopics) {
      if (!previousKeys.has(topic)) this.transport.subscribe(topic);
    }

    const previous = this.committedTopics;
    this.committedTopics = nextTopics;
    this.committedMap = map;
    this.committedCenter = { ...center };
    this.onInterestChanged?.(previous, nextTopics);
  }

  /** Chunk key helper exposed for diagnostics (logs name the chunk, not meters). */
  static keyFor(map: string, metersX: number, metersZ: number): string {
    const chunk = chunkIndexAt(metersX, metersZ);
    return `${map}:${chunkKeyOf(chunk)}`;
  }

  /** Neighbor list of a committed center (diagnostics/tests). */
  static neighborsOf(centerX: number, centerZ: number): ChunkCoord[] {
    return chunkNeighborhood(centerX, centerZ);
  }
}
