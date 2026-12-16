/**
 * E24: frontier game cartridge (client).
 *
 * The host (EngineController/Bootstrap/server) only knows `GameCartridgeDefinition`;
 * frontier-specific assumptions live here and are swapped for a blank test world
 * without touching the core. Hot-swap disposes every resource through the
 * ledger, so a swap leaves zero live listeners/RAFs/geometries.
 */

import type {
  CartridgeGameplay,
  CartridgeRuntimeHooks,
  CartridgeWorld,
  GameCartridgeDefinition,
} from '@shared/contracts';

/** A blank world: flat plane, tiny budget, used to test hot-swap. */
export const BLANK_TEST_WORLD: GameCartridgeDefinition = {
  id: 'blank_test_world',
  world: {
    id: 'blank',
    terrainProvider: { heightAt: () => 0 },
  },
  gameplay: { tickBudgetMs: 8, entityCapacity: 64 },
  runtimeHooks: makeHooks(),
};

export interface FrontierCartridgeDeps {
  readonly terrainHeightAt: (x: number, z: number) => number;
  readonly onResource: (teardown: () => void) => void;
  readonly disposeAll: () => void;
}

/** Builds the frontier cartridge from injected host capabilities (no direct imports). */
export function createFrontierGameCartridge(deps: FrontierCartridgeDeps): GameCartridgeDefinition {
  const world: CartridgeWorld = {
    id: 'frontier',
    terrainProvider: { heightAt: deps.terrainHeightAt },
  };
  const gameplay: CartridgeGameplay = { tickBudgetMs: 8, entityCapacity: 4096 };
  const runtimeHooks: CartridgeRuntimeHooks = {
    onResource: deps.onResource,
    disposeAll: deps.disposeAll,
  };
  return { id: 'frontier', world, gameplay, runtimeHooks };
}

function makeHooks(): CartridgeRuntimeHooks {
  const teardowns: Array<() => void> = [];
  return {
    onResource: (t) => { teardowns.push(t); },
    disposeAll: () => { for (const t of teardowns.splice(0)) t(); },
  };
}
