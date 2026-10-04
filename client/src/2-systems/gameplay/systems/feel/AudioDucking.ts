/**
 * AudioDucking — turns an impact into a duck plus a micro-transient.
 *
 * THE PROBLEM THIS SOLVES
 * -----------------------
 * Fifty mobs exploding at once does not sound like fifty explosions. It sounds
 * like one loud smear, because every source sums into the same master bus and
 * the result clips. The mix does not recover for a few hundred milliseconds, so
 * the player is left deafened by the very moment that was supposed to be the
 * peak of the fight.
 *
 * Two mechanisms, both cheap:
 *
 *  1. DUCKING. A crit ducks the ambient bed and the ordinary weapon swings out of
 *     the way, so the impact is the loudest thing in the mix for the ~60 ms it
 *     lasts. This is sidechain compression with the impact as the trigger, done
 *     manually because the alternative — a `DynamicsCompressorNode` on the
 *     master — reacts to the summed signal and therefore ducks for EVERYTHING
 *     at once, which is the opposite of selective.
 *
 *  2. TRANSIENT INJECTION. A 15 ms, 100 Hz sine placed just ahead of the impact
 *     sample. Recorded impacts are mastered for listening, which means their low
 *     end is rolled off; the physical part of a hit is not in the file, so it is
 *     synthesised. See `AudioEngine.injectTransient`.
 *
 * WHY IT IS A PLAIN METHOD AND NOT A BUS SUBSCRIBER
 * -----------------------------------------------
 * The coordinator already drains the impact bus once per tick in a defined
 * order. Having each consumer also subscribe would mean the shake happened at
 * publish time and the audio at drain time, for no benefit. This exposes
 * `onImpact` and the coordinator calls it, so the whole layer has one ordering.
 */

import type { ImpactEvent } from './ImpactEvent';
import { ImpactKind } from './ImpactEvent';
import type { SoundCategory } from '../audio/AudioEngine';

/**
 * The narrow slice of audio this layer needs.
 *
 * Declared as a port rather than depending on the concrete `AudioEngine`,
 * following the adapter pattern `WeaponSystem` already uses for physics, health
 * and the entity manager. It matters here for a concrete reason: `AudioSystem`
 * holds its engine behind an `AudioBackend` interface that does not mention
 * ducking or transients, so a dependency on the concrete class could not be
 * satisfied from the audio system at all without widening that interface first.
 * `AudioEngine` satisfies this shape structurally, so nothing is lost.
 *
 * Both members are required, not optional: a half-capable audio port would make
 * "ducking is broken" indistinguishable from "ducking was never wired", which is
 * the same failure the coordinator's `attachHitstop` counts are there to avoid.
 */
export interface FeelAudioPort {
  duck(categories: SoundCategory[], depthDb: number, holdMs: number): void;
  injectTransient(options: {
    frequency?: number;
    durationMs?: number;
    gain?: number;
    category?: SoundCategory;
    position?: { x: number; y: number; z: number };
  }): void;
}

export interface AudioDuckingConfig {
  /** Negative dB. -6 is the spec's value and is a good default. */
  depthDb: number;
  /** How long the duck holds before releasing, in ms. Spec: 60. */
  holdMs: number;
  /** Categories pushed out of the way on a crit. */
  duckedCategories: SoundCategory[];
  /** Impacts at or above this kind get a transient. */
  transientMinKind: number;
  transientFrequency: number;
  transientDurationMs: number;
  /** Transient peak at the reference damage below. */
  transientGain: number;
  /** Damage at which transientGain is reached. Above this it stops growing. */
  referenceDamage: number;
}

export const DEFAULT_AUDIO_DUCKING_CONFIG: AudioDuckingConfig = {
  depthDb: -6,
  holdMs: 60,
  duckedCategories: ['ambient', 'weapon'],
  transientMinKind: ImpactKind.Heavy,
  transientFrequency: 100,
  transientDurationMs: 15,
  transientGain: 0.5,
  referenceDamage: 120,
};

export class AudioDucking {
  private readonly config: AudioDuckingConfig;
  private audio: FeelAudioPort | null;
  private enabled = true;
  private duckCount = 0;
  private transientCount = 0;

  constructor(audio: FeelAudioPort | null, config: Partial<AudioDuckingConfig> = {}) {
    this.config = { ...DEFAULT_AUDIO_DUCKING_CONFIG, ...config };
    this.audio = audio;
  }

  /**
   * Late-bind the Web Audio engine. The engine is created behind a user-gesture
   * unlock, so at gameplay-bootstrap time it may not exist yet; binding it later
   * is normal and not a special case.
   */
  attachAudio(audio: FeelAudioPort | null): void {
    this.audio = audio;
  }

  get isAttached(): boolean { return this.audio !== null; }

  setEnabled(enabled: boolean): void { this.enabled = enabled; }

  get duckTriggerCount(): number { return this.duckCount; }
  get transientTriggerCount(): number { return this.transientCount; }

  /**
   * @param impact BORROWED — read what you need, do not retain.
   */
  onImpact(impact: ImpactEvent): void {
    if (!this.enabled || !this.audio) return;

    const isFinisher = impact.kind >= ImpactKind.Finisher;
    const isCrit = impact.isCrit || impact.kind >= ImpactKind.Crit;

    if (isCrit || isFinisher) {
      this.audio.duck(
        this.config.duckedCategories,
        this.config.depthDb,
        this.config.holdMs,
      );
      this.duckCount++;
    }

    if (impact.kind >= this.config.transientMinKind) {
      // Damage-scaled, saturating. A linear scale makes a 900-damage shotgun
      // blast clip the master bus, which reintroduces exactly the problem the
      // ducking was meant to solve.
      const t = Math.min(1, Math.max(0, impact.damage) / this.config.referenceDamage);
      const shaped = t * (2 - t);
      this.audio.injectTransient({
        frequency: this.config.transientFrequency,
        durationMs: this.config.transientDurationMs,
        gain: this.config.transientGain * (isFinisher ? 1.4 : isCrit ? 1.2 : 1) * shaped,
        category: 'weapon',
        position: { x: impact.targetX, y: impact.targetY, z: impact.targetZ },
      });
      this.transientCount++;
    }
  }

  destroy(): void {
    this.enabled = false;
    this.duckCount = 0;
    this.transientCount = 0;
  }
}
