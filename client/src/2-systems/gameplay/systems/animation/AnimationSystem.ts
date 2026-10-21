/**
 * THE ANIMATION SYSTEM: one mixer per entity, a clip per state, and a footstep
 * sound on the frame the foot lands.
 *
 * ── WHAT IT DOES, IN ONE PARAGRAPH ───────────────────────────────────────────
 *
 * Every frame, for every entity that carries an `animation` component, the
 * system resolves the entity's authored clips, picks the clip the entity's
 * state calls for, cross-fades to it when it changes, advances the entity's
 * mixer by the SIMULATION delta, and fires a footstep at every footstep
 * marker the clip crosses.
 *
 * ── THE CLIP TIME COMES FROM THE SIMULATION CLOCK ────────────────────────────
 *
 * Not from `performance.now()`, and not from `Engine.time.now()`. The mixer is
 * advanced by the difference between two readings of the injected
 * `SimulationClock`, which is the simulation clock
 * (`TickManager.getSimulationTime()`). A clip driven by a wall clock shows a
 * different frame on two clients that are on the same simulation tick, and
 * keeps playing while the simulation is paused. A clip driven by the simulation
 * clock does neither.
 *
 * The `dt` argument of `update()` is NOT the clip time. It is accepted because
 * the controller's contract is `update(dt)`, and it is ignored on purpose:
 * using it would put the clip back on the wall clock, which is the exact
 * failure this system exists to avoid.
 *
 * ── THE PROCEDURAL PATH IS THE DEFAULT ──────────────────────────────────────
 *
 * Every model in this repository is a procedurally built `THREE.Group`; there
 * are no model files. An entity whose model carries no authored clip is left
 * ALONE: no mixer is created, no action is played, and nothing is written to
 * its transform. That is not a fallback path that runs after a failure — it
 * is the path almost every entity takes today, and it has to keep working
 * exactly as it does.
 *
 * A character that LOSES its animation (its clips go away, its mesh is
 * replaced, the feature flag is turned off mid-session) keeps its mesh: the
 * system never hides an object, never removes it from the scene, and never
 * writes a transform it cannot account for.
 */

import * as THREE from 'three';
import { ANIMATION_COMPONENT_NAME, type AnimationComponentData } from './AnimationComponent';
import { collectCrossedMarkers, prepareClip } from './AnimationClipEvents';
import type { SimulationClock } from './AnimationClock';
import { AnimationStateMachine, type AnimationStateTable } from './AnimationStateMachine';
import { isAnimationEnabled } from './AnimationFeatureFlag';

/**
 * The entity surface the system needs.
 *
 * Structural, so the system does not depend on the ECS: the real `Entity`
 * satisfies it, and so does a three-line stub in a test.
 */
export interface AnimationEntity {
  readonly id: string;
  getComponent(name: string): { name: string; data: Record<string, unknown> } | undefined;
  getPosition(): { x: number; y: number; z: number };
}

/** Where the entities come from. */
export interface AnimationEntitySource {
  entitiesWithComponent(componentName: string): AnimationEntity[];
}

/** Where an entity's rendered object comes from. */
export interface AnimationObjectSource {
  objectFor(entityId: string): THREE.Object3D | undefined;
}

/**
 * Where the authored clips come from.
 *
 * The OBJECT is the subject, not a key: a key can have an authored `.glb` on
 * disk while the entity in front of the player is still the procedural
 * instance that was created before the file arrived. Asking by key would
 * answer with clips that belong to a different mesh, and the mixer would bind
 * them to a hierarchy that has no bones — a character with no animation, and
 * a pile of three.js binding warnings.
 */
export interface AnimationClipSource {
  /** The authored clips that belong to this object. Empty for a procedural model. */
  clipsForObject(object: THREE.Object3D): readonly THREE.AnimationClip[];
}

/** Where a footstep sound goes. */
export type FootstepSink = (entityId: string, position: { x: number; y: number; z: number }) => void;

export interface AnimationSystemOptions {
  entities: AnimationEntitySource;
  objects: AnimationObjectSource;
  clock: SimulationClock;
  clips: AnimationClipSource;
  /** Optional. Without it, clip events are counted but not played. */
  footstepSink?: FootstepSink | null;
  /** Optional. Without it, the component's own `clip` is the only instruction. */
  states?: AnimationStateTable;
  /** Optional override of the feature flag. Injected so a test can drive it. */
  isEnabled?: () => boolean;
}

/** The per-entity animation state. */
interface EntityAnimation {
  mixer: THREE.AnimationMixer;
  object: THREE.Object3D;
  action: THREE.AnimationAction | null;
  clipName: string;
  /** The clock reading at the last advance, so the delta is the SIMULATION delta. */
  lastClockTime: number;
  /**
   * Whether the clip has been advanced at least once.
   *
   * The FIRST advance is the one that places the clip at its phase, and a
   * phase is not a crossing: an entity that appears mid-stride has not just
   * taken a step, so the markers in the interval it skipped are not footsteps
   * and must not be played.
   */
  started: boolean;
  /** The action's clip-local time at the last advance, for marker crossings. */
  lastActionTime: number;
  /** The footstep markers of the clip that is playing. */
  markers: readonly number[];
  /**
   * Every action this entity's mixer has played.
   *
   * Kept because a cross-fade leaves the OLD action running (fading out) and
   * `AnimationMixer` does not expose its action list: the fading-out clip is
   * still writing to the same bones, and a caller that wants to see the blend
   * needs both ends of it.
   */
  actions: THREE.AnimationAction[];
  /** The per-entity state machine. */
  machine: AnimationStateMachine | null;
}

export interface AnimationSystemStats {
  /** Entities the system is animating. */
  animatedEntities: number;
  /** Entities left on the procedural path (no authored clip). */
  proceduralEntities: number;
  /** Entities whose component says they are paused. */
  pausedEntities: number;
  /** Entities with no rendered object yet. */
  missingObjects: number;
  /** Frames the feature flag kept the system from doing anything. */
  gatedFrames: number;
  /** State changes the transition table refused. */
  refusedTransitions: number;
  /** States that are not in the table. */
  unknownStates: number;
  /** Footstep markers crossed since the system was created. */
  footsteps: number;
}

const NO_CLIPS: readonly THREE.AnimationClip[] = [];

export class AnimationSystem {
  private readonly options: AnimationSystemOptions;
  private readonly animations = new Map<string, EntityAnimation>();
  private readonly stats: AnimationSystemStats = {
    animatedEntities: 0,
    proceduralEntities: 0,
    pausedEntities: 0,
    missingObjects: 0,
    gatedFrames: 0,
    refusedTransitions: 0,
    unknownStates: 0,
    footsteps: 0,
  };
  private destroyed = false;

  constructor(options: AnimationSystemOptions) {
    this.options = options;
  }

  /**
   * The frame tick.
   *
   * `dt` is deliberately unused: the clip time comes from the simulation
   * clock, and a frame delta is a wall-clock quantity.
   */
  update(_dt: number): void {
    if (this.destroyed) return;

    if (!this.isEnabled()) {
      // The flag gates EVERYTHING, including the bookkeeping. With the flag
      // off the system touches no transform, creates no mixer and plays no
      // sound — it is off, not "on but quiet".
      this.stats.gatedFrames += 1;
      return;
    }

    const now = this.options.clock.now();

    for (const entity of this.options.entities.entitiesWithComponent(ANIMATION_COMPONENT_NAME)) {
      const component = entity.getComponent(ANIMATION_COMPONENT_NAME);
      if (!component) continue;

      const data = component.data as unknown as AnimationComponentData;

      if (data.paused) {
        this.stats.pausedEntities += 1;
        this.releaseIfUnplayable(entity.id, null);
        continue;
      }

      const object = this.options.objects.objectFor(entity.id);
      if (!object) {
        this.stats.missingObjects += 1;
        continue;
      }

      const clips = this.options.clips.clipsForObject(object);
      if (clips.length === 0) {
        // THE PROCEDURAL DEFAULT: no authored clip, so the entity keeps the
        // rendering it already has.
        this.stats.proceduralEntities += 1;
        this.releaseIfUnplayable(entity.id, object);
        continue;
      }

      this.animate(entity, object, clips, data, now);
    }

    this.stats.animatedEntities = this.animations.size;
  }

  /**
   * Releases every mixer this system owns.
   *
   * The mixers are stopped and their roots uncached, so the bones keep the
   * pose they had (a valid pose) instead of snapping back to the bind pose of
   * a mixer that is still writing.
   */
  destroy(): void {
    for (const animation of this.animations.values()) {
      this.releaseAnimation(animation);
    }
    this.animations.clear();
    this.stats.animatedEntities = 0;
    this.destroyed = true;
  }

  /** The numbers. The leak and the silent skips, made observable. */
  getStats(): AnimationSystemStats {
    return { ...this.stats };
  }

  /** True when the system is currently animating this entity. */
  isAnimating(entityId: string): boolean {
    return this.animations.has(entityId);
  }

  /** The clip an entity is playing, or null. */
  getPlayingClip(entityId: string): string | null {
    return this.animations.get(entityId)?.clipName ?? null;
  }

  /** The action an entity is playing right now, or null. */
  getAction(entityId: string): THREE.AnimationAction | null {
    return this.animations.get(entityId)?.action ?? null;
  }

  /**
   * Every action an entity's mixer holds — the one playing and any that is
   * still fading out.
   */
  getActions(entityId: string): THREE.AnimationAction[] {
    const animation = this.animations.get(entityId);
    return animation ? [...animation.actions] : [];
  }

  private isEnabled(): boolean {
    return this.options.isEnabled ? this.options.isEnabled() : isAnimationEnabled();
  }

  private animate(
    entity: AnimationEntity,
    object: THREE.Object3D,
    clips: readonly THREE.AnimationClip[],
    data: AnimationComponentData,
    now: number,
  ): void {
    let animation = this.animations.get(entity.id);

    // A replaced mesh is a different hierarchy: the old mixer is bound to the
    // old root, and its actions would write to nodes that are no longer drawn.
    if (animation && animation.object !== object) {
      this.releaseAnimation(animation);
      this.animations.delete(entity.id);
      animation = undefined;
    }

    if (!animation) {
      animation = {
        mixer: new THREE.AnimationMixer(object),
        object,
        action: null,
        clipName: '',
        // The clip's PHASE is a function of the simulation clock, measured
        // from the clock's origin — so the first advance covers the whole
        // elapsed simulation time and the clip lands on `now mod duration`.
        //
        // That is what makes two clients on the same simulation tick show the
        // same frame: a phase relative to "when this client started
        // animating the entity" would differ between them by however long
        // each took to notice the entity, which is a frame or two on a good
        // day and a respawn's worth on a bad one.
        lastClockTime: 0,
        started: false,
        lastActionTime: 0,
        markers: [],
        actions: [],
        machine: this.createMachine(entity, data),
      };
      this.animations.set(entity.id, animation);
    }

    const target = this.resolveTarget(animation, data, clips);
    if (!target) {
      // No clip to play: the entity keeps whatever it was doing.
      return;
    }

    const prepared = prepareClip(target.clip);
    const action = animation.mixer.clipAction(prepared.clip);
    action.enabled = true;
    action.paused = false;
    action.setLoop(target.loop ? THREE.LoopRepeat : THREE.LoopOnce, target.loop ? Infinity : 1);
    // A non-looping clip must HOLD its last pose. Without this, three.js
    // disables the action when it reaches the end, the action's weight drops
    // to zero, and the character snaps back to its bind pose — the animation
    // "finishing" is what breaks the model.
    action.clampWhenFinished = !target.loop;
    action.timeScale = target.speed;

    if (animation.action !== action) {
      const previous = animation.action;

      // THE ORDER OF THESE FOUR CALLS IS LOAD-BEARING, and three.js's API
      // punishes the other order:
      //
      //   - `reset()` calls `stopFading()`. Calling it AFTER the cross-fade
      //     would delete the fade that was just scheduled, and the new clip
      //     would pop in at full weight instead of fading.
      //   - `setEffectiveWeight(1)` also calls `stopFading()`, so it has to
      //     come before the cross-fade too. It is what gives the fading-in
      //     action the base weight the fade ramp multiplies: without it the
      //     new action fades in from a base of 0 and never appears.
      //   - `enabled` has to be true before `setEffectiveWeight`, because
      //     `setEffectiveWeight` zeroes the weight of a disabled action.
      //
      // This is the order three.js's own cross-fade example uses.
      action.enabled = true;
      action.paused = false;
      action.reset();
      action.setEffectiveWeight(1);
      action.play();

      if (previous && previous !== action) {
        // The cross-fade: `crossFadeTo` fades the CURRENT action out and the
        // given one in, over `blendTime` seconds.
        previous.crossFadeTo(action, target.blendTime, false);
      }

      animation.action = action;
      animation.actions.push(action);
      animation.clipName = target.clip.name;
      animation.markers = prepared.footstepTimes;
      animation.lastActionTime = action.time;
    }

    const delta = now - animation.lastClockTime;
    animation.lastClockTime = now;

    if (delta < 0) {
      // The simulation clock went BACKWARDS, which happens when it is reset
      // (a new match starts at simulation time zero). The clip's phase is a
      // function of the clock, so the old mixer — whose time is measured from
      // the OLD clock — is discarded and the next update starts a fresh one
      // at the new clock's phase. Unwinding the mixer instead would run the
      // clip backwards, which is not a thing a clip can do.
      this.releaseAnimation(animation);
      this.animations.delete(entity.id);
      return;
    }

    animation.mixer.update(delta);

    if (!animation.started) {
      // The first advance PLACES the clip. The markers it skipped are not
      // footsteps: the entity appeared mid-stride, it did not take a step.
      animation.started = true;
      animation.lastActionTime = animation.action?.time ?? 0;
      return;
    }

    this.fireFootsteps(entity, animation);
  }

  /**
   * The clip an entity should be playing, and how it gets there.
   *
   * The state machine is consulted FIRST when the component names a state: it
   * is the owner of the state → clip mapping, and it decides whether the
   * change is allowed. A refused transition keeps the current clip.
   */
  private resolveTarget(
    animation: EntityAnimation,
    data: AnimationComponentData,
    clips: readonly THREE.AnimationClip[],
  ): { clip: THREE.AnimationClip; loop: boolean; speed: number; blendTime: number } | null {
    const machine = animation.machine;

    if (machine && data.state) {
      let blendTime = data.blendTime;

      if (machine.state !== data.state) {
        if (machine.canTransitionTo(data.state)) {
          // The blend time of the transition being made, read BEFORE the
          // transition: afterwards the machine's current state IS the target,
          // and the transition it just made is the one it would look up.
          blendTime = machine.blendTimeFor(data.state, data.blendTime) ?? data.blendTime;
          machine.transitionTo(data.state);
        } else if (machine.resolve(data.state) === null) {
          // The state is not in the table at all. That is an unknown input, not
          // a refusal, and it is counted rather than reinterpreted.
          this.stats.unknownStates += 1;
        } else {
          // The state IS in the table but the transition table does not allow
          // it. The current state — and therefore the current clip — stands.
          this.stats.refusedTransitions += 1;
        }
      }

      const clipName = machine.clipFor(machine.state);
      if (clipName) {
        const clip = findClip(clips, clipName);
        if (clip) {
          const definition = machine.resolve(machine.state);
          return {
            clip,
            loop: definition?.loop ?? data.loop,
            speed: definition?.speed ?? data.speed,
            blendTime,
          };
        }
      }
    }

    if (!data.clip) return null;
    const clip = findClip(clips, data.clip);
    if (!clip) return null;
    return { clip, loop: data.loop, speed: data.speed, blendTime: data.blendTime };
  }

  /**
   * The per-entity state machine.
   *
   * One per entity, because the current state is per entity: the machine
   * holds mutable state, and a shared one would let one mob's transition
   * change another mob's clip.
   */
  private createMachine(entity: AnimationEntity, data: AnimationComponentData): AnimationStateMachine | null {
    const table = this.options.states;
    if (!table || Object.keys(table).length === 0) return null;
    return new AnimationStateMachine(table, data.state);
  }

  /**
   * Fires the footstep markers the clip crossed.
   *
   * The interval is half-open on the left, so a marker is never fired twice
   * for the same crossing, and the crossing of a looping clip is split at the
   * wrap.
   */
  private fireFootsteps(entity: AnimationEntity, animation: EntityAnimation): void {
    const action = animation.action;
    if (!action || animation.markers.length === 0) return;

    const previous = animation.lastActionTime;
    const current = action.time;
    animation.lastActionTime = current;

    if (current === previous) return;

    const crossed = collectCrossedMarkers(previous, current, animation.markers, action.getClip().duration);
    if (crossed.length === 0) return;

    this.stats.footsteps += crossed.length;
    const sink = this.options.footstepSink;
    if (!sink) return;

    const position = entity.getPosition();
    for (let i = 0; i < crossed.length; i += 1) {
      sink(entity.id, { x: position.x, y: position.y, z: position.z });
    }
  }

  /**
   * Releases an entity's animation when it has nothing to play any more.
   *
   * Called when the entity is paused or has fallen back to the procedural
   * path. The mixer is stopped and the root uncached; the object itself is
   * left exactly as it is — visible, in the scene, with the pose it had.
   */
  private releaseIfUnplayable(entityId: string, object: THREE.Object3D | null): void {
    const animation = this.animations.get(entityId);
    if (!animation) return;
    if (object && animation.object !== object) return;
    this.releaseAnimation(animation);
    this.animations.delete(entityId);
  }

  private releaseAnimation(animation: EntityAnimation): void {
    animation.mixer.stopAllAction();
    animation.mixer.uncacheRoot(animation.object);
  }
}

/**
 * Finds a clip by name.
 *
 * The name is matched EXACTLY first and case-insensitively second, because a
 * rig's clip names are authored by hand and `Walk` / `walk` is a difference
 * that must not read as "no such clip".
 */
export function findClip(
  clips: readonly THREE.AnimationClip[],
  name: string,
): THREE.AnimationClip | null {
  if (!name) return null;
  for (const clip of clips) {
    if (clip.name === name) return clip;
  }
  const lowered = name.toLowerCase();
  for (const clip of clips) {
    if (clip.name.toLowerCase() === lowered) return clip;
  }
  return null;
}
