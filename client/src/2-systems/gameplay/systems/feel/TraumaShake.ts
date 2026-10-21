/**
 * TraumaShake — impact shake as a decaying trauma field, not white noise.
 *
 * REPLACES TWO THINGS, both of which are the amateur version
 * ----------------------------------------------------------
 *  1. `2-systems/render/effects/CameraEffects.ts` — sine sway plus
 *     `Engine.random.next()` jitter added to the camera every frame. That is
 *     per-frame noise with no relationship to what just happened: a light hit
 *     and a killing blow move the camera the same amount, and the motion is
 *     uncorrelated frame to frame, which the eye reads as "the camera is
 *     broken" rather than "I hit something".
 *  2. The HUD-side shake in `4-runtime/ui/HitFeedback.ts` (white noise, linear
 *     decay, position-only, Z hard-zero).
 *
 * THE MODEL
 * ---------
 * `trauma` is a single scalar in [0,1]. Impacts add to it; it decays; the
 * camera offset is `trauma^2 * max * noise(t)`.
 *
 * The squaring is the whole point. At trauma 0.2 the camera moves 4% of max; at
 * trauma 1.0 it moves 100% of max. A light hit is a suggestion you can ignore,
 * a crit is unmistakable, and the difference is legible without ever tuning a
 * per-weapon constant.
 *
 * ROLL DOMINANCE
 * --------------
 * Translation and rotation are computed from separate noise samples and are not
 * derived from one another, so the motion never looks like a single vector being
 * scaled. `rollShare` biases the gain toward the Z roll, capped at ~1.5 degrees.
 * Small camera translation reads as the camera shaking; small camera ROLL reads
 * as the player's head taking the hit, and it stays legible at any range, which
 * a few millimetres of translation does not.
 *
 * DECAY — a documented deviation
 * -----------------------------
 * The spec writes `trauma = max(0, trauma - decayRate * dt)` and calls it
 * exponential. Subtracting a constant is LINEAR decay, and it has a visible
 * artefact: the shake arrives at a constant speed and stops dead, which reads as
 * a cut. This uses true exponential decay, `trauma *= exp(-decayRate * dt)`,
 * which is fast at first and eases out. Same feel, no stop-frame.
 *
 * DETERMINISM
 * -----------
 * Time is advanced by a caller-supplied FIXED dt, never by `performance.now()`.
 * Two replays of the same impacts produce the same offsets on the same tick.
 * That is what makes this assertable in a headless test instead of eyeballed.
 */

import { PerlinNoise } from './Deterministic';
// `feel/` sits three levels below `2-systems/` (systems → gameplay → 2-systems),
// so the camera adapter is `../../../camera/`, not `../../camera/`.
import { getCameraStateAdapter, type CameraStateAdapter } from '../../../camera/CameraStateAdapter';

export const TRAUMA_POSITION_CHANNEL = 'feel-trauma-position';
export const TRAUMA_ROTATION_CHANNEL = 'feel-trauma-rotation';

const DEG_TO_RAD = Math.PI / 180;

export interface TraumaShakeConfig {
  /** Metres of translation at trauma = 1. */
  maxPositionOffset: number;
  /** Radians of roll at trauma = 1. */
  maxRollRadians: number;
  /**
   * Share of the GAIN that goes into roll rather than translation, 0..1.
   *
   * Precise about what this is, because the spec's phrasing invites a
   * misreading: it is a split of amplitude gain, not of perceptual force.
   * Because perceived force goes as amplitude squared, a 0.8 gain share is
   * roughly a 0.64 share of the energy, and once translation is converted to
   * its angular equivalent at a combat distance the realised split lands nearer
   * 60/40. The defaults were chosen so roll is clearly dominant in the units
   * the eye receives; they do not deliver a literal 80/20 and this comment does
   * not pretend otherwise. `FeelLayer.test.ts` measures what is actually
   * produced rather than asserting the number from the prose.
   */
  rollShare: number;
  /** Higher = faster decay. At 4.5 the shake is visually gone in ~250 ms. */
  decayRate: number;
  /** Perlin samples per second. ~28 is fast enough to feel percussive. */
  frequency: number;
  /** fBm octaves. 1 = clean jolt, 2 = jolt plus low rumble. */
  octaves: number;
  noiseSeed: number;
  /** Trauma added per unit of incoming magnitude (the shakeSink contract). */
  magnitudeToTrauma: number;
  /**
   * Minimum incoming magnitude (0..1) required to add ANY trauma.
   *
   * Without this, a pistol tap dealing 3–5 damage against a reference of 60
   * still produces `magnitudeForDamage(5) ≈ 0.29`, which the old config
   * amplified to `trauma += 0.25` on every single hit. The player reported
   * this as "glitchy nervig" — a constant low-level judder that never reads
   * as an impact because it never stops.
   *
   * 0.15 ≈ damage 5.4 against the reference — a hit must be at least a
   * chipDamage-before-crit to register. The TraumaShake curve already
   * squares the trauma, so a magnitude of 0.15 contributes only 2.25% of
   * max offset; gating below that is the difference between "the camera
   * notices something happened" and "the camera is broken".
   */
  minimumImpactMagnitude: number;
}

export const DEFAULT_TRAUMA_CONFIG: TraumaShakeConfig = {
  maxPositionOffset: 0.018,
  // 0.1 degrees. Past this the roll stops reading as impact and starts reading
  // as a camera fault.
  maxRollRadians: 0.1 * DEG_TO_RAD,
  rollShare: 0.8,
  decayRate: 4.5,
  frequency: 28,
  octaves: 2,
  noiseSeed: 0x5eed,
  magnitudeToTrauma: 0.085,
  minimumImpactMagnitude: 0.15,
};

export class TraumaShake {
  /**
   * Damage at which a single hit reaches full trauma.
   *
   * The square root is the whole reason this is not linear. A linear scale makes
   * a shotgun blast slam the trauma to its ceiling while a pistol tap barely
   * registers, and there is no reference damage that makes both land in the
   * middle. The curve puts a rifle shot there instead.
   */
  static readonly REFERENCE_DAMAGE = 60;

  static magnitudeForDamage(damage: number): number {
    if (!Number.isFinite(damage) || damage <= 0) return 0;
    return Math.min(1, Math.sqrt(damage / TraumaShake.REFERENCE_DAMAGE));
  }

  private readonly config: TraumaShakeConfig;
  private readonly noise: PerlinNoise;
  private readonly adapter: CameraStateAdapter | null;

  private trauma = 0;
  private time = 0;
  private enabled = true;
  private active = false;
  /** True only while this class actually owns the camera channels. */
  private channelsWritten = false;

  /**
   * The multiplier applied to the camera motion this class produces.
   *
   * 1 is the full shake, 0 is no shake at all. The accessibility layer owns
   * the number: a player who asked for reduced motion gets no camera shake,
   * and the hit is still reported — through the COLOUR cue (the struck
   * entity's hit flash), which is not motion. The scale is applied at the
   * ONE place the offset reaches the camera, so there is no second copy of
   * the answer to drift.
   */
  private motionScale = 1;

  // Reused so the render path allocates nothing per frame.
  private readonly posOffset = { x: 0, y: 0, z: 0 };
  private readonly rotOffset = { x: 0, y: 0, z: 0 };

  constructor(config: Partial<TraumaShakeConfig> = {}, adapter?: CameraStateAdapter | null) {
    this.config = { ...DEFAULT_TRAUMA_CONFIG, ...config };
    this.noise = new PerlinNoise(this.config.noiseSeed);
    this.adapter = adapter ?? getCameraStateAdapter();
  }

  /**
   * THE MOUNT POINT. This signature is the existing
   * `AbilitySystem.setShakeSink((magnitude: number) => void)` contract, which
   * `AbilitySystem._spawnImpactVFX` already calls with a damage-scaled
   * magnitude in 0..1. Wiring is therefore one line at bootstrap and needs no
   * change to the 4924-line ability system.
   *
   * The `minimumImpactMagnitude` gate is applied here so that chip damage
   * (pistol taps, pellet grazes) does not accumulate a constant low-level
   * judder that reads as a camera fault rather than an impact.
   */
  onImpactMagnitude(magnitude: number): void {
    if (!this.enabled) return;
    if (!Number.isFinite(magnitude) || magnitude <= 0) return;
    if (magnitude < this.config.minimumImpactMagnitude) return;
    this.trauma = Math.min(1, this.trauma + magnitude * this.config.magnitudeToTrauma);
  }

  get traumaLevel(): number { return this.trauma; }
  get isActive(): boolean { return this.active; }

  /**
   * The motion multiplier, 0..1. Read by the tests and by the debug overlay.
   */
  get motionAmount(): number { return this.motionScale; }

  /**
   * Set the motion multiplier.
   *
   * 0 releases the camera channels immediately rather than waiting for the
   * next update: a player who turns reduced motion on mid-shake should not
   * have to sit through the rest of that shake.
   */
  setMotionScale(scale: number): void {
    const next = Number.isFinite(scale) ? Math.min(1, Math.max(0, scale)) : 1;
    if (next === this.motionScale) return;
    this.motionScale = next;
    if (next <= 0) {
      this.active = false;
      this.releaseChannels();
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.releaseChannels();
  }

  /**
   * Advance one fixed tick. Call once per rendered frame with the SAME dt the
   * simulation uses — passing a variable frame dt here would make the shake
   * frame-rate dependent and break replay determinism for no visual gain.
   */
  update(fixedDt: number): void {
    if (!this.enabled) {
      this.releaseChannels();
      return;
    }

    if (this.trauma > 0) {
      this.trauma *= Math.exp(-this.config.decayRate * fixedDt);
      // Snap to zero instead of asymptoting: a shake that never quite stops
      // keeps the Perlin sampler running forever.
      if (this.trauma < 1e-4) this.trauma = 0;
    }
    this.time += fixedDt * this.config.frequency;

    if (this.trauma === 0) {
      this.releaseChannels();
      this.active = false;
      return;
    }

    this.active = this.motionScale > 0;
    this.applyTrauma();
  }

  private applyTrauma(): void {
    // Reduced motion: the camera does not move. The channels are RELEASED
    // rather than written as zero, so the camera's own offset stack is not
    // left holding an entry for an effect that is not running.
    if (this.motionScale <= 0) {
      this.releaseChannels();
      return;
    }

    const c = this.config;
    const t = this.time;
    const squared = this.trauma * this.trauma;

    // Separate samples per axis. Sharing one sample across x and y would make
    // the camera slide along a single diagonal line.
    const nx = this.noise.fbm3(t, 0.0, 0.0, c.octaves);
    const ny = this.noise.fbm3(0.0, t, 31.7, c.octaves);
    const nr = this.noise.fbm3(11.3, 47.1, t, c.octaves);

    const positionGain = c.maxPositionOffset * (1 - c.rollShare);
    const rollGain = c.maxRollRadians * c.rollShare;

    // The motion scale is applied HERE — the one place the offset reaches
    // the camera. Applying it to the trauma instead would change how fast
    // the shake decays, which is a different (and wrong) thing to change.
    const gain = this.motionScale;

    this.posOffset.x = nx * squared * positionGain * gain;
    this.posOffset.y = ny * squared * positionGain * gain;
    this.posOffset.z = 0;

    // A touch of pitch on top of the roll: pure roll alone can look mechanical,
    // because a real head impact rotates on two axes.
    this.rotOffset.x = ny * squared * rollGain * 0.25 * gain;
    this.rotOffset.y = 0;
    this.rotOffset.z = nr * squared * rollGain * gain;

    if (!this.adapter) return;
    this.adapter.setPositionOffset(TRAUMA_POSITION_CHANNEL, this.posOffset);
    this.adapter.setRotationOffset(TRAUMA_ROTATION_CHANNEL, this.rotOffset);
    this.channelsWritten = true;
  }

  private releaseChannels(): void {
    if (!this.adapter || !this.channelsWritten) return;
    this.adapter.clearPositionOffset(TRAUMA_POSITION_CHANNEL);
    this.adapter.clearRotationOffset(TRAUMA_ROTATION_CHANNEL);
    this.channelsWritten = false;
  }

  destroy(): void {
    this.releaseChannels();
    this.trauma = 0;
    this.time = 0;
    this.active = false;
    this.enabled = false;
  }
}
