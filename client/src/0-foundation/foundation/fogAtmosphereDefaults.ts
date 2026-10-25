/**
 * The default atmosphere, as NUMBERS, at the lowest layer that has an opinion.
 *
 * WHY LAYER 0 AND NOT `2-systems/render/fogDefaults.ts`
 * ----------------------------------------------------
 * The pair used to be written out at six call sites, and each one was a
 * plausible owner: `Fog.ts`, the state schema, `WorldEnvironmentService`, the
 * inspector, the boot config and the save format. Fixing five of them is what
 * the previous attempt did - and the editor stayed black, because the sixth
 * (`bootstrapMinimalRuntime`) was the one the live boot path actually reads.
 *
 * One of those six lives in `1-kernel` (`SaveLoadManager`), which may not import
 * from `2-systems`. So a constant that only exists under `2-systems/render`
 * cannot be the single owner; the bottom-most consumer would have to keep a
 * private copy, and the copy is where the drift starts. The numbers live here,
 * `2-systems/render/fogDefaults.ts` re-exports them alongside the three.js
 * helpers that need a renderer, and `1-kernel` reads them directly.
 *
 * WHY THESE VALUES
 * ----------------
 * `FogExp2` attenuates by `exp(-(d * density)^2)`, so the previous density of
 * `0.02` fogged a level to 63 % at 50 m and 98 % at 100 m. Against a dark colour
 * that is a black screen with a player somewhere inside it - reported, correctly,
 * as "the fog turns everything black until I disable it". At `0.004` the same
 * 100 m is 15 % fogged, which is what an atmosphere is for.
 *
 * `color` is the value the login vista's sky meets its fog with, so the horizon
 * has no seam. A backdrop whose sky and fog disagree paints a band that reads as
 * an unfinished sky.
 */

export const FOG_DEFAULTS = Object.freeze({
  color: 0x7aaed6,
  density: 0.004,
});

/**
 * Density is hard-clamped by every consumer that writes it, so the ceiling is
 * written down once rather than re-invented per call site (`applyFog` clamped to
 * `0.05`, the inspector slider to `0.05`, and there was no reason for the two to
 * differ).
 */
export const FOG_DENSITY_MAX = 0.05;
