/**
 * The Aurelia collision layout must resolve on the CLIENT exactly as it does
 * on the server.
 *
 * WHY A RUNTIME TEST AND NOT A TYPE-CHECK
 * ---------------------------------------
 * The first version of the client's `buildAureliaFrontierLayout` referenced
 * `AURELIA_FRONTIER_MAP_ID` without importing it. `tsc` accepted the file,
 * because the identifier resolved through nothing at all and... it did not,
 * actually: it compiles as an ambient global lookup and fails only at
 * RUNTIME. The bundle then threw `ReferenceError: AURELIA_FRONTIER_MAP_ID is
 * not defined` inside `handleMultiplayerGameStart`, which is the one call path
 * every frontier join takes.
 *
 * A type-check cannot catch that shape. This test exercises the real function.
 */

import { describe, expect, it } from 'vitest';
import { getMapCollisionLayout, hasMapCollisionLayout } from '../../../../client/src/3-network/network/MapCollisionData';
import { getAureliaStructureColliders } from '@shared/contracts';

describe('getMapCollisionLayout — the Aurelia branch', () => {
  it('returns the structure layout for every spelling of the frontier id', () => {
    // The predicate exists because the map reaches this function under more
    // than one spelling; an entry keyed on one literal would silently serve
    // the empty arena list for the others.
    for (const mapId of ['aurelia_frontier', 'aurelia', 'aurelia_frontier_v2']) {
      const layout = getMapCollisionLayout(mapId, 'session_test');
      expect(layout.mapId).toBe(mapId);
      expect(layout.boxes.length).toBeGreaterThan(0);
      expect(layout.boxes.length).toBe(getAureliaStructureColliders().length);
      expect(layout.bounds).toEqual({ halfWidth: 4900, halfDepth: 4900 });
      // Parity with the server: sight geometry, never a movement veto.
      expect((layout as unknown as { blocksMovement: boolean }).blocksMovement).toBe(false);
    }
  });

  it('does NOT claim aurelia has an authored entry in mapColliders.json', () => {
    // The design is that a 10 km procedural world is not a hand-maintained
    // box list. If someone adds an entry there, this test fails and the
    // predicate-first branch becomes a second source of truth.
    expect(hasMapCollisionLayout('aurelia_frontier')).toBe(false);
  });

  it('still serves the authored layouts for the arena maps', () => {
    const forest = getMapCollisionLayout('forest_arena', 'session_test');
    expect(forest.boxes.length).toBeGreaterThan(0);
    expect(forest.bounds).toEqual({ halfWidth: 58, halfDepth: 58 });
  });

  it('falls back with a warning for a genuinely unknown map', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const layout = getMapCollisionLayout('not_a_real_map', 'session_test');
    expect(warn).toHaveBeenCalled();
    expect(layout.boxes.length).toBe(1); // synthesized floor
    warn.mockRestore();
  });
});
