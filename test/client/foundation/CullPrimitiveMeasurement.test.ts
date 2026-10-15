import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FrustumCuller } from '@engine/0-foundation/foundation/gpu/FrustumCuller'

/**
 * CULL-PRIMITIVE MEASUREMENT — is the branchless culler actually faster than
 * the live path?
 *
 * WHY A MEASUREMENT AND NOT A WIRE-UP
 * -----------------------------------
 * `FrustumCuller` is the CPU reference for a GPU cull that cannot run on
 * WebGL2. Wiring it into the live `CullingSystem._updateFrustumCulling` loop
 * *sounds* like the performance win it was built for — but that loop is a
 * per-object `Map` walk that also writes `object.visible` per entry, while
 * the culler is a struct-of-arrays batch that compacts indices. The shapes do
 * not match, and "a primitive that looks faster per test" has burned this repo
 * before: the doctrine's rule is that a change is done when a measurement
 * proves it, and a fake optimization that reads as a real one is worse than no
 * change because it spends the review.
 *
 * So this measures the three honest comparisons at the engine's real entry
 * counts — 665 (the chunked frontier props), 8 169 (256 m chunks), 15 512
 * (the un-chunked figure from the 2026-10-10 pass) — and reports which shape
 * wins, by how much, and against the `cullPassWarnMs` budget of 2.5 ms.
 *
 * The numbers are printed rather than asserted with a hard threshold on
 * purpose: a wall-clock assertion in CI is a flake machine, and the point of
 * this file is the NUMBER for the wiring decision, not a gate.
 */

/** Entry counts from the real frontier measurements in the doctrine history. */
const SCENARIOS: ReadonlyArray<{ name: string; count: number }> = [
  { name: 'chunked props (665)', count: 665 },
  { name: '256 m chunks (8169)', count: 8169 },
  { name: 'un-chunked (15512)', count: 15512 },
];

/** A realistic world: entries scattered over ±5 km with a 60° FOV camera. */
function buildScenario(count: number): {
  camera: THREE.PerspectiveCamera;
  projMatrix: THREE.Matrix4;
  centers: Float32Array;
  spheres: THREE.Sphere[];
  radii: Float32Array;
} {
  const centers = new Float32Array(count * 3);
  const radii = new Float32Array(count);
  const spheres: THREE.Sphere[] = [];
  let seed = 0x2f6e2b1;
  const random = (): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let index = 0; index < count; index += 1) {
    // Deterministic scatter, not Math.random: a benchmark whose input moves
    // between runs measures the input, not the code.
    const x = (random() * 2 - 1) * 5000;
    const y = random() * 120;
    const z = (random() * 2 - 1) * 5000;
    const radius = 0.5 + random() * 6;
    centers[index * 3] = x;
    centers[index * 3 + 1] = y;
    centers[index * 3 + 2] = z;
    radii[index] = radius;
    spheres.push(new THREE.Sphere(new THREE.Vector3(x, y, z), radius));
  }

  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 12000);
  camera.position.set(0, 40, 0);
  camera.lookAt(0, 40, -1);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return {
    camera,
    projMatrix: camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse),
    centers,
    spheres,
    radii,
  };
}

/** Runs `fn` until at least `minMs` has elapsed, returning per-call milliseconds. */
function timePerCall(fn: () => void, minMs = 120): number {
  // Warm-up: the first calls pay for JIT, tiering and cache misses, and a
  // benchmark that measures those measures its own first iteration.
  for (let warmup = 0; warmup < 3; warmup += 1) fn();
  const start = performance.now();
  let calls = 0;
  let elapsed = 0;
  while (elapsed < minMs) {
    fn();
    calls += 1;
    elapsed = performance.now() - start;
  }
  return elapsed / calls;
}

/**
 * Where the measurement writes, since the vitest config swallows stdout.
 * The OS temp directory, not the repo: a run artifact committed by accident
 * is a file nobody can trace back to this test.
 */
const MEASUREMENT_FILE = process.env.CULL_MEASUREMENT_FILE
  ?? join(tmpdir(), 'cull-measurement.txt');

describe('cull primitive measurement', () => {
  it('writes a fresh measurement file for this run', () => {
    try {
      writeFileSync(MEASUREMENT_FILE, `# cull-primitive measurement ${new Date().toISOString()}\n`);
    } catch {
      // Read-only workspace: the assertions below still hold.
    }
  });

  for (const scenario of SCENARIOS) {
    it(`reports the per-pass cost at ${scenario.name}`, () => {
      const { camera, projMatrix, centers, spheres, radii } = buildScenario(scenario.count);
      const posX = new Float32Array(scenario.count);
      const posY = new Float32Array(scenario.count);
      const posZ = new Float32Array(scenario.count);
      for (let index = 0; index < scenario.count; index += 1) {
        posX[index] = centers[index * 3];
        posY[index] = centers[index * 3 + 1];
        posZ[index] = centers[index * 3 + 2];
      }

      // (a) THE LIVE PATH: THREE.Frustum.intersectsSphere per entry, which is
      //     what `_updateFrustumCulling` calls today.
      const frustum = new THREE.Frustum().setFromProjectionMatrix(projMatrix);
      const rawProj = projMatrix.elements;
      const liveMs = timePerCall(() => {
        for (let index = 0; index < scenario.count; index += 1) {
          if (frustum.intersectsSphere(spheres[index])) {
            // The live loop's commit: this is the branch the culler replaces
            // with a compaction, so the measurement has to pay for it too or
            // it is comparing the test and not the pass.
            spheres[index].radius += 0;
          }
        }
      });

      // (b) THE CULLER'S TEST: same per-object loop, `testAabb` instead of
      //     THREE's Plane-object method chain.
      const culler = new FrustumCuller(scenario.count);
      culler.setFromClipSpace(rawProj);
      const testMs = timePerCall(() => {
        for (let index = 0; index < scenario.count; index += 1) {
          if (culler.testAabb(posX[index], posY[index], posZ[index], radii[index]) !== 0) {
            radii[index] += 0;
          }
        }
      });

      // (c) THE FULL CULLER PASS: SoA batch cull + compaction, then the same
      //     visibility write the live loop performs, driven off the indices.
      const fullMs = timePerCall(() => {
        const visible = culler.cullSoA(posX, posY, posZ, radii, scenario.count);
        const indices = culler.visibleIndices;
        for (let write = 0; write < visible; write += 1) {
          const index = indices[write];
          radii[index] += 0;
        }
      });

      // The camera and the frustum must agree on what is visible, or the
      // comparison above is comparing two different questions. This is also
      // the parity the WGSL shader is supposed to preserve.
      const culledByCuller = new Set<number>();
      const visibleCount = culler.cullSoA(posX, posY, posZ, radii, scenario.count);
      for (let write = 0; write < visibleCount; write += 1) {
        culledByCuller.add(culler.visibleIndices[write]);
      }
      let mismatches = 0;
      for (let index = 0; index < scenario.count; index += 1) {
        const live = frustum.intersectsSphere(spheres[index]);
        if (live !== culledByCuller.has(index)) mismatches += 1;
      }

      // The config swallows `console.log`, and a measurement nobody can read
      // is not a measurement. Written to a file next to the run.
      const line =
        `[cull-measure] ${scenario.name}: n=${scenario.count} `
        + `live=${liveMs.toFixed(3)}ms testAabb=${testMs.toFixed(3)}ms full=${fullMs.toFixed(3)}ms `
        + `| test speedup=${(liveMs / Math.max(testMs, 1e-6)).toFixed(2)}x `
        + `full speedup=${(liveMs / Math.max(fullMs, 1e-6)).toFixed(2)}x `
        + `| visible=${visibleCount}/${scenario.count} disagreements=${mismatches} `
        + `| budget 2.5ms: ${liveMs < 2.5 ? 'live OK' : 'live OVER'} / ${fullMs < 2.5 ? 'culler OK' : 'culler OVER'}`;
      try {
        writeFileSync(MEASUREMENT_FILE, `${line}\n`, { flag: 'a' });
      } catch {
        // A read-only workspace must not fail the measurement; the
        // assertions below still hold.
      }

      // The ONE assertion that is a correctness gate rather than a
      // performance claim: the two implementations must agree on every
      // entry. If they do not, the culler cannot replace the live test no
      // matter how fast it is — a faster wrong answer is the exact failure
      // mode the doctrine lists for the origin-shape bug family.
      expect(mismatches).toBe(0);
      // And the culler must actually be culling something, or the parity
      // above is 100% agreement on an all-visible world.
      expect(visibleCount).toBeGreaterThan(0);
      expect(visibleCount).toBeLessThan(scenario.count);
    });
  }
});
