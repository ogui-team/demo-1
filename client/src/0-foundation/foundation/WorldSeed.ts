/**
 * World Seed — the single source of truth for deterministic world generation.
 *
 * PURPOSE
 * -------
 * Every procedural system (terrain, scatter, loot, mob placement, structure
 * layout) must draw randomness from ONE seed so that the same seed yields the
 * same world on every client and on the server. Before this existed, each
 * generator pulled its own `Math.random()` or a locally-owned seed, so the
 * terrain, the vegetation and the loot disagreed about which world they were
 * in — and no two runs ever matched.
 *
 * This module owns the active seed and derives stable sub-seeds per domain
 * (terrain, scatter, loot, …). Derivation is a pure hash of (seed, kind, index),
 * so a chunk's scatter seed never depends on the order chunks were generated in,
 * and a forked `SeededRNG` lets a subsystem draw a sequence without disturbing
 * anyone else's stream.
 *
 * Lifecycle:
 *  1. `setSeed(seed)` — installs the seed. Allowed until the first `derive()` /
 *     `createRNG()` call; after that the seed is FROZEN so no subsystem can
 *     silently retune generation mid-session.
 *  2. `getSeed()` / `hasSeed()` — observe.
 *  3. `derive(kind, index)` / `createRNG(kind, index)` — obtain a deterministic
 *     sub-seed or a ready RNG for a domain.
 *
 * Layer rule: this file lives in 0-foundation and imports only from
 * 0-foundation (SeededRNG). No upward dependencies.
 */

import { SeededRNG } from '../math/SeededRNG';

/** A domain that draws randomness from the world seed. */
export type WorldSeedKind =
  | 'terrain'
  | 'scatter'
  | 'loot'
  | 'mob'
  | 'structure'
  | 'weather'
  | string;

/** The seed is FROZEN once any derivation has occurred. */
const FROZEN_MESSAGE = 'WorldSeed is frozen: the seed cannot be changed after generation has begun.';

let seed: number | null = null;
let frozen = false;

/** Hash a string to a 32-bit value deterministically (FNV-1a). */
function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Mix seed + kind + index into a stable 32-bit sub-seed. */
function deriveSeed(base: number, kind: WorldSeedKind, index: number): number {
  let h = hashString(kind) ^ (base >>> 0);
  h = Math.imul(h ^ (index >>> 0), 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export const WorldSeed = {
  /** The active seed, or null when none has been set. */
  getSeed(): number | null {
    return seed;
  },

  /** True once a seed has been installed. */
  hasSeed(): boolean {
    return seed !== null;
  },

  /**
   * Install the world seed.
   *
   * Throws if the seed is already frozen (generation has begun). Call this
   * exactly once at world creation, before any system draws from it.
   */
  setSeed(value: number): void {
    if (frozen) {
      throw new Error(FROZEN_MESSAGE);
    }
    seed = SeededRNG.normalizeSeed(value);
  },

  /**
   * Derive a deterministic 32-bit sub-seed for a domain and index.
   *
   * Pure: the same (seed, kind, index) always returns the same sub-seed, and
   * the result does not depend on how many other derivations happened before.
   * Throws when no seed has been set.
   */
  derive(kind: WorldSeedKind, index: number): number {
    if (seed === null) {
      throw new Error('WorldSeed: no seed has been set. Call WorldSeed.setSeed() first.');
    }
    frozen = true;
    return deriveSeed(seed, kind, index);
  },

  /**
   * Create a `SeededRNG` seeded from a deterministic sub-seed for (kind, index).
   *
   * The returned generator is an independent fork: advancing it never affects
   * any other RNG, and the same (seed, kind, index) always produces the same
   * sequence.
   */
  createRNG(kind: WorldSeedKind, index: number): SeededRNG {
    return SeededRNG.fromSeed(this.derive(kind, index));
  },

  /** Reset all state (tests / hot-reload only). */
  _resetForTesting(): void {
    seed = null;
    frozen = false;
  },
} as const;
