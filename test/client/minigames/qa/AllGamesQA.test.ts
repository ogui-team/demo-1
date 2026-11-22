// @vitest-environment happy-dom
/**
 * AllGamesQA.test.ts — Quality control for all 52 minigames.
 *
 * Scores every game on a 0-10 scale across lifecycle, disposal, playability,
 * and contract dimensions. Games below the pass threshold (8/10) fail with
 * per-game feedback so the implementing agent can iterate.
 */

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { MINIGAME_QUADRANTS } from '@engine/games/minigames/ALL_ACTION_52_GAMES';
import { scoreGame } from '@engine/games/minigames/qa/game-scorer';
import type { QAResult } from '@engine/games/minigames/qa/qa-types';
import { installAudioContextStub } from '../audioContextStub';

// Every game constructs an AudioEngine (the audio wiring); happy-dom has no
// Web Audio, so the stub must be installed before any game is constructed.
installAudioContextStub();

const results: QAResult[] = [];
const QA_ENTRIES = MINIGAME_QUADRANTS.flatMap((quadrant, quadrantIndex) =>
  quadrant.games.map((entry, index) => ({
    entry,
    quadrant: quadrantIndex + 1,
    index: index + 1,
  })),
);

beforeAll(() => {
  vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
  vi.spyOn(THREE.Material.prototype, 'dispose');
});

afterAll(() => {
  vi.restoreAllMocks();
  // Print the scoreboard after all games have been evaluated.
  // eslint-disable-next-line no-console
  console.log('\n=== QA Scoreboard (all 52 games) ===');
  for (const r of results.sort((a, b) => (a.quadrant - b.quadrant) || (a.index - b.index))) {
    const mark = r.passed ? 'PASS' : 'FAIL';
    // eslint-disable-next-line no-console
    console.log(
      `  Q${r.quadrant} G${r.index} (${r.gameId}) — ${r.total}/${r.maxTotal} [${mark}]  ${r.label}`,
    );
    for (const fb of r.feedback) {
      // eslint-disable-next-line no-console
      console.log(`      • ${fb}`);
    }
  }
  // eslint-disable-next-line no-console
  console.log(`=== ${results.filter((r) => r.passed).length}/${results.length} games at or above threshold ===\n`);
});

describe('All 52 minigames QA', () => {
  for (const { entry, quadrant, index } of QA_ENTRIES) {
    it(`Q${quadrant} game ${index} (${entry.id}) reaches QA threshold`, () => {
      const game = entry.create();
      const result = scoreGame(game, entry.label, quadrant, index);
      results.push(result);

      expect(result.total).toBeGreaterThanOrEqual(8);
      expect(result.passed).toBe(true);
      // Lifecycle must be perfect: setup/tick/teardown all work.
      expect(result.dimensions.find((d) => d.dimension === 'lifecycle')!.score).toBe(3);
      // Disposal must register resources and clear the scene.
      expect(result.dimensions.find((d) => d.dimension === 'disposal')!.score).toBeGreaterThanOrEqual(2);
    });
  }
});
