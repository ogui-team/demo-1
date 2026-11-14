/**
 * File: packages/shared-contracts/src/world/chunk-topics.ts
 *
 * THE SPATIAL MQTT TOPIC SCHEMA — one source of truth for both ends.
 *
 * WHY THIS EXISTS
 * ---------------
 * The MQTT transport today is per-player (`game/in/{username}`,
 * `game/out/{username}`, see `server/src/mqtt/MqttGameGateway.ts`): every
 * client receives its own stream, so world state scales with PLAYER COUNT,
 * not with the geometry the player can actually see. Spatial topics invert
 * that: the server publishes world state PER CHUNK
 * (`world/{map}/chunk/{cx}_{cz}/{channel}`), a client subscribes only to the
 * chunks it occupies plus its neighbours — the 3×3 interest set — and a
 * player who moves pays a topic swap, not a bandwidth increase.
 *
 * THIS FILE IS THE CONTRACT: the server builds these strings and the client
 * parses them. Both import from here, so the schema cannot drift into two
 * owners (the per-spieler topics are the cautionary example: their shape
 * lives as string literals on both sides of the wire).
 *
 * LAYER: shared-contracts (importable by client AND server). No three.js, no
 * server-only imports.
 */

/** Wire schema revision. Bumped when the topic shape changes. */
export const CHUNK_TOPIC_VERSION = 1;

/**
 * Chunks are square, in world meters. 128 m keeps the 3×3 interest set at
 * ~384 m across — larger than the render-side cull radius a player needs,
 * so a chunk swap is never the reason a visible prop is missing.
 */
export const CHUNK_SIZE_METERS = 128;

/**
 * What flows inside a chunk topic. Each channel is a separate topic LEVEL so
 * a broker ACL can grant one without the others (read-only snapshot for
 * guests, full chat for members, …).
 */
export const CHUNK_TOPIC_CHANNELS = ['snapshot', 'events', 'chat'] as const;
export type ChunkTopicChannel = (typeof CHUNK_TOPIC_CHANNELS)[number];

/** One chunk in chunk coordinates (NOT meters). May be negative. */
export interface ChunkCoord {
  x: number;
  z: number;
}

/** Topic map segment: lowercase alphanumerics and underscores only. */
const MAP_SEGMENT_RE = /^[a-z0-9_]+$/;
/** Topic chunk segment: `{x}_{z}` in chunk coordinates, negatives allowed. */
const CHUNK_SEGMENT_RE = /^(-?\d+)_(-?\d+)$/;
/** MQTT does not allow `+`, `#`, or NUL inside a topic level. */
const TOPIC_UNSAFE_RE = /[+#\u0000]/;

/** Floor division, negative-safe: chunk −1 covers meters −128 … −1. */
function floorDiv(meters: number, size: number): number {
  return Math.floor(meters / size);
}

/** Which chunk a world position lives in. Negative-safe (floor, not trunc). */
export function chunkIndexAt(metersX: number, metersZ: number): ChunkCoord {
  return {
    x: floorDiv(metersX, CHUNK_SIZE_METERS),
    z: floorDiv(metersZ, CHUNK_SIZE_METERS),
  };
}

/** `{x}_{z}`, the chunk's segment inside a topic. */
export function chunkKeyOf(chunk: ChunkCoord): string {
  return `${chunk.x}_${chunk.z}`;
}

/**
 * Builds one spatial topic string. Throws on inputs that would produce an
 * unparsable or unsafe topic: a caller that builds one of these controls the
 * wire, and a malformed topic must be a loud bug, not a silent subscription
 * to nothing.
 */
export function buildChunkTopic(
  map: string,
  chunkX: number,
  chunkZ: number,
  channel: ChunkTopicChannel,
): string {
  if (!MAP_SEGMENT_RE.test(map)) {
    throw new Error(`Invalid chunk-topic map segment: '${map}'`);
  }
  if (!Number.isInteger(chunkX) || !Number.isInteger(chunkZ)) {
    throw new Error(`Chunk coordinates must be integers, got (${chunkX}, ${chunkZ})`);
  }
  if (!CHUNK_TOPIC_CHANNELS.includes(channel)) {
    throw new Error(`Invalid chunk-topic channel: '${channel}'`);
  }
  return `world/${map}/chunk/${chunkKeyOf({ x: chunkX, z: chunkZ })}/${channel}`;
}

/** A parsed spatial topic. */
export interface ParsedChunkTopic {
  map: string;
  chunk: ChunkCoord;
  channel: ChunkTopicChannel;
}

/**
 * Parses a topic produced by `buildChunkTopic`. Returns null for anything
 * else — a foreign topic (per-player `game/out/…`, `$CONTROL/…`, a wildcard
 * subscription receipt) is ordinary traffic, not an error.
 */
export function parseChunkTopic(topic: string): ParsedChunkTopic | null {
  const levels = topic.split('/');
  if (levels.length !== 5) return null;
  if (levels[0] !== 'world' || levels[2] !== 'chunk') return null;
  const map = levels[1];
  if (!MAP_SEGMENT_RE.test(map) || TOPIC_UNSAFE_RE.test(topic)) return null;
  const chunkMatch = CHUNK_SEGMENT_RE.exec(levels[3]);
  if (!chunkMatch) return null;
  const channel = levels[4] as ChunkTopicChannel;
  if (!CHUNK_TOPIC_CHANNELS.includes(channel)) return null;
  return {
    map,
    chunk: { x: Number(chunkMatch[1]), z: Number(chunkMatch[2]) },
    channel,
  };
}

/**
 * The 3×3 interest set around one chunk: the occupied chunk plus all eight
 * neighbours. Deterministic order (row-major, north-west first) so two peers
 * computing the same set produce the same array.
 */
export function chunkNeighborhood(centerX: number, centerZ: number): ChunkCoord[] {
  const out: ChunkCoord[] = [];
  for (let dz = -1; dz <= 1; dz += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      out.push({ x: centerX + dx, z: centerZ + dz });
    }
  }
  return out;
}

/** One topic per (neighbour × channel) — the full subscription set's shape. */
export function chunkNeighborhoodTopics(
  map: string,
  centerX: number,
  centerZ: number,
  channels: readonly ChunkTopicChannel[],
): string[] {
  const topics: string[] = [];
  for (const chunk of chunkNeighborhood(centerX, centerZ)) {
    for (const channel of channels) {
      topics.push(buildChunkTopic(map, chunk.x, chunk.z, channel));
    }
  }
  return topics;
}
