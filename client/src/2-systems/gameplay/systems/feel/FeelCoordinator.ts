/**
 * FeelCoordinator — owns the impact bus and every consumer, and is the single
 * place the rest of the engine talks to.
 *
 * WHY ONE OWNER
 * -------------
 * Five subsystems each subscribing to impacts independently would each pick
 * their own moment in the frame to act, and the shake would land on the render
 * frame while the hitstop landed on the simulation tick. This drains once, in a
 * fixed order, at a fixed point. The order is the design:
 *
 *   1. bus.setTick        — impacts published from now on carry this tick
 *   2. drain               — every consumer sees every impact, in resolve order
 *   3. hitstop.tick()      — the freeze for the NEXT tick is decided here
 *   4. trauma / fov update — continuous state, advanced by the fixed dt
 *
 * Hitstop is applied in step 2 and consumed in step 3, so a hit resolved this
 * tick freezes the entity for the following tick rather than retroactively for
 * one that has already been simulated.
 *
 * THE DENSE-INDEX TENSION — stated plainly
 * ---------------------------------------
 * `HitstopStorage` is a kernel SoA and therefore indexes by DENSE INDEX, not by
 * string entity id. The live melee path (`WeaponSystem`, `AbilitySystem`) is
 * still AoS with string ids. Rather than pretend otherwise, the coordinator
 * takes an optional `resolveDenseIndex` port. Kernel-resident entities get real
 * per-entity freeze; AoS entities that do not resolve are skipped and counted in
 * `unresolvedFreezeCount`, which is the number to watch when deciding whether
 * the DOD migration has reached the melee path yet. No silent no-ops.
 */

import { ImpactBus, DEFAULT_IMPACT_CAPACITY } from './ImpactBus';
import { ImpactKind, ticksForImpactKind, type ImpactEvent } from './ImpactEvent';
import type { HitstopStorage } from '@engine/1-kernel/core/kernel/HitstopStorage';
import type { PoiseStorage } from '@engine/1-kernel/core/kernel/PoiseStorage';
import { TraumaShake, type TraumaShakeConfig } from './TraumaShake';
import { FovImpulse, type FovImpulseConfig } from './FovImpulse';
import { AudioDucking, type AudioDuckingConfig } from './AudioDucking';
import type { FeelAudioPort } from './AudioDucking';
import { HitFlash, type HitFlashConfig, type HitFlashMeshPort } from './HitFlash';
// The accessibility state lives at 2-systems/render/ui because it is a
// PRESENTATION preference, and this layer is 2-systems too — so the import
// is sideways, not upward. The feel layer is the READER of the reduced-motion
// preference; see `applyMotionPreference` below.
import { isReducedMotion, onAccessibilityChange } from '@engine/2-systems/render/ui/AccessibilityPreferences';
// `feel/` sits three levels below `2-systems/` (systems → gameplay → 2-systems).
import type { CameraStateAdapter } from '../../../camera/CameraStateAdapter';
import { triggerBulletTime } from '../../../graphics/BulletTimeClock';
import { spawnHitSplat, spawnKillSplat, clearBloodSplats } from '@engine/2-systems/render/BloodSplatField';

/** Maps a string entity id to a kernel dense index, or -1 if not resident. */
export type DenseIndexResolver = (entityId: string) => number;

/** 60 Hz. The feel layer's step, independent of the render frame rate. */
export const FEEL_FIXED_STEP = 1 / 60;

/** Matches the engine loop's own frame-delta clamp, so a stall cannot spiral. */
export const MAX_FRAME_DT = 0.1;

/**
 * Extra shake for hitting more than one target with the same action, per target.
 *
 * Small on purpose. One shotgun blast across five mobs should read heavier than
 * the same blast into one wall, but it should not feel like five separate
 * impacts — the pellets are one trigger pull.
 */
export const SHAKE_BONUS_PER_EXTRA_TARGET = 0.08;

/** Ceiling on that bonus, so a crowd engagement cannot run away with it. */
export const MAX_SHAKE_TARGET_BONUS_TARGETS = 4;

/**
 * Poise spent by an impact of each kind, per tier.
 *
 * THE RATIO IS THE DESIGN
 * -----------------------
 * Light spends nothing at all: a jab that interrupts is the bug this whole
 * hierarchy exists to fix, and "nothing" is the only correct answer for a hit the
 * player lands every second. From there each tier costs roughly three times the
 * last, so a mob with 100 poise takes nine HEAVIES to break, and the player
 * learns that the answer to an armoured husk is to commit, rather than that the
 * answer is to hold the mouse button.
 *
 * ⚠ The Crit entry is currently UNREACHABLE, and light hits cost nothing rather
 * than costing something small. `phase3-gameplay.ts` classifies every impact with
 * a literal `isCrit: false`, so `classify` returns only Light, Heavy or
 * Finisher — 12 is therefore the highest poise cost the live game can charge, and
 * "folds to a crit" is aspirational. See the CRIT section in INTEGRATION.md: no
 * `WeaponDefinition` carries a crit chance, so there is nothing to forward yet.
 *
 * FINISHER IS NOT DOUBLE-SPENT. A killing blow staggers a corpse, and the corpse's
 * stagger is invisible, so it spends nothing here and leaves the poise bar to the
 * mob's own death animation.
 */
export const POISE_COST_PER_KIND = [0, 12, 34, 0] as const;

export interface FeelCoordinatorOptions {
  busCapacity?: number;
  hitstop?: HitstopStorage | null;
  trauma?: Partial<TraumaShakeConfig>;
  fov?: Partial<FovImpulseConfig>;
  audio?: Partial<AudioDuckingConfig>;
  audioEngine?: FeelAudioPort | null;
  /**
   * The struck entity's material flash. Without a mesh port the flash is inert
   * and the rest of the layer is unaffected — `isFlashAttached` reports it.
   */
  hitFlashPort?: HitFlashMeshPort | null;
  hitFlash?: Partial<HitFlashConfig>;
  cameraAdapter?: CameraStateAdapter | null;
  resolveDenseIndex?: DenseIndexResolver | null;
  /** Freeze the attacker as well as the target. */
  freezeAttacker?: boolean;
  /**
   * Drag the presentation clock down on a killing crit. On by default; the
   * effect is cosmetic, so turning it off costs nothing else.
   */
  bulletTime?: boolean;
  /**
   * Poise cost per impact kind, index-aligned with `ImpactKind`. Overridable
   * because the taxonomy is content: a rapier that interrupts on every poke is a
   * different weapon, not a different engine.
   */
  poiseCostPerKind?: readonly number[];
  /**
   * Blood in the world, painted by depth reconstruction. On by default.
   *
   * Cosmetic, and cheaper to justify than to disable: the splats live in a
   * world-space ring that the composite resolves against the depth buffer, so they
   * follow whatever geometry is actually there and need no projection pass.
   */
  bloodSplats?: boolean;
}

export class FeelCoordinator {
  readonly bus: ImpactBus;
  readonly traumaShake: TraumaShake;
  readonly fovImpulse: FovImpulse;
  readonly audioDucking: AudioDucking;

  /** Optional: the renderer is not guaranteed to exist at bootstrap. */
  readonly hitFlash: HitFlash | null;

  /** Retried until the audio engine exists; then dropped. See setAudioProvider. */
  private audioProvider: (() => FeelAudioPort | null) | null = null;

  private hitstop: HitstopStorage | null;
  private resolveDenseIndex: DenseIndexResolver | null;
  private readonly freezeAttacker: boolean;
  private readonly bulletTimeEnabled: boolean;
  private poise: PoiseStorage | null = null;
  private readonly poiseCostPerKind: readonly number[];
  private readonly bloodSplatsEnabled: boolean;
  /** Diagnostics: hits the poise budget absorbed versus broke. */
  private poiseAbsorbed = 0;
  private poiseBroken = 0;
  private unresolvedPoise = 0;

  /**
   * Cancels the reduced-motion subscription.
   *
   * A subscription that cannot be cancelled is a leak, and this coordinator is
   * rebuilt on every phase reload — so the old one would still be listening
   * and would still be pushing a motion scale at a destroyed camera.
   */
  private unsubscribeAccessibility: (() => void) | null = null;

  private readonly fixedStep = FEEL_FIXED_STEP;

  private tick = 0;
  private enabled = true;
  /** Leftover time that did not fill a whole fixed step. */
  private accumulator = 0;
  // Backing fields. Named apart from the public getters below — a private field
  // and a getter of the same name are a duplicate identifier, not a pair.
  private drained = 0;
  private unresolvedFreezes = 0;
  private frozenLastTick = 0;

  /**
   * Flash strength per entity for the current tick, applied in flushTickShake.
   * Merged with a max, so pellets do not strobe and a later crit outranks the
   * chip damage that preceded it.
   */
  private readonly tickFlash = new Map<string, number>();

  /**
   * Targets already counted this tick, so a spread weapon that lands eight
   * pellets on one mob counts as one target, not eight.
   */
  private readonly tickTargets = new Set<string>();
  private tickPeakMagnitude = 0;

  /**
   * ONE SHAKE PER TICK, taken from the strongest single impact.
   *
   * This replaced adding trauma per impact, and the reason is a bug the shotgun
   * found immediately: a spread weapon fires many pellets, each one a separate
   * `applyDamage` call and therefore a separate impact on the bus. Adding trauma
   * per impact meant a single trigger pull added trauma ten or twenty times and
   * slammed the model to its ceiling, so a shotgun shook at maximum strength
   * and a pistol tap barely registered. The camera was reacting to how many
   * times the game TOLD it about the hit, not to how hard the hit was.
   *
   * Taking the peak magnitude over the tick fixes that directly: a shotgun and a
   * pistol dealing the same damage per pellet now shake the same amount, which
   * is correct — the pellets are one action.
   *
   * Hitting SEVERAL targets does add a little, capped, because one blast across
   * five mobs should read heavier than the same blast into one wall. The bonus
   * is per distinct target and cannot push the total past the ceiling.
   */
  private flushTickShake(): void {
    if (this.tickPeakMagnitude > 0) {
      const extraTargets = Math.min(MAX_SHAKE_TARGET_BONUS_TARGETS, this.tickTargets.size - 1);
      const bonus = 1 + SHAKE_BONUS_PER_EXTRA_TARGET * Math.max(0, extraTargets);
      this.traumaShake.onImpactMagnitude(this.tickPeakMagnitude * bonus);
    }
    // One flash per entity per tick, for the same reason the shake is: a shotgun
    // is one action, and flashing on every pellet strobes the mob white/black
    // several times inside a single frame.
    if (this.hitFlash) {
      for (const [entityId, peak] of this.tickFlash) {
        this.hitFlash.flash(entityId, peak);
      }
    }
    this.tickPeakMagnitude = 0;
    this.tickTargets.clear();
    this.tickFlash.clear();
  }

  /** Reused so the drain visitor allocates nothing. */
  private readonly visitor = (impact: ImpactEvent): void => {
    this.handleImpact(impact);
  };

  constructor(options: FeelCoordinatorOptions = {}) {
    this.bus = new ImpactBus(options.busCapacity ?? DEFAULT_IMPACT_CAPACITY);
    this.hitstop = options.hitstop ?? null;
    this.resolveDenseIndex = options.resolveDenseIndex ?? null;
    this.freezeAttacker = options.freezeAttacker ?? true;
    this.bulletTimeEnabled = options.bulletTime ?? true;
    this.poiseCostPerKind = options.poiseCostPerKind ?? POISE_COST_PER_KIND;
    this.bloodSplatsEnabled = options.bloodSplats ?? true;

    this.traumaShake = new TraumaShake(options.trauma ?? {}, options.cameraAdapter);
    this.fovImpulse = new FovImpulse(options.fov ?? {}, options.cameraAdapter);
    this.audioDucking = new AudioDucking(options.audioEngine ?? null, options.audio ?? {});
    this.hitFlash = options.hitFlashPort
      ? new HitFlash(options.hitFlashPort, options.hitFlash ?? {})
      : null;

    // The reduced-motion preference, applied once here so the very first
    // impact already respects it, and subscribed so a change mid-match takes
    // effect immediately.
    this.applyMotionPreference();
    this.unsubscribeAccessibility = onAccessibilityChange(() => this.applyMotionPreference());
  }

  /**
   * THE READER OF THE REDUCED-MOTION PREFERENCE.
   *
   * This is the one place the feel layer asks "is motion reduced?", and the
   * one place the answer is turned into an amplitude. Two consumers, one
   * decision:
   *
   *   - the trauma shake drops to ZERO, so the camera does not move;
   *   - the FOV impulse drops to ZERO, so the framing does not tighten.
   *
   * WHAT IS LEFT IS THE COLOUR CUE, and it is left ON PURPOSE. The struck
   * entity still flashes (`HitFlash`), the blood still splats, and the HUD's
   * damage vignette still fires. Reduced motion removes the CAMERA moving;
   * it does not remove the player being told that they hit something. A
   * "reduced motion" mode that also removed the feedback would be worse than
   * no accessibility mode at all.
   */
  private applyMotionPreference(): void {
    const scale = isReducedMotion() ? 0 : 1;
    this.traumaShake.setMotionScale(scale);
    this.fovImpulse.setMotionScale(scale);
  }

  /**
   * THE HANDSHAKE FUNCTION.
   *
   * Hand this to `AbilitySystem.setShakeSink(...)`. That method already exists
   * and is already called by `_spawnImpactVFX` with a damage-scaled magnitude,
   * so the trauma model replaces the old behaviour without touching the ability
   * system.
   */
  readonly shakeSink = (magnitude: number): void => {
    this.traumaShake.onImpactMagnitude(magnitude);
  };

  get currentTick(): number { return this.tick; }
  get lastFrozenCount(): number { return this.frozenLastTick; }
  get impactsDrained(): number { return this.drained; }
  get unresolvedFreezeCount(): number { return this.unresolvedFreezes; }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.traumaShake.setEnabled(enabled);
    this.fovImpulse.setEnabled(enabled);
    this.audioDucking.setEnabled(enabled);
    this.hitFlash?.setEnabled(enabled);
    if (enabled) return;
    this.accumulator = 0;
    this.tickPeakMagnitude = 0;
    this.tickTargets.clear();
    this.tickFlash.clear();
    this.bus.drain(() => {});
    this.hitstop?.clear();
    this.poise?.clear();
    clearBloodSplats();
    this.poiseAbsorbed = 0;
    this.poiseBroken = 0;
    this.unresolvedPoise = 0;
  }

  get isFlashAttached(): boolean {
    return this.hitFlash !== null;
  }

  /**
   * Late-bind the hit-freeze storage and its id resolver.
   *
   * Split from the constructor because the kernel's `SimulationKernel` is not
   * guaranteed to exist yet when the gameplay phase runs, and because a
   * coordinator rebuilt on a phase reload would otherwise have to be rebuilt
   * again just to pick up the kernel. Until this is called, impacts still shake
   * and duck — only the freeze is missing, and `unresolvedFreezeCount` is not
   * incremented either, so a missing binding is visible as a frozen-at-zero
   * count rather than as a wall of errors.
   */
  attachHitstop(hitstop: HitstopStorage | null, resolveDenseIndex: DenseIndexResolver | null): void {
    this.hitstop = hitstop;
    this.resolveDenseIndex = resolveDenseIndex;
  }

  get isHitstopAttached(): boolean {
    return this.hitstop !== null && this.resolveDenseIndex !== null;
  }

  /**
   * Late-bind the poise budget, alongside the hitstop binding.
   *
   * Takes no resolver: it reuses the one `attachHitstop` already installed, for
   * the same reason — a second string-id-to-dense-index function would be a second
   * thing to get out of step with the first.
   *
   * Without it, impacts still shake, freeze and flash, and nothing interrupts a
   * mob any more than often. That is inert rather than broken, so `isPoiseAttached`
   * reports it instead of failing silently.
   */
  attachPoise(poise: PoiseStorage | null): void {
    this.poise = poise;
  }

  get isPoiseAttached(): boolean {
    return this.poise !== null && this.resolveDenseIndex !== null;
  }

  /** How many impacts the poise budget absorbed and broke, for diagnostics. */
  get poiseStats(): { absorbed: number; broken: number; unresolved: number } {
    return { absorbed: this.poiseAbsorbed, broken: this.poiseBroken, unresolved: this.unresolvedPoise };
  }

  /**
   * Late-bind the Web Audio engine.
   *
   * Without it, ducking and transients are inert — `isAudioAttached` reports
   * false, so that state is visible rather than silent. The engine lives behind
   * a user-gesture unlock and is not constructed by the gameplay phase, so the
   * binding has to happen wherever the audio system is built:
   *
   *   const backend = audioSystem.getAudioBackend();
   *   if (backend.duck && backend.injectTransient) {
   *     getBoundFeelCoordinator()?.attachAudio({
   *       duck: backend.duck.bind(backend),
   *       injectTransient: backend.injectTransient.bind(backend),
   *     });
   *   }
   *
   * The two-step check is deliberate. `FeelAudioPort` requires both members, so
   * handing it a backend that lacks either would fail to type-check rather than
   * compile into a duck call that quietly does nothing.
   */
  attachAudio(audio: FeelAudioPort | null): void {
    this.audioProvider = null;
    this.audioDucking.attachAudio(audio);
  }

  /**
   * Supply a resolver for the audio engine, retried until it succeeds.
   *
   * THE ORDERING PROBLEM THIS SOLVES
   * ------------------------------
   * The engine is built behind a user-gesture unlock and is not constructed by the
   * gameplay phase, so a one-shot `attachAudio` from Phase 3 binds nothing and
   * fails silently — ducking and transients stay inert and nothing reports it. The
   * provider is polled from `update()` until it returns a port, so the binding
   * succeeds whenever the engine appears, in either construction order.
   *
   * It is called only until the first success and then dropped, so an expensive
   * provider is paid for during startup and never again.
   *
   * Wire it where `new AudioSystem(...)` happens:
   *
   *   getBoundFeelCoordinator()?.setAudioProvider(() => {
   *     const backend = audioSystem.getAudioBackend();
   *     return backend.duck && backend.injectTransient ? {
   *       duck: backend.duck.bind(backend),
   *       injectTransient: backend.injectTransient.bind(backend),
   *     } : null;
   *   });
   *
   * The two-step check is deliberate: `FeelAudioPort` requires both members, so a
   * backend lacking either fails to type-check rather than compiling into a duck
   * call that quietly does nothing.
   */
  setAudioProvider(provider: (() => FeelAudioPort | null) | null): void {
    this.audioProvider = provider;
  }

  get isAudioAttached(): boolean {
    return this.audioDucking.isAttached;
  }

  /**
   * Queue an impact. Call from the damage resolution site; it does not act.
   */
  publishImpact(
    kind: number,
    attackerId: string,
    targetId: string,
    weaponId: string,
    attackerX: number, attackerY: number, attackerZ: number,
    targetX: number, targetY: number, targetZ: number,
    damage: number,
    isCrit: boolean,
    isKill: boolean,
  ): void {
    if (!this.enabled) return;
    this.bus.publish(
      kind, attackerId, targetId, weaponId,
      attackerX, attackerY, attackerZ,
      targetX, targetY, targetZ,
      damage, isCrit, isKill,
    );
  }

  /**
   * Advance by ELAPSED time, in whole fixed steps.
   *
   * Takes a frame delta, not a fixed one, and that is deliberate. A caller that
   * is handed a variable frame dt and passes it straight through would make
   * every trauma value frame-rate dependent, which is the one property this
   * whole layer exists to guarantee. Consuming the elapsed time through an
   * accumulator means the SEQUENCE of fixed steps is identical whether the
   * caller runs at 60, 144 or 20 fps, and the partial step is carried rather
   * than dropped.
   *
   * The frame delta is clamped the same way the engine's own loop clamps it
   * (`GameLoop.ts:98`), so a stall cannot make this catch up in a burst that
   * freezes the next frame instead.
   */
  update(frameDt: number): void {
    if (!this.enabled) return;
    if (!Number.isFinite(frameDt) || frameDt <= 0) return;

    this.accumulator += Math.min(frameDt, MAX_FRAME_DT);

    while (this.accumulator >= this.fixedStep) {
      this.accumulator -= this.fixedStep;
      this.stepOnce(this.fixedStep);
    }
  }

  private stepOnce(fixedDt: number): void {
    // Retried here, not in the constructor: the audio engine appears behind a
    // user-gesture unlock, so at construction time it may not exist yet.
    if (this.audioProvider) {
      const resolved = this.audioProvider();
      if (resolved) {
        this.audioProvider = null;
        this.audioDucking.attachAudio(resolved);
      }
    }

    this.tick++;
    this.bus.setTick(this.tick);

    this.drained = 0;
    this.bus.drain(this.visitor);
    this.flushTickShake();

    this.frozenLastTick = this.hitstop ? this.hitstop.tick() : 0;
    // Poise regenerates on the SAME fixed step as the freeze, and for the same
    // reason: at 144 fps and at 30 fps a mob must recover its posture at the same
    // rate, or poise would be a frame-rate stat and a low-end player's mobs would
    // be unkillable by a weapon they had tuned against 60 Hz.
    this.poise?.tick();

    this.traumaShake.update(fixedDt);
    this.fovImpulse.update(fixedDt);
    this.hitFlash?.update(fixedDt);
  }

  /**
   * Classify an impact. `ImpactKind` is derived rather than passed in by the
   * caller when the caller did not classify, so that a melee hit that only
   * knows its damage still gets a sensible freeze.
   */
  static classify(damage: number, isCrit: boolean, isKill: boolean): number {
    if (isKill) return ImpactKind.Finisher;
    if (isCrit) return ImpactKind.Crit;
    if (damage >= 40) return ImpactKind.Heavy;
    return ImpactKind.Light;
  }

  private handleImpact(impact: ImpactEvent): void {
    this.drained++;

    // Shake is ACCUMULATED here and applied once per tick — see flushTickShake.
    const magnitude = TraumaShake.magnitudeForDamage(impact.damage);
    if (magnitude > this.tickPeakMagnitude) this.tickPeakMagnitude = magnitude;
    this.tickTargets.add(impact.targetId);

    if (this.hitFlash && impact.targetId) {
      const previous = this.tickFlash.get(impact.targetId);
      if (previous === undefined || magnitude > previous) {
        this.tickFlash.set(impact.targetId, magnitude);
      }
    }

    if (this.hitstop && this.resolveDenseIndex) {
      const ticks = ticksForImpactKind(impact.kind);
      if (ticks > 0) {
        const targetIndex = this.resolveDenseIndex(impact.targetId);
        if (targetIndex >= 0) {
          this.hitstop.requestFreeze(targetIndex, ticks);
        } else {
          this.unresolvedFreezes++;
        }

        if (this.freezeAttacker) {
          const attackerIndex = this.resolveDenseIndex(impact.attackerId);
          if (attackerIndex >= 0) {
            this.hitstop.requestFreeze(attackerIndex, ticks);
          } else {
            this.unresolvedFreezes++;
          }
        }
      }
    }

    this.audioDucking.onImpact(impact);

    // Poise: what a hit costs the TARGET's posture budget, and the only thing in
    // this drain that decides whether an animation is allowed to be interrupted.
    //
    // The attacker is deliberately NOT charged. Poise is about how hard it is to
    // move, and the player's own poise would mean their own combo stopped working.
    if (this.poise && this.resolveDenseIndex) {
      const cost = this.poiseCostPerKind[impact.kind] ?? 0;
      if (cost > 0) {
        const targetIndex = this.resolveDenseIndex(impact.targetId);
        if (targetIndex < 0) {
          this.unresolvedPoise += 1;
        } else {
          const outcome = this.poise.applyDamagePoise(targetIndex, cost);
          // `absorbed` is deliberately silent. It is the common case by design —
          // it means the mob shrugged, which is the whole point — and a reaction on
          // every absorbed hit would reintroduce exactly the twitch this replaces.
          // The micro wobble is the renderer's job, driven by
          // `consumeFlinchTier`, not an animation interruption.
          if (outcome === 'absorbed') this.poiseAbsorbed += 1;
          else if (outcome === 'broken') this.poiseBroken += 1;
        }
      }
    }

    if (impact.kind >= ImpactKind.Finisher) {
      this.fovImpulse.trigger(
        {
          playerX: impact.attackerX, playerY: impact.attackerY, playerZ: impact.attackerZ,
          targetX: impact.targetX, targetY: impact.targetY, targetZ: impact.targetZ,
        },
        1,
      );
    }

    // The killing blow. A crit on its own is frequent enough that stalling on it
    // would be a twitch; a crit that ALSO ends the mob is a moment, and this is
    // the one place in the impact stream that knows both.
    //
    // Nothing here is authoritative — `triggerBulletTime` only moves the
    // presentation clock, which no other peer ever sees. What it does need is a
    // local one: `triggerBulletTime` refuses while a ramp is running and for a
    // cooldown after one, so an automatic weapon that crits every shot cannot
    // chain the game into permanent slow motion.
    if (this.bulletTimeEnabled && impact.isCrit && impact.isKill) {
      triggerBulletTime();
    }

    // Blood, at the same two moments and for the same reason: the killing blow
    // leaves a pool, a crit that did not kill leaves a mark.
    //
    // The position handed over is the IMPACT point in mid-air, and that is
    // deliberate. The splat is a world-space sphere, and the composite decides
    // which pixels it covers by reconstructing where those pixels' surfaces
    // actually are — so a point at chest height still paints the ground the mob is
    // standing on, and a point that lands on nothing paints nothing. Which is
    // exactly what a decal projected onto a mesh could not do.
    if (this.bloodSplatsEnabled) {
      if (impact.isKill) {
        spawnKillSplat(impact.targetX, impact.targetY, impact.targetZ);
      } else if (impact.isCrit) {
        spawnHitSplat(impact.targetX, impact.targetY, impact.targetZ);
      }
    }
  }

  destroy(): void {
    // First: stop listening. A coordinator that is still subscribed would
    // push a motion scale into a destroyed camera.
    if (this.unsubscribeAccessibility) {
      this.unsubscribeAccessibility();
      this.unsubscribeAccessibility = null;
    }
    this.bus.drain(() => {});
    this.traumaShake.destroy();
    this.fovImpulse.destroy();
    this.audioDucking.destroy();
    this.hitFlash?.destroy();
    this.hitstop?.clear();
    this.poise?.clear();
    clearBloodSplats();
    this.enabled = false;
  }
}
