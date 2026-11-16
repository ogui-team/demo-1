/**
 * File: server/src/mqtt/MqttChunkPublisher.ts
 *
 * THE SERVER HALF OF THE SPATIAL CHUNK TOPICS.
 *
 * Publishes world state per chunk onto `world/{map}/chunk/{cx}_{cz}/{channel}`
 * (the schema in `packages/shared-contracts/src/world/chunk-topics.ts`). The
 * client half is `client/src/3-network/network/ChunkTopicSubscriber.ts`, which
 * subscribes to the 3×3 interest set around the player. Because the topic
 * strings are built ONLY through `buildChunkTopic` here and parsed ONLY
 * through `parseChunkTopic` there, the two ends cannot drift.
 *
 * DESIGN NOTES
 * ------------
 * - The transport is INJECTED (`ChunkPublishSeam`) so this class can be
 *   driven by tests and by any future broker client without this file knowing
 *   how connections are managed. The production seam lives in
 *   `MqttGameGateway.start()` and wraps its relay client.
 * - World topics are published by the gateway's own admin-relay client, so
 *   they are NOT gated by per-player ACLs. Players receive them through the
 *   read-only world ACLs that `createMqttTopicPolicy(username,
 *   { worldTopics: true })` adds to their role.
 * - No queueing: a chunk snapshot that could not be sent at publish time is
 *   stale by the time a retry could send it. The publisher drops and counts
 *   (`stats`), never buffers. Anything on the `chat` channel that must not be
 *   lost belongs on the per-player `game/out` stream instead.
 * - Invalid inputs throw. The caller controls the wire and a malformed topic
 *   must be a loud bug (same stance as `buildChunkTopic` itself), NOT a
 *   silent subscription to nothing on the client.
 */

import {
  buildChunkTopic,
  CHUNK_TOPIC_CHANNELS,
  type ChunkTopicChannel,
} from '../../../packages/shared-contracts/src/world/chunk-topics';

/**
 * The one capability this module needs from a broker connection. Returns
 * false when the message could not be handed to the broker right now (e.g.
 * the transport is offline); the publisher then counts the drop.
 */
export interface ChunkPublishSeam {
  publish(topic: string, payload: Buffer, qos: 0 | 1): boolean;
}

export interface ChunkPublishStats {
  published: number;
  dropped: number;
}

export interface PublishChunkOptions {
  /** Delivery guarantee. Defaults to 0 (at most once): world snapshots are replaceable. */
  qos?: 0 | 1;
}

export class MqttChunkPublisher {
  private readonly seam: ChunkPublishSeam;
  private published = 0;
  private dropped = 0;

  constructor(seam: ChunkPublishSeam) {
    this.seam = seam;
  }

  /**
   * Publishes one message onto one chunk topic. Returns true when the seam
   * accepted the message, false when it was dropped (transport not ready).
   * Throws on inputs that cannot form a valid chunk topic — a caller bug,
   * not a transport condition.
   */
  publishChunk(
    map: string,
    chunkX: number,
    chunkZ: number,
    channel: ChunkTopicChannel,
    payload: Buffer | string,
    options: PublishChunkOptions = {},
  ): boolean {
    if (!CHUNK_TOPIC_CHANNELS.includes(channel)) {
      throw new Error(`Invalid chunk-topic channel: '${channel}'`);
    }
    const topic = buildChunkTopic(map, chunkX, chunkZ, channel);
    const body = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
    const accepted = this.seam.publish(topic, body, options.qos ?? 0);
    if (accepted) {
      this.published += 1;
    } else {
      this.dropped += 1;
    }
    return accepted;
  }

  /** Counters for the operator: how much world state reached the broker vs was dropped. */
  get stats(): ChunkPublishStats {
    return { published: this.published, dropped: this.dropped };
  }
}
