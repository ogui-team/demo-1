// File: client/src/1-kernel/procedural/WorldSeedGenerator.ts
// Phase 4 & 5 — Procedural World Seed Engine & Advanced Spatial Hash Queries.
//
// Deterministic multi-octave gradient noise & seed-derivation system backed by
// `WorldSeed`/`SeededRNG` from `0-foundation`. Generates reproducible chunk
// layouts, dungeon room graphs, loot seeds, and monster spawn distributions
// from a single master world seed — every derived value is a pure function of
// (seed, domain, index), so clients and server agree without exchanging state.
//
// Design rules:
//  - Data-driven only: pure number math, no DOM / UI imports.
//  - Deterministic: same seed + domain + index → identical output everywhere.
//  - No Math.random; all randomness flows through SeededRNG.

import { SeededRNG } from '@engine/0-foundation/math/SeededRNG';
import { WorldSeed } from '@engine/0-foundation/foundation/WorldSeed';
import { resolveBiomeWeights, type BiomeWeights } from './BiomeInterpolation';

export type Vec2Like = { x: number; y: number };
export type Vec3Like = { x: number; y: number; z: number };

// ─── Gradient noise (improved Perlin-style) ─────────────────────────────────

const GRADIENTS_2D: ReadonlyArray<{ x: number; y: number }> = [
  { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 },
  { x: 1, y: 1 }, { x: -1, y: 1 }, { x: 1, y: -1 }, { x: -1, y: -1 },
];

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Build a permutation table (size 512 for wrap-safe indexing) seeded by a
 * `SeededRNG`. Deterministic given the same RNG state.
 */
function buildPermutation(rng: SeededRNG): Uint8Array {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) p[i] = i;
  // Fisher-Yates shuffle driven by the deterministic RNG.
  for (let i = 255; i > 0; i -= 1) {
    const j = rng.nextInt(0, i);
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i += 1) perm[i] = p[i & 255];
  return perm;
}

/** Gradient dot for 2D. */
function grad2(hash: number, x: number, y: number): number {
  const g = GRADIENTS_2D[hash & 7];
  return x * g.x + y * g.y;
}

/** 2D coherent noise in [-1, 1]. Deterministic for the given permutation. */
function noise2D(perm: Uint8Array, x: number, y: number): number {
  const X = Math.floor(x) & 255;
  const Y = Math.floor(y) & 255;
  const xf = x - Math.floor(x);
  const yf = y - Math.floor(y);
  const u = fade(xf);
  const v = fade(yf);
  const aa = perm[X + perm[Y]];
  const ab = perm[X + perm[Y + 1]];
  const ba = perm[X + 1 + perm[Y]];
  const bb = perm[X + 1 + perm[Y + 1]];
  const v1 = grad2(aa, xf, yf);
  const v2 = grad2(ba, xf - 1, yf);
  const v3 = grad2(ab, xf, yf - 1);
  const v4 = grad2(bb, xf - 1, yf - 1);
  return lerp(lerp(v1, v2, u), lerp(v3, v4, u), v);
}

// ─── WorldSeedGenerator ─────────────────────────────────────────────────────

/**
 * Output of chunk layout generation.
 */
export interface ChunkLayout {
  readonly chunkX: number;
  readonly chunkZ: number;
  readonly biomeId: number;
  readonly elevation: number;   // 0..1
  readonly moisture: number;    // 0..1
  readonly temperature: number; // 0..1
  readonly treeDensity: number; // 0..1
  readonly rockDensity: number; // 0..1
  readonly featureSeed: number; // for scatter/structure placement
  /**
   * Daggerfall's climate blend: the splat weights temperature × moisture imply.
   * Height and slope are NOT inputs — they are the terrain's job, not the
   * climate's (see `BiomeInterpolation.ts`).
   */
  readonly biomeWeights: BiomeWeights;
}

/**
 * Output of dungeon room-graph generation.
 */
export interface DungeonGraph {
  readonly dungeonId: string;
  readonly seed: number;
  readonly roomCount: number;
  readonly corridorCount: number;
  readonly roomRadii: number[];   // per-room radius (0..1)
  readonly roomPositions: number[]; // flat [x, z, x, z, ...] in [0,1]^2
  readonly adjacency: number[];   // flat [a, b, a, b, ...] edge pairs
}

/**
 * Output of loot-seed derivation.
 */
export interface LootSeed {
  readonly encounterId: string;
  readonly seed: number;
  readonly rarityBias: number; // 0..1
  readonly itemCount: number;
}

/**
 * Output of monster-spawn distribution.
 */
export interface SpawnDistribution {
  readonly zoneId: string;
  readonly seed: number;
  readonly mobCount: number;
  readonly archetypeWeights: number[]; // per-archetype weight (0..1)
  readonly spawnRadius: number; // metres
}

/**
 * Deterministic world-seed engine.
 *
 * Owns one master world seed and derives stable sub-seeds per domain
 * (terrain, dungeon, loot, mob) via `WorldSeed.createRNG`. All procedural
 * output (noise, layouts, graphs, distributions) is a pure function of
 * (seed, domain, index) — identical on client and server.
 */
export class WorldSeedGenerator {
  private readonly worldSeed: number;
  private readonly rng: SeededRNG;
  private readonly perm: Uint8Array;

  /**
   * @param worldSeed  Master seed for the world. Installed into `WorldSeed`
   *                   and used to build the noise permutation table.
   */
  constructor(worldSeed: number) {
    this.worldSeed = SeededRNG.normalizeSeed(worldSeed);
    // Install the world seed into the shared WorldSeed registry. Once any
    // derivation has occurred the seed is frozen, so a second generator with a
    // different seed cannot override it; the first writer wins. This is by
    // design: WorldSeed is a module-level singleton.
    if (!WorldSeed.hasSeed()) {
      WorldSeed.setSeed(this.worldSeed);
    }
    this.rng = SeededRNG.fromSeed(this.worldSeed);
    this.perm = buildPermutation(this.rng);
  }

  /** The master world seed (read-only). */
  get seed(): number {
    return this.worldSeed;
  }

  /** The underlying per-octave noise permutation table (read-only). */
  get permutation(): Uint8Array {
    return this.perm;
  }

  /**
   * Multi-octave fractal Brownian motion (fBm) 2D noise in [0, 1].
   *
   * @param x,z        World coordinates.
   * @param octaves    Number of noise layers (1..8).
   * @param persistence Amplitude decay per octave (0..1).
   * @param lacunarity Frequency multiplier per octave (> 0).
   */
  noise2D(x: number, z: number, octaves = 4, persistence = 0.5, lacunarity = 2.0): number {
    let amplitude = 1;
    let frequency = 1;
    let maxValue = 0;
    let value = 0;
    const octavesClamped = Math.max(1, Math.min(8, Math.floor(octaves)));
    const persistenceClamped = Math.max(0, Math.min(1, persistence));
    const lacunarityClamped = Math.max(0.1, lacunarity);
    for (let i = 0; i < octavesClamped; i += 1) {
      value += noise2D(this.perm, x * frequency, z * frequency) * amplitude;
      maxValue += amplitude;
      amplitude *= persistenceClamped;
      frequency *= lacunarityClamped;
    }
    const n = value / maxValue;
    return (n + 1) * 0.5; // map [-1,1] -> [0,1]
  }

  /** Single-octave noise in [0, 1]. */
  noise1D(x: number, octaves = 1): number {
    return this.noise2D(x, 0, octaves, 0.5, 2.0);
  }

  /**
   * Derive a deterministic sub-seed for a domain + index.
   *
   * Pure: same (domain, index) → identical sub-seed on every client/server.
   */
  deriveSubSeed(domain: string, index: number): number {
    return WorldSeed.derive(domain as any, index);
  }

  /**
   * Create a `SeededRNG` for a domain + index. Independent of all other RNGs.
   */
  createRNG(domain: string, index: number): SeededRNG {
    return WorldSeed.createRNG(domain as any, index);
  }

  // ─── Chunk layout ───────────────────────────────────────────────────────

  /**
   * Generate the layout for a terrain chunk at (chunkX, chunkZ).
   * Pure function of (seed, chunkX, chunkZ).
   */
  getChunkLayout(chunkX: number, chunkZ: number): ChunkLayout {
    const rng = this.createRNG('chunk', chunkX * 7919 + chunkZ);
    const cx = chunkX * 16; // chunk origin in world metres
    const cz = chunkZ * 16;
    const elevation = this.noise2D(cx * 0.05, cz * 0.05, 4, 0.5, 2.0);
    const moisture = this.noise2D(cx * 0.08 + 1000, cz * 0.08 + 1000, 3, 0.6, 2.0);
    const temperature = this.noise2D(cx * 0.06 - 500, cz * 0.06 - 500, 3, 0.6, 2.0);
    const treeDensity = this.noise2D(cx * 0.1, cz * 0.1, 2, 0.7, 2.0);
    const rockDensity = this.noise2D(cx * 0.12 + 333, cz * 0.12 + 333, 2, 0.7, 2.0);
    const biomeId = Math.floor(
      (this.noise2D(cx * 0.03, cz * 0.03, 2, 0.8, 2.0) * 7)
    );
    const featureSeed = this.deriveSubSeed('chunk_feature', chunkX * 7919 + chunkZ);
    const biomeWeights = resolveBiomeWeights({ temperature, moisture });
    return {
      chunkX,
      chunkZ,
      biomeId,
      elevation,
      moisture,
      temperature,
      treeDensity,
      rockDensity,
      featureSeed,
      biomeWeights,
    };
  }

  // ─── Dungeon room graph ─────────────────────────────────────────────────

  /**
   * Generate a dungeon room graph for a dungeon id.
   * Pure function of (seed, dungeonId).
   */
  getDungeonGraph(dungeonId: string): DungeonGraph {
    const rng = this.createRNG('dungeon', this.hashString(dungeonId));
    const roomCount = rng.nextInt(4, 12);
    const corridorCount = Math.max(0, roomCount - 1) + rng.nextInt(0, 3);
    const roomRadii: number[] = [];
    const roomPositions: number[] = [];
    const adjacency: number[] = [];
    const placed: { x: number; z: number; r: number }[] = [];
    const placeRoom = (rng: SeededRNG): { x: number; z: number; r: number } | null => {
      const attempts = 8;
      const baseR = 0.06 + rng.nextFloat() * 0.06; // 0.06..0.12
      for (let a = 0; a < attempts; a += 1) {
        const x = rng.nextFloat();
        const z = rng.nextFloat();
        let collides = false;
        for (const p of placed) {
          const dx = x - p.x;
          const dz = z - p.z;
          const minDist = p.r + baseR + 0.03;
          if (dx * dx + dz * dz < minDist * minDist) {
            collides = true;
            break;
          }
        }
        if (!collides) return { x, z, r: baseR };
      }
      return null;
    };
    for (let i = 0; i < roomCount; i += 1) {
      const room = placeRoom(rng);
      if (!room) break;
      placed.push(room);
      roomRadii.push(room.r);
      roomPositions.push(room.x, room.z);
    }
    // Chain rooms into a corridor graph, plus a few extra edges.
    for (let i = 1; i < placed.length; i += 1) {
      adjacency.push(i - 1, i);
    }
    // Add a few extra random edges (only if we have at least 2 rooms).
    if (placed.length >= 2) {
      const maxExtra = Math.min(3, placed.length);
      for (let e = 0; e < maxExtra; e += 1) {
        const a = rng.nextInt(0, placed.length - 1);
        let b = rng.nextInt(0, placed.length - 1);
        if (b >= a) b = (b + 1) % placed.length;
        adjacency.push(a, b);
      }
    }
    return {
      dungeonId,
      seed: this.deriveSubSeed('dungeon', this.hashString(dungeonId)),
      roomCount: placed.length,
      corridorCount: adjacency.length / 2,
      roomRadii,
      roomPositions,
      adjacency,
    };
  }

  // ─── Loot seed ────────────────────────────────────────────────────────────

  /**
   * Derive loot parameters for an encounter.
   * Pure function of (seed, encounterId).
   */
  getLootSeed(encounterId: string): LootSeed {
    const rng = this.createRNG('loot', this.hashString(encounterId));
    const rarityBias = rng.nextFloat();
    const itemCount = rng.nextInt(1, 6);
    return {
      encounterId,
      seed: this.deriveSubSeed('loot', this.hashString(encounterId)),
      rarityBias,
      itemCount,
    };
  }

  // ─── Mob spawn distribution ─────────────────────────────────────────────

  /**
   * Derive a mob-spawn distribution for a zone.
   * Pure function of (seed, zoneId).
   */
  getSpawnDistribution(zoneId: string): SpawnDistribution {
    const rng = this.createRNG('mob', this.hashString(zoneId));
    const archetypeCount = 5;
    const weights: number[] = [];
    let total = 0;
    for (let i = 0; i < archetypeCount; i += 1) {
      const w = rng.nextFloat();
      weights.push(w);
      total += w;
    }
    const normalized = weights.map((w) => w / total);
    const mobCount = rng.nextInt(2, 12);
    const spawnRadius = 8 + rng.nextFloat() * 12; // 8..20 m
    return {
      zoneId,
      seed: this.deriveSubSeed('mob', this.hashString(zoneId)),
      mobCount,
      archetypeWeights: normalized,
      spawnRadius,
    };
  }

  // ─── internals ────────────────────────────────────────────────────────────

  private hashString(text: string): number {
    let h = 0x811c_9dc5;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x0100_0193);
    }
    return h >>> 0;
  }
}

export const worldSeedGenerator = new WorldSeedGenerator(0x9e37_79b9);
