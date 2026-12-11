// @vitest-environment happy-dom
//
// openEditor touches the DOM (dock roots, viewport rebind), so this file
// needs the browser environment — same empirical marker as the sibling
// UICompositionCoordinator suites.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { UICompositionCoordinator } from '../../../../client/src/4-runtime/ui/UICompositionCoordinator';
import { levelClock } from '../../../../client/src/4-runtime/runtime/foundation/LevelClock';

function buildCoordinator(): UICompositionCoordinator {
  const config = {
    mainMenu: {
      clearActiveLevel: vi.fn(),
      stopMusic: vi.fn(),
      setEngineMode: vi.fn(),
      log: vi.fn(),
      configureEditorFeatures: vi.fn(),
      getHasActiveLevel: () => true,
      buildEditorPreviewLevel: vi.fn(),
      closeSessionForEditorTransition: vi.fn(),
    },
    keyboard: {
      isInGame: () => false,
      setEngineMode: vi.fn(),
    },
    dockLayout: { setEditorMode: vi.fn() },
    transitionGuard: { arm: vi.fn(), releaseInputLock: vi.fn() },
  } as unknown as ConstructorParameters<typeof UICompositionCoordinator>[0];
  return new UICompositionCoordinator(config);
}

describe('UICompositionCoordinator — openEditor level-clock isolation', () => {
  afterEach(() => {
    levelClock.reset();
  });

  it('resets level time on every Play → Editor entry (5 consecutive cycles stay at zero)', async () => {
    const coordinator = buildCoordinator();

    for (let cycle = 0; cycle < 5; cycle += 1) {
      // Simulate a play session: level mounted, clock running, time elapsed.
      levelClock.reset();
      levelClock.start();
      levelClock.tick(0.05);
      levelClock.tick(0.05);
      expect(levelClock.getElapsedSeconds()).toBeCloseTo(0.1, 9);
      expect(levelClock.isRunning()).toBe(true);

      await coordinator.openEditor();

      // No play time leaks into the editor, and repeated cycles cannot
      // accumulate a stale running clock.
      expect(levelClock.getElapsedSeconds()).toBe(0);
      expect(levelClock.isRunning()).toBe(false);
    }
  });
});
