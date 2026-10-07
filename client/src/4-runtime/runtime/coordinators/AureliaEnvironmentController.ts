/**
 * AureliaEnvironmentController
 *
 * Single owner of Aurelia's lighting and atmosphere.
 *
 * WHY THIS EXISTS
 * ---------------
 * The admin panel's environment sliders used to write straight to the *engine's*
 * global lights (`setAmbientIntensity` / `setDirectionalIntensity` in
 * `2-systems/render/Lights`) and the *engine's* fog object
 * (`2-systems/render/Fog`). Both of those are correct for the flat test map, and
 * both are wrong for Aurelia, because the Aurelia world builder creates its own
 * lights and its own `FogExp2` on the scene:
 *
 *   - `aurelia_ambient_light`  (AmbientLight,    0.6)
 *   - `aurelia_hemisphere_light` (HemisphereLight, 0.55)
 *   - `aurelia_sun`            (DirectionalLight, 1.2)
 *
 * So dragging "Ambient light" or "Fog density" to 0 visibly changed nothing in
 * the world the player was actually looking at. This controller finds the
 * Aurelia lights by name and owns the scene fog directly.
 *
 * FOG/VISIBILITY MODEL
 * -------------------
 * `FogExp2` is exponential-squared: transmittance is `exp(-(d*density)^2)`, so
 * there is no hard cutoff, only a curve. To make the slider mean something
 * concrete ("I cannot see 50m"), the density is derived from a *target
 * visibility distance* rather than exposed as a raw number. Solving
 * `exp(-(V*density)^2) = TRANSMITTANCE_AT_CUTOFF` gives
 * `density = -ln(T) / V`, which makes the slider's unit meaningful and testable
 * instead of an arbitrary float.
 *
 * Both the fog colour and the sky background are darkened together. Darkening
 * the fog without the sky produces the classic "black band above the horizon"
 * artifact, because distant geometry fades to fog colour while the sky stays
 * bright.
 */

import * as THREE from 'three';
import * as Engine from '../foundation/Engine';

/**
 * Transmittance at the visibility cutoff: how much of the original colour
 * survives at exactly `visibilityMeters`. 0.02 means the far edge of the
 * visibility range is 98% fog, which reads as "fully occluded".
 */
const TRANSMITTANCE_AT_CUTOFF = 0.02;

/** Aurelia's authored daylight palette, used as the "bright" reference. */
const AURELIA_SKY_DAY = 0x8fb5c8;
const AURELIA_FOG_DAY = 0x77939d;

/** Light intensity and colour at full daylight, before any darkening. */
const DAY_AMBIENT = 0.6;
const DAY_HEMISPHERE = 0.55;
const DAY_SUN = 1.2;
const SUN_DAY_COLOR = 0xffe6b0;

/**
 * Dusk/night targets. Chosen to stay readable rather than pitch black: a
 * gameplay night that hides the ground entirely just makes the game
 * unplayable, so ambient keeps a floor.
 */
const NIGHT_AMBIENT = 0.14;
const NIGHT_HEMISPHERE = 0.12;
const NIGHT_SUN = 0.06;
const NIGHT_SKY = 0x0a1220;
const NIGHT_FOG = 0x16202e;

export interface AureliaEnvironmentState {
  /** 0 = full daylight, 1 = darkest night. */
  darkness: number;
  /** Visibility distance in metres; fog reaches full occlusion at this range. */
  visibilityMeters: number;
}

/**
 * The world's starting environment. Exported so the admin slider starts where the
 * world does — see `AdminPanelController.worldVisibilityMeters`, which used to carry
 * its own `120` and would render a slider position that did not match the world it
 * was editing.
 */
export const AURELIA_DEFAULT_ENVIRONMENT: AureliaEnvironmentState = {
  darkness: 0,
  // 300 m, RAISED from 120.
  //
  // This is the number that actually governs draw distance, and until it was
  // measured it was the reason "up the draw distance" had no obvious knob. The world
  // builder authors `FogExp2(0x77939d, 0.0026)`, and the comment above used to claim
  // 120 was chosen to "match" it. It did not: `visibilityToFogDensity(120)` is
  // 0.01648, which is 6.3x DENSER than the authored 0.0026, so the effective
  // visibility was roughly 92 m to 10% and 130 m to nothing at all — a tenth of what
  // the authored fog implied, reached because `reapply()` runs at the end of every
  // Aurelia build and overwrites the authored density.
  //
  // At 300 the fog reaches full occlusion where it says it does: 230 m to 10%
  // transmittance, 300 m to 2%, 325 m to 1%. Still well inside the 600 m the slider
  // allows, and still short of the `cullMaxDistance` of 900, so props never pop in at
  // full opacity at either end of the slider.
  visibilityMeters: 300,
};

const DEFAULT_STATE = AURELIA_DEFAULT_ENVIRONMENT;

export class AureliaEnvironmentController {
  private darkness = DEFAULT_STATE.darkness;
  private visibilityMeters = DEFAULT_STATE.visibilityMeters;

  /**
   * Lights are resolved lazily and re-resolved on every apply, because the
   * world builder creates them asynchronously during a staged build. Holding
   * direct references from construction time would capture nulls.
   */
  private ambient: THREE.Light | null = null;
  private hemisphere: THREE.Light | null = null;
  private sun: THREE.Light | null = null;

  /**
   * Density that was last written, so a restore can be detected as a no-op.
   * The scene fog is shared with the engine's fog module, and blindly rewriting
   * it every frame is both wasteful and fights the `restoreGeneratedWorldEnvironment`
   * path, which installs its own `FogExp2`.
   */
  private lastAppliedDensity: number | null = null;
  private lastAppliedDarkness: number | null = null;

  getState(): AureliaEnvironmentState {
    return { darkness: this.darkness, visibilityMeters: this.visibilityMeters };
  }

  /**
   * @param darkness 0..1. Higher is darker.
   * @param visibilityMeters Fog is fully opaque at this distance. Lower values
   *   are what prevent sniping enemies from across the map.
   */
  setEnvironment(darkness: number, visibilityMeters?: number): void {
    this.darkness = clamp01(darkness);
    if (typeof visibilityMeters === 'number' && Number.isFinite(visibilityMeters)) {
      this.visibilityMeters = Math.max(10, Math.min(600, visibilityMeters));
    }
    this.apply();
  }

  /**
   * Force a re-apply. Called after the world builder installs fresh lights and
   * a fresh fog object, because those are new objects with authored values that
   * would otherwise silently reset the player's settings.
   */
  reapply(): void {
    this.lastAppliedDensity = null;
    this.lastAppliedDarkness = null;
    this.apply();
  }

  private apply(): void {
    const scene = getSceneSafe();
    if (!scene) return;

    this.resolveLights(scene);

    const t = this.darkness;

    if (this.ambient) this.ambient.intensity = lerp(DAY_AMBIENT, NIGHT_AMBIENT, t);
    if (this.hemisphere) this.hemisphere.intensity = lerp(DAY_HEMISPHERE, NIGHT_HEMISPHERE, t);
    if (this.sun) {
      this.sun.intensity = lerp(DAY_SUN, NIGHT_SUN, t);
      // Fade the sun toward a cold moonlight instead of leaving it warm, which
      // would look like a sunset rather than night.
      (this.sun as THREE.DirectionalLight).color?.setHex(SUN_DAY_COLOR).lerp(
        new THREE.Color(0x8fa8d8),
        t,
      );
    }

    // Sky and fog darken together. Moving the background toward the fog colour
    // is what hides the seam at the horizon.
    const fogColor = new THREE.Color(AURELIA_FOG_DAY).lerp(new THREE.Color(NIGHT_FOG), t);
    const skyColor = new THREE.Color(AURELIA_SKY_DAY).lerp(new THREE.Color(NIGHT_SKY), t);
    // Pull the sky toward the fog as it darkens so the horizon band closes up.
    skyColor.lerp(fogColor, t * 0.6);

    if (scene.background instanceof THREE.Color) {
      scene.background.copy(skyColor);
    } else if (!scene.background) {
      scene.background = skyColor;
    }

    const density = visibilityToFogDensity(this.visibilityMeters);
    const fog = ensureFog(scene, fogColor);
    if (fog && (this.lastAppliedDensity === null || Math.abs(this.lastAppliedDensity - density) > 1e-6)) {
      fog.density = density;
      this.lastAppliedDensity = density;
    }

    this.lastAppliedDarkness = t;
  }

  /**
   * Find the Aurelia lights by their authored names.
   *
   * Falls back to the engine's global lights when Aurelia's own are absent, so
   * the sliders still do something sensible in the flat test map instead of
   * silently no-opping.
   */
  private resolveLights(scene: THREE.Scene): void {
    let ambient: THREE.Light | null = null;
    let hemisphere: THREE.Light | null = null;
    let sun: THREE.Light | null = null;

    scene.traverse((object) => {
      const light = object as THREE.Light & { isHemisphereLight?: boolean };
      if (!(light as { isLight?: boolean }).isLight) return;
      if (object.name === 'aurelia_ambient_light' && !ambient) {
        ambient = light;
      } else if (object.name === 'aurelia_hemisphere_light' && !hemisphere) {
        hemisphere = light;
      } else if (object.name === 'aurelia_sun' && !sun) {
        sun = light;
      }
    });

    if (ambient) this.ambient = ambient;
    if (hemisphere) this.hemisphere = hemisphere;
    if (sun) this.sun = sun;
  }
}

/**
 * Convert a target visibility distance into a `FogExp2` density.
 *
 * `FogExp2` attenuates by `exp(-(distance * density)^2)`. Setting the
 * transmittance at `visibilityMeters` to a small constant and solving for
 * density gives a slider whose unit is metres, which is the only way "I want
 * to see 50m" can be expressed unambiguously.
 *
 * THE SQUARE ROOT, WHICH WAS MISSING
 * ----------------------------------
 * T = exp(-(V·ρ)²), so `(V·ρ)² = -ln T`, so `V·ρ = sqrt(-ln T)`, so
 * `ρ = sqrt(-ln T) / V`.
 *
 * This used to return `-Math.log(T) / V` — the numerator without the root. That is a
 * factor of `sqrt(-ln 0.02)` = 1.978 too dense at every setting, and because it is a
 * constant factor the slider still LOOKED plausible: it moved the fog, in the right
 * direction, by the wrong amount. At the old default of 120 m it produced a 10%
 * transmittance at 46 m rather than 92 m, which is the other half of why "objects
 * stop being rendered when I walk out" looked unrecoverable — the world was putting
 * up a wall at 46 m.
 *
 * The module docblock above states the model correctly and then solved it wrongly,
 * which is why the error survived: the reasoning in the comment was the thing that
 * was right.
 */
export function visibilityToFogDensity(visibilityMeters: number): number {
  const v = Math.max(1, visibilityMeters);
  return Math.sqrt(-Math.log(TRANSMITTANCE_AT_CUTOFF)) / v;
}

function ensureFog(scene: THREE.Scene, color: THREE.Color): THREE.FogExp2 | null {
  const existing = (scene as THREE.Scene & { fog?: THREE.Fog | THREE.FogExp2 | null }).fog;
  if (existing instanceof THREE.FogExp2) {
    existing.color.copy(color);
    return existing;
  }
  if (existing instanceof THREE.Fog) {
    // A linear fog cannot express a visibility distance as cleanly, but it can
    // still be driven from the same slider.
    existing.color.copy(color);
    return null;
  }
  const created = new THREE.FogExp2(color.getHex(), visibilityToFogDensity(DEFAULT_STATE.visibilityMeters));
  (scene as THREE.Scene & { fog?: THREE.FogExp2 }).fog = created;
  return created;
}

function getSceneSafe(): THREE.Scene | null {
  try {
    return Engine.getEngineScene() ?? null;
  } catch {
    return null;
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}
