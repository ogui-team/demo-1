// File: test/render/TerrainChunkStreaming.test.ts
//
// THE STREAMING SELF-TESTS, MADE EXECUTABLE
// ------------------------------------------
// Both self-test modules exist and are correct. Neither was ever RUN by anything:
// they are plain modules exporting `run…SelfTest()`, and the client vitest
// environment does not pick them up. Each one says so in its own header.
//
// That stopped mattering while the pipeline was unwired — an unwired subsystem
// has no failures to catch. It stopped mattering the moment the pipeline was
// assembled into a world, and immediately: the first integration run had a real
// bug in `TerrainChunkRenderer` (a chunk's index range was always the finest
// tier's, so coarse chunks read vertices out of the NEXT chunk's shared buffer)
// that no test in the repository could have found, because none of them import
// the renderer.
//
// Each case becomes its own `it`, so a failure names itself. Collapsing the whole
// self-test into one `expect(result.passed).toBe(true)` would have been a third
// green check that says nothing, which is the exact failure mode this file exists
// to end.

import { describe, expect, it } from 'vitest';
import {
  runTerrainChunkPoolSelfTest,
  type SelfTestResult,
} from '@engine/2-systems/render/world/terrain/TerrainChunkPool.selftest';
import { runTerrainResidencyPolicySelfTest } from '@engine/2-systems/render/world/terrain/TerrainResidencyPolicy.selftest';

/**
 * Turn a self-test result into individual `it` blocks.
 *
 * Declared through a helper rather than inline so both suites read identically —
 * the two modules were written by different hands and a difference in harness is
 * noise when the thing being checked is the pool and the policy.
 */
function describeSelfTest(name: string, run: () => SelfTestResult | { passed: boolean; cases: readonly { name: string; passed: boolean; detail: string }[]; summary: string }): void {
  const result = run();
  describe(name, () => {
    it(result.summary, () => {
      expect(result.passed).toBe(true);
    });
    for (const entry of result.cases) {
      it(entry.name, () => {
        // The detail travels with the assertion on purpose: several of these
        // cases exist precisely to print a number that should not have been
        // reachable, and "expected false, got true" without it costs a rerun.
        expect(entry.passed, entry.detail).toBe(true);
      });
    }
  });
}

describeSelfTest('TerrainChunkPool', () => runTerrainChunkPoolSelfTest(64));
describeSelfTest('TerrainResidencyPolicy', () => runTerrainResidencyPolicySelfTest());