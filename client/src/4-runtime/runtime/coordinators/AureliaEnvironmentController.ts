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
 * `density = sqrt(-ln(T)) / V`.
 *
 * THE SQUARE ROOT, WHICH WAS MISSING
 * ----------------------------------
 * This docblock used to read `density = -ln(T) / V`, the same algebra error the
 * code carried. `T = exp(-(V·rho)²)` inverts to `V·rho = sqrt(-ln T)`, NOT
 * `V·rho = -ln T`. The missing `sqrt` made every density a factor of 1.978 too
 * large — invisible, because a constant factor still makes the slider move the
 * fog in the right direction by the wrong amount.
 *
 * The conversion itself now lives in `2-systems/render/DayNightCycle`, below every
 * consumer, and is RE-EXPORTED from here for the call sites that already import
 * it from this module. There is one implementation, not two.
 *
 * Both the fog colour and the sky background are darkened together. Darkening
 * the fog without the sky produces the classic "black band above the horizon"
 * artifact, because distant geometry fades to fog colour while the sky stays
 * bright.
 */

import * as THREE from 'three';
import * as Engine from '../foundation/Engine';
import {
  TRANSMITTANCE_AT_CUTOFF,
  visibilityToFogDensity,
} from '@engine/2-systems/render/DayNightCycle';

// Re-exported so every call site that already imports the conversion from this
// module keeps working. ONE implementation, in the layer below every consumer —
// never a second copy with its own idea of what a metre of fog costs.
export { TRANSMITTANCE_AT_CUTOFF, visibilityToFogDensity };

/**
 * The frontier's authored daylight palette, used as the "bright" reference.
 *
 * `AURELIA_FOG_DAY` is the same colour as the sky on purpose: the fog is what a
 * far hill fades INTO, so a fog colour that is not the sky colour produces a
 * visible band at the horizon. It used to be a blue-grey of its own
 * (`0x77939d` against a `0x8fb5c8` sky) and that mismatch IS the blue distance
 * haze — the sky and the fog were two different colours 20 metres apart.
 */
const AURELIA_SKY_DAY = 0x9fd0e8;
const AURELIA_FOG_DAY = 0x9fd0e8;

/** Light intensity and colour at full daylight, before any darkening. */
const DAY_AMBIENT = 0.85;
const DAY_HEMISPHERE = 0.75;
const DAY_SUN = 1.5;
const SUN_DAY_COLOR = 0xffe6b0;

/**
 * Dusk/night targets.
 *
 * Both colours used to be BLUE-GREY (`0x0a1220` sky, `0x16202e` fog) and that is
 * exactly the "blue distance haze": the far hills faded into a fog colour that no
 * part of the sky ever painted. They are now the same near-black the sky dome
 * paints, so the world's horizon and the dome's horizon are one value.
 *
 * Ambient keeps a floor rather than going to zero, because a night that hides the
 * ground entirely makes the game unplayable — but the floor is a sixth of what it
 * was, and the moonlight (see the sky tandem) is what actually lights the world.
 */
const NIGHT_AMBIENT = 0.18;
const NIGHT_HEMISPHERE = 0.2;
const NIGHT_SUN = 0.1;
const NIGHT_SKY = 0x04060c;
const NIGHT_FOG = 0x04060c;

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
  // 220 m, LOWERED from 300.
  //
  // This is the number that actually governs draw distance, and until it was
  // measured it was the reason "up the draw distance" had no obvious knob. The
  // world builder authors `FogExp2(0x8fb5c8, 0.009)`, and the comment above used
  // to claim 120 was chosen to "match" it. It did not: `visibilityToFogDensity(120)`
  // is 0.01648, 1.8x DENSER than the authored density, so the effective visibility
  // was shorter than the authored fog implied — reached because `reapply()` runs at
  // the end of every build and overwrites the authored density.
  //
  // At 220 the fog reaches full occlusion where it says it does: 168 m to 10%
  // transmittance, 220 m to 2%, 239 m to 1%. Still inside the 600 m the slider
  // allows, and still short of the `cullMaxDistance` of 660 m, so props never pop in
  // at full opacity at either end of the slider.
  //
  // The number came down (300 -> 220) because the night tandem needs the far
  // terrain to LEAVE rather than hang in a blue haze, and because a prop that is
  // 98% fogged is a draw call with no visible output: pulling the cut in is a
  // fill-rate win, not just a look change. See `AureliaInstancedProps.cullBudget`.
  visibilityMeters: 220,
};

/** Named environment presets the settings panel or weather system can apply. */
export const ENVIRONMENT_PRESETS: Record<string, { darkness: number; visibilityMeters: number }> = {
  clear_day: { darkness: 0, visibilityMeters: 220 },
  clear_night: { darkness: 1, visibilityMeters: 140 },
  overcast_mist: { darkness: 0.35, visibilityMeters: 110 },
  foggy: { darkness: 0.2, visibilityMeters: 45 },
  storm_front: { darkness: 0.55, visibilityMeters: 30 },
  lunar_eclipse: { darkness: 0.8, visibilityMeters: 30 },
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
  /** Camp lantern point lights (E2), resolved by name with the other lights. */
  private lanterns: THREE.PointLight[] = [];

  /**
   * Density that was last written, so a restore can be detected as a no-op.
   * The scene fog is shared with the engine's fog module, and blindly rewriting
   * it every frame is both wasteful and fights the `restoreGeneratedWorldEnvironment`
   * path, which installs its own `FogExp2`.
   */
  private lastAppliedDensity: number | null = null;
  private lastAppliedDarkness: number | null = null;
  /**
   * True while the atmospheric sky tandem owns the scene's lights/fog/background.
   * While true, `apply()` is a no-op — the tandem is the single writer. Set true
   * by `reportTandemDarkness` (called by the tandem every frame), false by
   * `setTandemActive(false)` (called from the tandem's teardown).
   */
  private _tandemActive = false;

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
   * Apply a named environment preset. Drives darkness/visibility AND the ambient
   * weather VFX (dust motes, campfire sparks, snow flurry) so a weather change
   * is visible, not just a number. Unknown presets are ignored.
   */
  setPreset(id: string): void {
    const preset = ENVIRONMENT_PRESETS[id];
    if (!preset) return;
    this.setEnvironment(preset.darkness, preset.visibilityMeters);
    Engine.setWeatherVFXPreset(id);
  }

  /**
   * Report the darkness the world-atmosphere tandem (`?sky=1`) is driving, WITHOUT
   * writing it.
   *
   * While the sky tandem is active it owns the scene's lighting/fog per frame, so
   * this controller must not also write — two writers on one value is how a
   * brighter value starts overwriting a darker one mid-frame, and the last writer
   * wins rather than the right one. But the admin panel reads `getState()` to draw
   * its slider, and a slider that says "daylight" while the world is at full night
   * is the same class of lie as a switch that reads nothing.
   *
   * So the tandem reports its value HERE, the state stays truthful for the UI, and
   * the single writer stays single. The tandem calls this only when the value moves
   * materially, so it is not a per-frame allocation or a per-frame write.
   */
  reportTandemDarkness(darkness: number): void {
    this.darkness = clamp01(darkness);
    this._tandemActive = true;
    // Lanterns are NOT tandem-owned values (the tandem owns sun/ambient/fog),
    // so they still switch with reported darkness in tandem mode.
    this.driveLanterns(this.darkness);
  }

  /**
   * Tell the controller whether the atmospheric sky tandem is active.
   * While active, `apply()` does nothing — the tandem is the single writer.
   * Called from the tandem's teardown so admin/environment changes can
   * take over again once the sky is gone.
   */
  setTandemActive(active: boolean): void {
    this._tandemActive = active;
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
    // The atmospheric sky tandem owns every value this method writes while it
    // runs. Two writers on one value is how the last writer wins instead of
    // the right one — so stand down entirely while the tandem is active.
    if (this._tandemActive) return;

    const scene = getSceneSafe();
    if (!scene) return;

    this.resolveLights(scene);

    const t = this.darkness;

    this.driveLanterns(t);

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
  /** Pooled key-light cap for lanterns (E2): past this many, lanterns stay dark. */
  static readonly LANTERN_LIGHT_CAP = 8;

  /**
   * Switch camp lanterns with darkness: off by day, authored intensity at
   * full night, and never more than LANTERN_LIGHT_CAP burning lights however
   * many lantern meshes the world carries (the glow meshes still read as lit;
   * the POINT lights are the cost). Resolves lazily like the other lights.
   */
  private driveLanterns(darkness: number): void {
    if (this.lanterns.length === 0) {
      const scene = getSceneSafe();
      if (!scene) return;
      this.resolveLights(scene);
      if (this.lanterns.length === 0) return;
    }
    const cap = AureliaEnvironmentController.LANTERN_LIGHT_CAP;
    for (let index = 0; index < this.lanterns.length; index += 1) {
      const light = this.lanterns[index];
      const base = typeof light.userData.baseIntensity === 'number' ? light.userData.baseIntensity : light.intensity;
      light.intensity = index < cap ? base * darkness : 0;
    }
  }

  private resolveLights(scene: THREE.Scene): void {
    let ambient: THREE.Light | null = null;
    let hemisphere: THREE.Light | null = null;
    let sun: THREE.Light | null = null;
    const lanterns: THREE.PointLight[] = [];

    scene.traverse((object) => {
      const light = object as THREE.Light & { isHemisphereLight?: boolean };
      if (!(light as { isLight?: boolean }).isLight) return;
      if (object.name === 'aurelia_ambient_light' && !ambient) {
        ambient = light;
      } else if (object.name === 'aurelia_hemisphere_light' && !hemisphere) {
        hemisphere = light;
      } else if (object.name === 'aurelia_sun' && !sun) {
        sun = light;
      } else if (object.name === 'aurelia_lantern_light' && (object as THREE.PointLight).isPointLight) {
        lanterns.push(object as THREE.PointLight);
      }
    });

    if (ambient) this.ambient = ambient;
    if (hemisphere) this.hemisphere = hemisphere;
    if (sun) this.sun = sun;
    if (lanterns.length > 0) this.lanterns = lanterns;
  }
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
