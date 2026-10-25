/**
 * The atmosphere has ONE owner, and this asserts that the copies agree.
 *
 * THE BUG THIS EXISTS FOR
 * -----------------------
 * `Fog.ts` adopted the clear-day atmosphere (`0x7aaed6`, density `0.004`), and
 * `INITIAL_STATE_SCHEMA` was left at the previous pair (`0x334444`, `0.02`).
 * The schema is what `WorldEnvironmentService.applyFog()` reads, so the editor
 * rendered the OLD atmosphere: 63 % fogged at 50 m and 98 % at 100 m, in a very
 * dark slate. That is "the fog turns everything black and I have to disable it
 * to see the level".
 *
 * Nothing failed. Both numbers were valid, both files were internally
 * consistent, and the reader's private fallback agreed with the schema — so the
 * two wrong copies agreed with each other while disagreeing with the code that
 * had been deliberately updated. Parity between the owners is the only thing
 * that catches this, so that is what is asserted.
 */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  FOG_DEFAULTS,
  FOG_DENSITY_MAX,
  resolveFogAtmosphere,
  shouldAdoptFogColorAsSky,
} from '../../../client/src/2-systems/render/fogDefaults';
import { initFog, getFog } from '../../../client/src/2-systems/render/Fog';
import { INITIAL_STATE_SCHEMA } from '../../../client/src/4-runtime/runtime/foundation/state/hydrateStateManager';

/** Share of the scene that has faded to the fog colour at a given distance. */
function fogFraction(distance: number, density: number): number {
  return 1 - Math.exp(-((distance * density) ** 2));
}

describe('the default atmosphere is the clear-day pair', () => {
  it('is the day-sky colour at thin density', () => {
    expect(FOG_DEFAULTS.color).toBe(0x7aaed6);
    expect(FOG_DEFAULTS.density).toBe(0.004);
  });

  it('is the pair the level has to be visible through, stated numerically', () => {
    // The whole reason this bug was reportable: the previous pair was not
    // "a bit dark", it was opaque across most of a level.
    expect(fogFraction(50, 0.02)).toBeGreaterThan(0.6);
    expect(fogFraction(100, 0.02)).toBeGreaterThan(0.98);
    // The adopted pair keeps the same distances readable.
    expect(fogFraction(50, FOG_DEFAULTS.density)).toBeLessThan(0.05);
    expect(fogFraction(100, FOG_DEFAULTS.density)).toBeLessThan(0.2);
  });
});

describe('every copy of the default reads from the one owner', () => {
  it('the state schema carries the adopted pair, not the previous one', () => {
    // THE REGRESSION GUARD. Re-introducing `0x334444` / `0.02` here restores the
    // black editor, because `applyFog()` reads this and nothing else.
    expect(INITIAL_STATE_SCHEMA.fog.color).toBe(FOG_DEFAULTS.color);
    expect(INITIAL_STATE_SCHEMA.fog.density).toBe(FOG_DEFAULTS.density);
  });

  it('the legacy rendering.* copy agrees as well', () => {
    // Not the path the environment service reads, but it is a second copy of
    // the same two numbers and was drifting independently.
    expect(INITIAL_STATE_SCHEMA.rendering.fogColor).toBe(FOG_DEFAULTS.color);
    expect(INITIAL_STATE_SCHEMA.rendering.fogDensity).toBe(FOG_DEFAULTS.density);
  });

  it('initFog with no config produces the same atmosphere', () => {
    const fog = initFog();
    expect(fog).toBeInstanceOf(THREE.FogExp2);
    expect(fog.color.getHex()).toBe(FOG_DEFAULTS.color);
    expect(fog.density).toBe(FOG_DEFAULTS.density);
    expect(getFog()).toBe(fog);
  });
});

describe('resolveFogAtmosphere', () => {
  it('falls back to the owner for missing values instead of a call-site literal', () => {
    const resolved = resolveFogAtmosphere(undefined, undefined, undefined);
    expect(resolved).toEqual({
      enabled: true,
      color: FOG_DEFAULTS.color,
      density: FOG_DEFAULTS.density,
    });
  });

  it('treats NaN and Infinity as missing, because FogExp2 does not', () => {
    // A NaN density makes every fragment attenuate by NaN; three.js renders the
    // whole scene at the fog colour and reports nothing.
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const resolved = resolveFogAtmosphere(true, bad, bad);
      expect(resolved.color).toBe(FOG_DEFAULTS.color);
      expect(resolved.density).toBe(FOG_DEFAULTS.density);
    }
  });

  it('rejects a negative density rather than reading it as "no fog"', () => {
    expect(resolveFogAtmosphere(true, undefined, -1).density).toBe(FOG_DEFAULTS.density);
  });

  it('clamps density to the ceiling every writer shares', () => {
    expect(resolveFogAtmosphere(true, undefined, 99).density).toBe(FOG_DENSITY_MAX);
  });

  it('honours an authored colour and density', () => {
    const resolved = resolveFogAtmosphere(true, 0x112233, 0.01);
    expect(resolved.color).toBe(0x112233);
    expect(resolved.density).toBeCloseTo(0.01, 6);
  });

  it('only disables on an explicit false, so an unread flag keeps fog on', () => {
    expect(resolveFogAtmosphere(false, undefined, undefined).enabled).toBe(false);
    expect(resolveFogAtmosphere(undefined, undefined, undefined).enabled).toBe(true);
    expect(resolveFogAtmosphere('nonsense', undefined, undefined).enabled).toBe(true);
  });
});

describe('a backdrop has three halves — who may own the sky', () => {
  it('adopts the fog colour when the background is a plain colour', () => {
    // Otherwise the editor's blue fog met `initScene()`'s grey `0x909090` and
    // painted a seam at the horizon.
    expect(shouldAdoptFogColorAsSky(new THREE.Color(0x909090))).toBe(true);
    expect(shouldAdoptFogColorAsSky(null)).toBe(true);
  });

  it('leaves a skybox texture alone, because a backdrop owns it', () => {
    const skybox = new THREE.Texture();
    expect(shouldAdoptFogColorAsSky(skybox)).toBe(false);
    const cube = new THREE.CubeTexture();
    expect(shouldAdoptFogColorAsSky(cube)).toBe(false);
  });
});
