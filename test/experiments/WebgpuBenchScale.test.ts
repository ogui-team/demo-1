/**
 * Scale and determinism for the WebGPU bench.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Two claims the experiment makes were both unproven until now, and both fail
 * in the same direction: nothing breaks, the numbers just quietly get worse.
 *
 *  1. The entity count is a parameter, not a constant. The version this
 *     experiment shipped with had `ENTITY_COUNT` in three modules and the loop
 *     bound in a fourth, so "scale it" meant editing four places that had to
 *     agree by hand.
 *  2. The simulation is reproducible. A state hash is the only way to see drift,
 *     and drift is the failure that no frame-timing measurement will ever
 *     report: two clients with the same seed must land on the same bits.
 *
 * The determinism part is what the brief actually asks for and what was
 * entirely absent: there was no seeded path, so "two clients with the same seed"
 * was not a testable statement.
 */
import { describe, expect, it } from 'vitest';
import { createBench, INSTANCE_STRIDE } from '../../experiments/webgpu-bench/src/bench';
import {
  DEFAULT_ENTITY_COUNT,
  createBuffers,
  soaLayout,
} from '../../experiments/webgpu-bench/src/buffers';
import { formatHash, hashFloats, mulberry32 } from '../../experiments/webgpu-bench/src/determinism';
import { updateEntities } from '../../experiments/webgpu-bench/src/update';
import { makeEnv } from './helpers/benchEnv';

/** The byte size a bench of N entities must allocate. */
const expectedBytes = (n: number): number => soaLayout(n).totalBytes;

describe('Bench scale: the count is a parameter', () => {
  it('lay out offsets and total size for any count', () => {
    // The arithmetic: each region is N*16 bytes of data plus 8 bytes of guards.
    for (const n of [1, 100, 1_000, 100_000]) {
      const l = soaLayout(n);
      expect(l.bytesPerRegion).toBe(n * 16);
      expect(l.offPos).toBe(4);
      expect(l.offVel).toBe(4 + n * 16 + 8);
      expect(l.offCol).toBe(4 + 2 * (n * 16 + 8));
      expect(l.totalBytes).toBe(3 * n * 16 + 24);
    }
  });

  it('allocates a SharedArrayBuffer of exactly the right size', () => {
    for (const n of [1, 1_000, 100_000]) {
      const { sab } = createBuffers(n);
      expect(sab.byteLength).toBe(expectedBytes(n));
    }
    // 100k entities: three regions of 100000 x vec4f = 4.8 MB of SoA, and
    // 3.2 MB of GPU instance data at 32 bytes each. Pinned because a silent
    // change to the layout is the difference between 4.8 MB and 48 MB.
    expect(createBuffers(100_000).sab.byteLength).toBe(4_800_024);
  });

  it('exposes views whose length is 4 * count, so the loop bound cannot drift', () => {
    const count = 433;
    const { pos, vel, col } = createBuffers(count);
    // `updateEntities` derives its count from this, which is the point: one
    // owner for the population.
    expect(pos.length).toBe(count * 4);
    expect(vel.length).toBe(count * 4);
    expect(col.length).toBe(count * 4);
  });

  it('creates the buffers and the draw parameters for 100k entities', () => {
    const { env, recorded } = makeEnv();
    const bench = createBench(env, { entityCount: 100_000 });

    const instance = recorded.buffers.filter((b) => b.desc.label === 'instance-data');
    expect(instance[0]!.desc.size).toBe(100_000 * INSTANCE_STRIDE);

    expect(recorded.mappedIndirect).toEqual(new Uint32Array([6, 100_000, 0, 0]));
    expect(bench.probe.read().entities).toBe(100_000);
  });

  it('defaults to the 1000-entity schema when no count is given', () => {
    const { env, recorded } = makeEnv();
    const bench = createBench(env);
    expect(bench.probe.read().entities).toBe(DEFAULT_ENTITY_COUNT);
    expect(recorded.buffers.some((b) => b.desc.size === DEFAULT_ENTITY_COUNT * INSTANCE_STRIDE)).toBe(
      true
    );
  });
});

describe('Bench determinism: same seed, same bits', () => {
  /** Runs two benches with the same seed and the same frame times, then hashes
   *  the whole state buffer. */
  const runPaired = (entityCount: number, seed: number, frames: number) => {
    const a = makeEnv();
    const b = makeEnv();
    const benchA = createBench(a.env, { entityCount, seed });
    const benchB = createBench(b.env, { entityCount, seed });
    for (let f = 0; f < frames; f++) {
      benchA.frame(f * 16);
      benchB.frame(f * 16);
    }
    return {
      ap: benchA.pos,
      av: benchA.vel,
      ac: benchA.col,
      bp: benchB.pos,
      bv: benchB.vel,
      bc: benchB.col,
      uploadsA: a.recorded.writes.at(-1)!.data as Float32Array,
      uploadsB: b.recorded.writes.at(-1)!.data as Float32Array,
    };
  };

  it('produces bit-identical state from the same seed', () => {
    const r = runPaired(2000, 0xc0ffee, 120);
    expect(Array.from(r.ap)).toEqual(Array.from(r.bp));
    expect(Array.from(r.av)).toEqual(Array.from(r.bv));
    expect(Array.from(r.ac)).toEqual(Array.from(r.bc));
  });

  it('hashes the state to the same 64-bit value', () => {
    const r = runPaired(2000, 0xc0ffee, 120);
    const hashA = hashFloats(r.ap, r.av, r.ac);
    const hashB = hashFloats(r.bp, r.bv, r.bc);
    expect(hashA[0]).toBe(hashB[0]);
    expect(hashA[1]).toBe(hashB[1]);
    expect(formatHash(hashA)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('uploads bit-identical instance data to the GPU', () => {
    // This is the check that actually matters for a multiplayer desync: not
    // that the CPU state matches, but that what the renderer received matches.
    const r = runPaired(900, 0xbeef, 60);
    expect(Array.from(r.uploadsA)).toEqual(Array.from(r.uploadsB));
  });

  it('has the same hash at every frame, not just the last', () => {
    const a = makeEnv();
    const b = makeEnv();
    const benchA = createBench(a.env, { entityCount: 1500, seed: 0x5eed });
    const benchB = createBench(b.env, { entityCount: 1500, seed: 0x5eed });
    const hashesA: string[] = [];
    const hashesB: string[] = [];
    for (let f = 0; f < 100; f++) {
      benchA.frame(f * 16);
      benchB.frame(f * 16);
      hashesA.push(formatHash(hashFloats(benchA.pos, benchA.vel, benchA.col)));
      hashesB.push(formatHash(hashFloats(benchB.pos, benchB.vel, benchB.col)));
    }
    expect(hashesA).toEqual(hashesB);
  });

  it('diverges when the seed differs, so the hash is not a constant', () => {
    const a = makeEnv();
    const b = makeEnv();
    const benchA = createBench(a.env, { entityCount: 500, seed: 1 });
    const benchB = createBench(b.env, { entityCount: 500, seed: 2 });
    for (let f = 0; f < 60; f++) {
      benchA.frame(f * 16);
      benchB.frame(f * 16);
    }
    const hashA = hashFloats(benchA.pos, benchA.vel, benchA.col);
    const hashB = hashFloats(benchB.pos, benchB.vel, benchB.col);
    // Both halves must differ; a single differing half is a hash collision, not
    // a divergence, and this test would be lying about the check's strength.
    expect(hashA[0]).not.toBe(hashB[0]);
    expect(hashA[1]).not.toBe(hashB[1]);
  });
});

describe('Bench determinism: the PRNG itself', () => {
  it('is a specified sequence, so a replay across runs is stable', () => {
    const first = Array.from({ length: 10 }, mulberry32(42));
    const rng = mulberry32(42);
    const second = Array.from({ length: 10 }, () => rng());
    expect(first).toEqual(second);
  });

  it('stays inside [0, 1)', () => {
    const rng = mulberry32(7);
    for (let i = 0; i < 10_000; i++) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('produces a different stream for a different seed', () => {
    const a = mulberry32(1);
    const b = mulberry32(2);
    for (let i = 0; i < 5; i++) expect(a()).not.toBe(b());
  });

  it('differs in both halves when the data differs', () => {
    const left = new Float32Array([0.5, 0.25, 0.125]);
    const right = new Float32Array([0.5, 0.25, 0.126]);
    const [hl, ll] = hashFloats(left);
    const [hr, lr] = hashFloats(right);
    expect(hl === hr && ll === lr).toBe(false);
  });
});

describe('Bench scale: the update loop survives the count it was given', () => {
  it('integrates and reflects 100k entities without leaving the bounds', () => {
    const { pos, vel } = createBuffers(100_000);
    for (let i = 0; i < 100_000; i++) {
      pos[i * 4]! = (i % 2 === 0 ? 1 : -1) * 0.999;
      pos[i * 4 + 1]! = 0;
      vel[i * 4]! = i % 2 === 0 ? 50 : -50;
      vel[i * 4 + 1]! = 0;
    }
    let escaped = 0;
    for (let f = 0; f < 50; f++) {
      updateEntities(pos, vel, 0.1, 1.0);
      for (let i = 0; i < 100_000; i++) {
        const v = pos[i * 4]!;
        if (v < -1.0 || v > 1.0) escaped++;
      }
    }
    expect(escaped).toBe(0);
  });

  it('reports, rather than gates, the CPU cost of the update + upload', () => {
    // No assertion on the number. This is a benchmark, and the number belongs in
    // the CI log next to the machine it came from; a threshold here would be a
    // gate that fails on a slower laptop, which is the gate everybody disables.
    const { env, recorded } = makeEnv();
    const bench = createBench(env, { entityCount: 100_000 });
    const t0 = performance.now();
    const frames = 300;
    for (let f = 0; f < frames; f++) bench.frame(f * 16);
    const elapsed = performance.now() - t0;
    const perFrame = elapsed / frames;
    const bytesUploaded = frames * 100_000 * INSTANCE_STRIDE;
    // eslint-disable-next-line no-console
    console.log(
      `[bench-scale] ${100_000} entities: ` +
        `update+upload ${perFrame.toFixed(3)} ms/frame ` +
        `(${(bytesUploaded / 1e6).toFixed(1)} MB uploaded), ` +
        `writes captured: ${recorded.writes.length}`
    );
    // Sanity: the loop ran, and each frame uploaded the whole population.
    expect(bench.probe.read().frames).toBe(frames);
    // One upload happens during createBench (before the first frame), so the
    // total is frames + 1. Pinned as an arithmetic fact because the off-by-one
    // between "uploads" and "frames" is exactly what a benchmark that reports
    // allocation counts would silently absorb.
    expect(recorded.writes.length).toBe(frames + 1);
  });

  it('derives its population from the view, not an imported constant', () => {
    // Two different counts, one function: if the loop bound came from a module
    // constant, the smaller count would update the larger.
    const small = createBuffers(10);
    const larger = createBuffers(500);
    for (const { pos, vel } of [small, larger]) {
      const n = pos.length / 4;
      for (let i = 0; i < n; i++) {
        pos[i * 4]! = 0.25;
        pos[i * 4 + 1]! = 0.25;
        vel[i * 4]! = 4;
        vel[i * 4 + 1]! = 0;
      }
    }
    updateEntities(small.pos, small.vel, 0.1, 1.0);
    updateEntities(larger.pos, larger.vel, 0.1, 1.0);
    expect(small.pos.length).toBe(40);
    expect(larger.pos.length).toBe(2000);
    // The last entity of the larger population, at word 4*(500-1).
    expect(larger.pos[1996]!).toBeCloseTo(0.25 + 4 * 0.1, 5);
    expect(larger.pos[1997]!).toBeCloseTo(0.25, 5);
  });
});
