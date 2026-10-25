import * as THREE from 'three';
import {
  FOG_DEFAULTS,
  FOG_DENSITY_MAX,
} from '@engine/0-foundation/foundation/fogAtmosphereDefaults';

/**
 * The default atmosphere and the three.js-side rules for applying it.
 *
 * THE NUMBERS ARE NOT HERE. They live in
 * `0-foundation/foundation/fogAtmosphereDefaults.ts`, because `SaveLoadManager`
 * is in `1-kernel` and may not import from `2-systems` — so a constant that only
 * existed at this layer forced the save format to keep a private copy, and that
 * copy was `0.015 / 0x1a1a1a` (near-black). One owner, at the bottom.
 *
 * This module re-exports them so every reader at this layer and above keeps one
 * import, and adds the two helpers that genuinely need three.js.
 *
 * WHY THE OLD PAIR WAS A BLACKOUT
 * -------------------------------
 * `FogExp2` attenuates by `exp(-(d * density)^2)`, so density `0.02` fogs a
 * level to 63 % at 50 m and 98 % at 100 m. Against the old dark slate
 * (`0x334444`) that is a black screen with a player somewhere inside it —
 * reported, correctly, as "the fog turns everything black until I disable it".
 * At `0.004` the same 100 m is 15 % fogged.
 *
 * Four copies of that pair existed (`WorldEnvironmentService`, `InspectorPanel`,
 * both state hydrators) and each was a plausible owner. Fixing those four was
 * not enough: the live boot path passed `0.02 / 0x334444` as an explicit
 * override in `bootstrapMinimalRuntime`, which beat all of them — a second owner
 * at the call site, not a second copy in a reader.
 */

export { FOG_DEFAULTS, FOG_DENSITY_MAX };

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
