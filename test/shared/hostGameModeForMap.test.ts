/// <reference types="vitest" />
/**
 * THE MAP→MODE RULE, AS A CONTRACT RATHER THAN AS ONE CALL SITE.
 *
 * WHAT THIS PINS
 * --------------
 * Three answers, in order of how badly they were wrong before:
 *
 *   1. A frontier map gets the frontier mode, whatever mode was asked for. This
 *      is the rule `UICompositionCoordinator` broke by hardcoding `'ffa'` while
 *      hosting `aurelia_frontier`, which is the reported bug: the lobby read
 *      `MODE FFA` on a frontier and the round ruleset that mode names (kill
 *      limit, countdown clock) came with it.
 *   2. The frontier mode does NOT survive on a map that is not the frontier.
 *      The other half of the same disagreement: a room advertising
 *      `aurelia_frontier` on an arena would be an open world with no round on a
 *      map that is only an arena, and nothing downstream can reconcile that.
 *   3. Anything else is honoured, and nothing asked means `ffa`.
 *
 * WHY A TRUTH TABLE WHEN THE CALLER IS ALREADY TESTED
 * ---------------------------------------------------
 * `UICompositionCoordinator.pointerCapture.test.ts` drives the real host path
 * and asserts the payload it sends — but that pins ONE call site on ONE map.
 * `hostGameModeForMap` is exported from `shared-contracts`, so it is a contract
 * every future caller inherits: a host-dialog preset, a dev autostart, the
 * server re-validating a mode it was sent. A caller test cannot fail for a
 * change those callers have not made yet, and this function existing as shared
 * API is precisely an invitation to make them.
 *
 * THE LENIENCY IS INHERITED, DELIBERATELY
 * ---------------------------------------
 * `isAureliaFrontierMap` matches the substring `aurelia` on purpose, because
 * the frontier is addressed by several historical ids. The helper does not
 * re-decide that question — a second matcher here would be the duplicate-mapping
 * shape this function was extracted to remove — so a legacy id gets the frontier
 * mode too, and case still matters exactly as it does to the predicate.
 */
import { describe, expect, it } from 'vitest';
import { hostGameModeForMap, type GameModeId } from '../../packages/shared-contracts/src/gameplay/session';
import { isAureliaFrontierMap } from '../../packages/shared-contracts/src/world/aurelia-zones';

/** An arena: a map that is definitively not the frontier. */
const ARENA = 'forest_arena';

/** Every mode a host can legitimately ask for, from the `GameModeId` union. */
const ALL_MODES: readonly GameModeId[] = ['ffa', 'horde', 'drift_bomb', 'rts', 'aurelia_frontier'];

describe('hostGameModeForMap — the map wins', () => {
  it('gives a frontier map the frontier mode whatever mode was requested', () => {
    // The reported bug, stated as its own inverse: no request may override a map
    // that carries its own mode. Including the legitimate arena modes — a host
    // who picked `horde` and then chose the frontier map gets a frontier, and the
    // choice they made before the map was last is simply moot.
    for (const requested of ALL_MODES) {
      expect(hostGameModeForMap('aurelia_frontier', requested)).toBe('aurelia_frontier');
    }
    expect(hostGameModeForMap('aurelia_frontier')).toBe('aurelia_frontier');
  });

  it('inherits the predicate leniency, so a legacy id gets the frontier mode', () => {
    // `isAureliaFrontierMap` documents `aurelia` as one of the historical
    // spellings. Asserted against the concrete id rather than against
    // `isAureliaFrontierMap` itself: "the helper agrees with the predicate" is
    // true by construction and can never fail, which would make it a test that
    // buys the reading and guards nothing.
    expect(isAureliaFrontierMap('aurelia')).toBe(true);
    expect(hostGameModeForMap('aurelia', 'horde')).toBe('aurelia_frontier');
  });

  it('honours every non-frontier mode on an arena', () => {
    // The other half of the rule must not be written so broadly that the host
    // dialog's mode picker stops meaning anything. `horde`, `drift_bomb` and
    // `rts` are real choices on an arena and have to survive the trip.
    expect(hostGameModeForMap(ARENA, 'horde')).toBe('horde');
    expect(hostGameModeForMap(ARENA, 'drift_bomb')).toBe('drift_bomb');
    expect(hostGameModeForMap(ARENA, 'rts')).toBe('rts');
    expect(hostGameModeForMap(ARENA, 'ffa')).toBe('ffa');
  });

  it('refuses the frontier mode on a map that is not the frontier', () => {
    // The stale-mode case: a room whose mode was written by a path that no
    // longer exists (the old FFA hardcode in reverse) is re-hosted on an arena
    // and must not keep advertising an open world it cannot be. It resolves to
    // `ffa` rather than to whatever asked, because two contradictory answers to
    // "is this a world or a match" need a decided one, and the map is the
    // stronger claim.
    expect(hostGameModeForMap(ARENA, 'aurelia_frontier')).toBe('ffa');
  });

  it('defaults to ffa when nothing asks for a mode', () => {
    // `undefined` uses the parameter default; an omitted argument is the same
    // fact reached a different way, and both have to land on `ffa` — a caller
    // that forgets the field should get the backstop the arena expects rather
    // than `undefined` travelling to the wire as a mode.
    expect(hostGameModeForMap(ARENA)).toBe('ffa');
    expect(hostGameModeForMap(ARENA, undefined)).toBe('ffa');
  });

  it('treats a missing map id as a non-frontier map', () => {
    // The predicate accepts `null` and `undefined` and answers false, so the
    // helper must too. A missing map is not a claim that the world is the
    // frontier — treating it as one would mint frontier rooms out of absent
    // data, which is the failure mode `AURELIA_FRONTIER_MAP_ID`'s docblock
    // calls out: nothing crashes, you just get the wrong world.
    for (const missing of [null, undefined, '']) {
      expect(hostGameModeForMap(missing, 'horde')).toBe('horde');
      expect(hostGameModeForMap(missing, 'aurelia_frontier')).toBe('ffa');
    }
  });
});
