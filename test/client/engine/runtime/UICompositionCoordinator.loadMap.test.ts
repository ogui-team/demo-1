// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { Group } from 'three';
import { UICompositionCoordinator } from '../../../../client/src/4-runtime/ui/UICompositionCoordinator';
import * as Engine from '../../../../client/src/4-runtime/runtime/foundation/Engine';
import type { InputRouter } from '@engine/1-kernel/core/public-api';

function buildCoordinator(overrides: Record<string, unknown> = {}): UICompositionCoordinator {
  const config = {
    mainMenu: {
      builtInMaps: new Set(['forest_arena', 'map_default']),
      clearActiveLevel: vi.fn(),
      stopMusic: vi.fn(),
      buildBuiltInMap: vi.fn(() => null as unknown as Group),
      setActiveLevelGroup: vi.fn(),
      loadSavedMap: vi.fn(() => Promise.resolve()),
      setEngineMode: vi.fn(),
      log: vi.fn(),
    },
    keyboard: {
      isInGame: () => false,
      canSwitchModes: () => true,
      setEngineMode: vi.fn(),
    },
    dockLayout: { setEditorMode: vi.fn() },
    transitionGuard: { arm: vi.fn(), releaseInputLock: vi.fn() },
    ...overrides,
  } as unknown as ConstructorParameters<typeof UICompositionCoordinator>[0];
  return new UICompositionCoordinator(config);
}

describe('UICompositionCoordinator — loadMap disposal and loading context', () => {
  let loadingContextCalls: { loading: boolean }[] = [];

  beforeEach(() => {
    loadingContextCalls = [];
    vi.spyOn(Engine, 'getInputRouter').mockImplementation(() => ({
      setLoadingContext: (loading: boolean) => { loadingContextCalls.push({ loading }); },
    } as unknown as InputRouter));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clears the previous level before building a built-in map', () => {
    const coordinator = buildCoordinator();
    const clearFn = (coordinator as any).config.mainMenu.clearActiveLevel as ReturnType<typeof vi.fn>;
    const buildFn = (coordinator as any).config.mainMenu.buildBuiltInMap as ReturnType<typeof vi.fn>;

    void coordinator['loadMap']('forest_arena');

    expect(clearFn).toHaveBeenCalled();
    expect(buildFn).toHaveBeenCalledWith('forest_arena');
    // clearActiveLevel was called before buildBuiltInMap (call order)
    expect(clearFn.mock.invocationCallOrder[0]).toBeLessThan(buildFn.mock.invocationCallOrder[0]);
    expect(loadingContextCalls.length).toBeGreaterThan(0);
    expect(loadingContextCalls).toContainEqual({ loading: true });
    expect(loadingContextCalls).toContainEqual({ loading: false });
  });

  it('clears the previous level before loading a saved map', async () => {
    const coordinator = buildCoordinator();
    const clearFn = (coordinator as any).config.mainMenu.clearActiveLevel as ReturnType<typeof vi.fn>;
    const loadFn = (coordinator as any).config.mainMenu.loadSavedMap as ReturnType<typeof vi.fn>;

    await coordinator['loadMap']('saved_level');

    expect(clearFn).toHaveBeenCalled();
    expect(loadFn).toHaveBeenCalledWith('saved_level');
    expect(clearFn.mock.invocationCallOrder[0]).toBeLessThan(loadFn.mock.invocationCallOrder[0]);
    expect(loadingContextCalls).toContainEqual({ loading: true });
    expect(loadingContextCalls).toContainEqual({ loading: false });
  });

  it('restores input context after loading even if loadSavedMap throws', async () => {
    const coordinator = buildCoordinator({
      mainMenu: {
        builtInMaps: new Set(['forest_arena']),
        clearActiveLevel: vi.fn(),
        stopMusic: vi.fn(),
        buildBuiltInMap: vi.fn(() => null as unknown as Group),
        setActiveLevelGroup: vi.fn(),
        loadSavedMap: vi.fn(() => Promise.reject(new Error('boom'))),
        setEngineMode: vi.fn(),
        log: vi.fn(),
      },
    });

    await expect(coordinator['loadMap']('saved_level')).rejects.toThrow('boom');
    expect(loadingContextCalls).toContainEqual({ loading: true });
    expect(loadingContextCalls).toContainEqual({ loading: false });
  });

  it('sets loading context before any disposal work', () => {
    const coordinator = buildCoordinator();
    void coordinator['loadMap']('forest_arena');

    const firstCall = loadingContextCalls[0];
    expect(firstCall).toEqual({ loading: true });
  });
});
