/**
 * The default atmosphere, written down ONCE.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The clear-day atmosphere (`0x7aaed6`, density `0.004`) was adopted by
 * `Fog.ts`, `VisualStyle`, `EditorDayNightToggle`, `EditorMenu` and the
 * bootstrap — but the *authoritative* copy, `INITIAL_STATE_SCHEMA.fog`, was
 * left behind at the previous pair (`0x334444`, density `0.02`). The schema is
 * what `WorldEnvironmentService.applyFog()` reads, so the reader's value won
 * and the editor has been rendering the old dark atmosphere ever since.
 *
 * The two pairs are not a matter of taste. `FogExp2` attenuates by
 * `exp(-(d * density)^2)`, so with density `0.02`:
 *
 *   | distance | fraction fogged toward the fog colour |
 *   |----------|--------------------------------------|
 *   | 25 m     | 22 %                                 |
 *   | 50 m     | 63 %                                 |
 *   | 100 m    | 98 %                                 |
 *
 * A 100 m level therefore renders almost entirely in `0x334444`, which is a
 * very dark slate — reported as "the fog turns everything black until I
 * disable it". At density `0.004` the same 100 m is 15 % fogged, which is what
 * an atmosphere is for.
 *
 * THREE MORE COPIES WERE FOUND AT THE SAME TIME: `WorldEnvironmentService`,
 * `InspectorPanel` and both state hydrators each carried `0x334444` / `0.02` as
 * their own private fallback. Four copies of one number means the next
 * atmosphere change updates whichever copy its author happened to open, and the
 * other three quietly disagree — which is precisely how this one happened.
 *
 * Every one of them now reads from here.
 */

import * as THREE from 'three';

/**
 * The clear-day atmosphere. `color` is the same value the login vista's sky
 * meets its fog with, so the horizon has no seam — a backdrop whose sky and
 * fog disagree paints a band at the horizon that reads as an unfinished sky.
 */
export const FOG_DEFAULTS = Object.freeze({
  color: 0x7aaed6,
  density: 0.004,
});

/**
 * Density is hard-clamped by every consumer that writes it. Kept here so the
 * ceiling is not re-invented per call site (`applyFog` clamped to `0.05`, the
 * inspector slider to `0.05`, and there was no reason for the two to differ).
 */
export const FOG_DENSITY_MAX = 0.05;

export interface ResolvedFogAtmosphere {
  enabled: boolean;
  color: number;
  density: number;
}

/**
 * Resolves raw state values into a usable atmosphere.
 *
 * Pure and exported because the three failure modes it guards are all silent
 * and all reachable from a saved world file:
 *
 *  - `undefined`/`null` must fall back to {@link FOG_DEFAULTS}, never to a
 *    literal written at the call site (that is how the copies drifted).
 *  - A `NaN` or infinite density makes `FogExp2` attenuate by `NaN`, and
 *    three.js renders the whole scene at the fog colour with no error.
 *  - A negative density is `exp(-x^2)` with the sign lost, i.e. accepted and
 *    meaningless.
 */
export function resolveFogAtmosphere(
  enabled: unknown,
  color: unknown,
  density: unknown,
): ResolvedFogAtmosphere {
  const resolvedColor = typeof color === 'number' && Number.isFinite(color)
    ? color
    : FOG_DEFAULTS.color;
  // A negative density is invalid data, not a request for no fog. Falling back
  // to the default keeps `initFog(-1)` behaving exactly as it did before the
  // defaults moved here; clamping it to 0 would have silently turned fog off,
  // which is the sort of "accepted but meaningless" value this guards against.
  const rawDensity = typeof density === 'number' && Number.isFinite(density) && density >= 0
    ? density
    : FOG_DEFAULTS.density;

  return {
    enabled: enabled !== false,
    color: resolvedColor,
    density: THREE.MathUtils.clamp(rawDensity, 0, FOG_DENSITY_MAX),
  };
}

/**
 * Whether the current scene background is safe to recolour to match the fog.
 *
 * A `THREE.Color` background is a plain fill that nobody else is drawing, so
 * keeping it equal to the fog colour removes the horizon seam. A texture or
 * cube texture background is a SKYBOX that a backdrop owns — recolouring is
 * not ours to do, and three.js would have to throw the texture away to honour
 * it. So: colours are ours, textures belong to their author.
 *
 * Without this distinction the editor either leaves a grey (`0x909090`) sky
 * behind blue fog, or stomps the login vista's skybox.
 */
export function shouldAdoptFogColorAsSky(background: THREE.Scene['background']): boolean {
  return background === null || background instanceof THREE.Color;
}
