import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  visibilityToFogDensity,
  AURELIA_DEFAULT_ENVIRONMENT,
} from '@engine/4-runtime/runtime/coordinators/AureliaEnvironmentController';

/**
 * The prop culling budget must stay consistent with the atmosphere.
 *
 * THE REGRESSION
 * ==============
 * `AureliaInstancedProps` tags every batch with `cullMaxDistance`, and the value it
 * shipped — 260 m — was justified in a comment as sitting "inside the fog", on the
 * strength of `FogExp2(0x77939d, 0.0026)` having "an effective visibility around
 * 385 m". That arithmetic is wrong. FogExp2 is `exp(-(d * density)^2)`, so at that
 * density the fog leaves:
 *
 *   half of the original   320 m
 *   a tenth                  608 m
 *   2 %                      748 m
 *   1 %                      825 m
 *
 * A tree culled at 260 m is roughly 60 % visible. Because the limit is radial, the
 * symptom was never "distant trees fade" but "trees vanish in certain directions" —
 * you were looking toward the far side of a region and seeing whole batches cut out
 * of plainly visible geometry.
 *
 * It stayed hidden for a long time because `CullingSystem.update()` had no call site:
 * the number was written and never read, which is a docblock describing a filter that
 * did not run. Once the update was driven every frame the arithmetic error started
 * culling the forest, and nothing failed — no test asserted the relationship between
 * the budget and the fog that was supposed to justify it.
 *
 * WHY A TEXT SCAN
 * ===============
 * `cullMaxDistance` is written inside a builder that needs no scene, no renderer and no
 * GPU, so the value cannot be read back out of a built batch in a unit test. Reading
 * the literal is honest about that. The risk with a source scan is that it silently
 * matches nothing and passes on any input — so `readNumber` THROWS rather than
 * defaulting, and the first case asserts both literals are actually found. If either
 * constant is renamed the guard fails loudly instead of going quiet.
 */

const ROOT = resolve(__dirname, '../../../../');
const INSTANCED_PROPS = resolve(ROOT, 'client/src/4-runtime/runtime/coordinators/AureliaInstancedProps.ts');
// The fog that governs the frontier map is the one the world builder installs after the
// lighting system has run — `scene.fog = new THREE.FogExp2(0x77939d, 0.0026)` — not a
// default living in `LightingSystem`.
const AURELIA_FOG = resolve(ROOT, 'client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts');
const PROJECTION = resolve(ROOT, 'client/src/2-systems/render/world/ProjectionPolicy.ts');

function readNumber(file: string, pattern: RegExp, label: string): number {
  const match = readFileSync(file, 'utf8').match(pattern);
  const raw = match?.[1];
  if (raw === undefined) {
    throw new Error(
      `could not read ${label} from ${file} — the literal moved, so this guard is no longer testing anything`,
    );
  }
  return Number(raw);
}

/** Distance at which FogExp2 leaves `fraction` of the original colour. */
function fogDistance(density: number, fraction: number): number {
  return Math.sqrt(-Math.log(fraction)) / density;
}

const budget = readNumber(INSTANCED_PROPS, /cullMaxDistance\s*=\s*(\d+)/, 'cullMaxDistance');
const density = readNumber(AURELIA_FOG, /new THREE\.FogExp2\(\s*0x[0-9a-f]+\s*,\s*([\d.]+)\s*\)/i, 'fog density');
const farPlane = readNumber(PROJECTION, /if \(raw === null\) return (\d+);/, 'camera far plane');

describe('prop cull budget agrees with the fog', () => {
  it('finds all three literals — it is not a vacuous scan', () => {
    // If this fails, the guard is measuring nothing and every case below is a lie.
    expect(Number.isFinite(budget)).toBe(true);
    expect(Number.isFinite(density)).toBe(true);
    expect(Number.isFinite(farPlane)).toBe(true);
  });

  it('never culls a prop while a tenth of it is still visible', () => {
    // At 10 % remaining a prop is still a discernible silhouette, so culling there reads
    // as a pop rather than as depth. This is the invariant the 260 m budget broke: at
    // 260 m roughly 60 % of a tree survives.
    expect(budget).toBeGreaterThanOrEqual(fogDistance(density, 0.1));
  });

  it('holds the budget past the point where the fog has swallowed a prop', () => {
    // The upper bound that makes it a BUDGET rather than "no culling at all": by the
    // limit the fog should have left under 2 %, so nothing recognisable is discarded.
    expect(budget).toBeGreaterThanOrEqual(fogDistance(density, 0.02));
  });

  it('stays inside the camera far plane, so projection is never the binding limit', () => {
    // The order of these two constraints matters: a budget beyond `far` would be
    // clipped by projection first, making the fog relationship moot.
    expect(budget).toBeLessThan(farPlane);
  });

  it('holds against the density actually in force, not only the authored one', () => {
    // `AureliaEnvironmentController.reapply()` runs at the END of every Aurelia build
    // and OVERWRITES the builder's `FogExp2` density with one derived from the
    // environment state's `visibilityMeters`. So for most of a session the density
    // in force is the derived one, and the three cases above are guarding a constant
    // that is not in force — which is the §3 shape: a check that passes on the wrong
    // value is not a check.
    //
    // The derived density is the STRICTER of the two at the current defaults, so
    // re-asserting the same two relationships against it is sufficient; the authored
    // literal is kept as the looser bound it actually is.
    const derived = visibilityToFogDensity(AURELIA_DEFAULT_ENVIRONMENT.visibilityMeters);
    expect(Number.isFinite(derived)).toBe(true);

    expect(budget).toBeGreaterThanOrEqual(fogDistance(derived, 0.1));
    expect(budget).toBeGreaterThanOrEqual(fogDistance(derived, 0.02));
  });

  it('holds at the BRIGHTEST setting the environment slider permits', () => {
    // The budget has to clear the fog across the whole slider range, not just at the
    // default. An operator dragging Visibility down to 10 m gets thicker fog and a
    // smaller requirement; dragging it up to 600 m gets thinner fog and a larger one.
    // 600 is the clamp in `setWorldEnvironment`, and it is the worst case.
    const brightest = visibilityToFogDensity(600);
    expect(budget).toBeGreaterThanOrEqual(fogDistance(brightest, 0.02));
  });
});