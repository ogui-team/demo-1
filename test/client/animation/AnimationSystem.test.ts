/**
 * THE ANIMATION SYSTEM — what it does, and what it must NOT do.
 *
 * The four things this suite pins:
 *
 *   1. The clip time comes from the SIMULATION clock. Not from wall clock,
 *      not from the frame delta, not from `Engine.time`. A clip on a wall
 *      clock shows a different frame on two clients that are on the same
 *      simulation tick, and a clip on the frame delta is frame-rate
 *      dependent — which is the same defect with a different name.
 *
 *   2. The feature flag gates EVERYTHING. With the flag off the system
 *      creates no mixer, plays no clip and fires no footstep. "Constructed but
 *      never called" is the shape this repository keeps hitting, so the flag
 *      has to be proven to gate the behaviour rather than merely to exist.
 *
 *   3. The procedural path is the DEFAULT. Every model in this repository is
 *      procedurally built and has no clips. An entity without a clip keeps the
 *      rendering it has, and a character that loses its animation keeps its
 *      mesh.
 *
 *   4. The cross-fade actually fades. three.js's `reset()` cancels a fade
 *      that has been scheduled, so the order of the calls matters and the
 *      order is pinned here.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  AnimationSystem,
  type AnimationEntity,
  type AnimationEntitySource,
  type AnimationObjectSource,
  type AnimationClipSource,
} from '../../../client/src/2-systems/gameplay/systems/animation/AnimationSystem';
import {
  createManualSimulationClock,
  type ManualSimulationClock,
} from '../../../client/src/2-systems/gameplay/systems/animation/AnimationClock';
import {
  isAnimationEnabled,
  resetAnimationFeatureFlag,
  setAnimationEnabled,
} from '../../../client/src/2-systems/gameplay/systems/animation/AnimationFeatureFlag';
import { createAnimationComponent } from '../../../client/src/2-systems/gameplay/systems/animation/AnimationComponent';

/** A rig with one bone a clip can move. */
function makeRig(): { root: THREE.Group; bone: THREE.Object3D } {
  const root = new THREE.Group();
  root.name = 'Rig';
  const bone = new THREE.Object3D();
  bone.name = 'Bone';
  root.add(bone);
  return { root, bone };
}

/** A clip that slides the bone along X from 0 to `distance` over `duration`. */
function makeSlideClip(name: string, duration: number, distance = 1): THREE.AnimationClip {
  const track = new THREE.VectorKeyframeTrack(
    'Bone.position',
    new Float32Array([0, duration]),
    new Float32Array([0, 0, 0, distance, 0, 0]),
  );
  return new THREE.AnimationClip(name, duration, [track]);
}

/**
 * A clip with a footstep marker.
 *
 * The marker is a track on a node whose name is the RESERVED marker name, and
 * the marker is the RISING EDGE of that node's value: the value steps to 1 at
 * the contact and back to 0 after it, so there is one marker and not two.
 */
function makeClipWithFootstep(name: string, duration: number, markerAt: number): THREE.AnimationClip {
  const slide = new THREE.VectorKeyframeTrack(
    'Bone.position',
    new Float32Array([0, duration]),
    new Float32Array([0, 0, 0, 1, 0, 0]),
  );
  const marker = new THREE.NumberKeyframeTrack(
    'footstep_marker.position',
    new Float32Array([0, markerAt, Math.min(markerAt + 0.05, duration)]),
    new Float32Array([0, 1, 0]),
  );
  return new THREE.AnimationClip(name, duration, [slide, marker]);
}

/** The entity stub the system talks to. */
function makeEntity(id: string, data: Record<string, unknown>): AnimationEntity & {
  component: { name: string; data: Record<string, unknown> };
} {
  const component = { name: 'animation', data };
  return {
    id,
    component,
    getComponent: (name: string) => (name === 'animation' ? component : undefined),
    getPosition: () => ({ x: 1, y: 2, z: 3 }),
  };
}

interface Rig {
  system: AnimationSystem;
  clock: ManualSimulationClock;
  entity: AnimationEntity & { component: { name: string; data: Record<string, unknown> } };
  root: THREE.Group;
  bone: THREE.Object3D;
  objects: Record<string, THREE.Object3D>;
  clips: Record<string, THREE.AnimationClip[]>;
  footsteps: Array<{ entityId: string; position: { x: number; y: number; z: number } }>;
}

function makeSystem(
  options: {
    clips?: Record<string, THREE.AnimationClip[]>;
    component?: Record<string, unknown>;
    states?: Record<string, { clip: string; transitions?: Record<string, unknown> }>;
  } = {},
): Rig {
  const clock = createManualSimulationClock();
  const { root, bone } = makeRig();
  const entity = makeEntity('mob-1', { ...createAnimationComponent({ clip: 'Walk' }).data, ...(options.component ?? {}) });

  const objects: Record<string, THREE.Object3D> = { 'mob-1': root };
  const clips: Record<string, THREE.AnimationClip[]> = options.clips ?? { 'mob-1': [makeSlideClip('Walk', 2)] };
  const footsteps: Array<{ entityId: string; position: { x: number; y: number; z: number } }> = [];

  const entities: AnimationEntitySource = {
    entitiesWithComponent: (name: string) => (name === 'animation' ? [entity] : []),
  };
  const objectSource: AnimationObjectSource = {
    objectFor: (entityId: string) => objects[entityId],
  };
  const clipSource: AnimationClipSource = {
    clipsForObject: (object: THREE.Object3D) => {
      for (const [entityId, list] of Object.entries(clips)) {
        if (objects[entityId] === object) return list;
      }
      return [];
    },
  };

  const system = new AnimationSystem({
    entities,
    objects: objectSource,
    clock,
    clips: clipSource,
    footstepSink: (entityId, position) => {
      footsteps.push({ entityId, position });
    },
    states: options.states as never,
  });

  return { system, clock, entity, root, bone, objects, clips, footsteps };
}

describe('AnimationSystem — the clip time is the SIMULATION clock', () => {
  beforeEach(() => {
    resetAnimationFeatureFlag();
    setAnimationEnabled(true);
  });

  afterEach(() => {
    resetAnimationFeatureFlag();
    vi.restoreAllMocks();
  });

  it('advances the clip by the simulation clock, not by the frame delta', () => {
    const rig = makeSystem();

    // The frame delta is deliberately absurd: if the clip were driven by it,
    // the bone would be far off the end of the clip.
    rig.clock.advance(0.5);
    rig.system.update(999);

    // Half a second into a two-second clip that slides 0 → 1.
    expect(rig.bone.position.x).toBeCloseTo(0.25, 5);
  });

  it('reaches the same pose from many small steps as from one big one', () => {
    const many = makeSystem();
    for (let i = 0; i < 60; i += 1) {
      many.clock.advance(1 / 60);
      many.system.update(1 / 60);
    }

    const one = makeSystem();
    one.clock.advance(1);
    one.system.update(1);

    expect(many.bone.position.x).toBeCloseTo(one.bone.position.x, 6);
    expect(one.bone.position.x).toBeCloseTo(0.5, 5);
  });

  it('does not read the wall clock', () => {
    const rig = makeSystem();
    const now = vi.spyOn(globalThis.performance, 'now');
    now.mockReturnValue(1_000_000);

    rig.clock.advance(0.5);
    rig.system.update(0.016);

    // A wall clock of a million seconds would have blown the clip to its end
    // and kept it there. The pose is the simulation's.
    expect(rig.bone.position.x).toBeCloseTo(0.25, 5);
  });

  it('freezes when the simulation clock stops', () => {
    const rig = makeSystem();
    rig.clock.advance(0.5);
    rig.system.update(0.016);
    const posed = rig.bone.position.x;

    // No clock advance: the simulation is paused, and a paused simulation does
    // not animate.
    rig.system.update(0.016);
    rig.system.update(0.016);
    expect(rig.bone.position.x).toBeCloseTo(posed, 6);
  });

  it('re-bases the clip when the simulation clock restarts', () => {
    const rig = makeSystem();
    rig.clock.advance(0.5);
    rig.system.update(0.016);
    expect(rig.bone.position.x).toBeCloseTo(0.25, 5);

    // A new match starts the simulation clock at zero.
    rig.clock.advance(-0.5);
    rig.system.update(0.016);

    // The clip's phase is a function of the clock, so the restarted clock
    // puts the clip back at the phase zero. What it must NOT do is UNWIND:
    // running the mixer backwards would carry the clip to the END of the
    // cycle, and the pose would jump to the far side of the clip.
    expect(rig.bone.position.x).toBeCloseTo(0, 5);
    expect(rig.bone.position.x).toBeGreaterThanOrEqual(0);
  });
});

describe('AnimationSystem — the feature flag gates the behaviour', () => {
  beforeEach(() => {
    resetAnimationFeatureFlag();
  });

  afterEach(() => {
    resetAnimationFeatureFlag();
    vi.restoreAllMocks();
  });

  it('defaults to OFF', () => {
    expect(isAnimationEnabled()).toBe(false);
  });

  it('does nothing at all with the flag off', () => {
    setAnimationEnabled(false);
    const rig = makeSystem();

    rig.clock.advance(0.5);
    rig.system.update(0.016);

    // No mixer, no clip, no sound, and — the part that matters — the mesh has
    // not been touched.
    expect(rig.system.isAnimating('mob-1')).toBe(false);
    expect(rig.bone.position.x).toBe(0);
    expect(rig.footsteps.length).toBe(0);
    expect(rig.system.getStats().gatedFrames).toBe(1);
  });

  it('animates with the flag on', () => {
    setAnimationEnabled(true);
    const rig = makeSystem();

    rig.clock.advance(0.5);
    rig.system.update(0.016);

    expect(rig.system.isAnimating('mob-1')).toBe(true);
    expect(rig.bone.position.x).toBeCloseTo(0.25, 5);
  });
});

describe('AnimationSystem — the procedural path is the default', () => {
  beforeEach(() => {
    resetAnimationFeatureFlag();
    setAnimationEnabled(true);
  });

  afterEach(() => {
    resetAnimationFeatureFlag();
  });

  it('leaves a model with no authored clip completely alone', () => {
    const rig = makeSystem({ clips: { 'mob-1': [] } });

    rig.clock.advance(0.5);
    rig.system.update(0.016);

    expect(rig.system.isAnimating('mob-1')).toBe(false);
    expect(rig.bone.position.x).toBe(0);
    expect(rig.system.getStats().proceduralEntities).toBe(1);
    // The mesh is still there and still visible. A character that has no
    // animation is a character, not a hole in the world.
    expect(rig.root.visible).toBe(true);
    expect(rig.bone.parent).toBe(rig.root);
  });

  it('releases the mixer and keeps the mesh when the clips go away', () => {
    const rig = makeSystem();
    rig.clock.advance(0.5);
    rig.system.update(0.016);
    expect(rig.system.isAnimating('mob-1')).toBe(true);

    // The authored model is replaced by a procedural one.
    rig.clips['mob-1'] = [];
    rig.clock.advance(0.5);
    rig.system.update(0.016);

    expect(rig.system.isAnimating('mob-1')).toBe(false);
    expect(rig.root.visible).toBe(true);
    expect(rig.system.getStats().proceduralEntities).toBe(1);
  });

  it('does not animate a paused entity', () => {
    const rig = makeSystem({ component: { paused: true } });
    rig.clock.advance(0.5);
    rig.system.update(0.016);

    expect(rig.system.isAnimating('mob-1')).toBe(false);
    expect(rig.bone.position.x).toBe(0);
    expect(rig.system.getStats().pausedEntities).toBe(1);
  });
});

describe('AnimationSystem — the state machine drives the clip', () => {
  const STATES = {
    idle: { clip: 'Idle', loop: true, transitions: { walk: {} } },
    walk: { clip: 'Walk', loop: true, transitions: { idle: {} } },
    // 'run' is a state the table knows, but nothing transitions INTO it from
    // 'idle' — so asking for it from 'idle' is a REFUSED transition, which is
    // a different thing from a state that does not exist at all.
    run: { clip: 'Run', loop: true, transitions: { idle: {} } },
  };

  beforeEach(() => {
    resetAnimationFeatureFlag();
    setAnimationEnabled(true);
  });

  afterEach(() => {
    resetAnimationFeatureFlag();
  });

  it('plays the clip the state names', () => {
    const rig = makeSystem({
      clips: { 'mob-1': [makeSlideClip('Idle', 2), makeSlideClip('Walk', 2)] },
      component: { state: 'walk', clip: '' },
      states: STATES,
    });

    rig.clock.advance(0.1);
    rig.system.update(0.016);

    expect(rig.system.getPlayingClip('mob-1')).toBe('Walk');
  });

  it('keeps the current clip when the transition table refuses the change', () => {
    const rig = makeSystem({
      clips: { 'mob-1': [makeSlideClip('Idle', 2), makeSlideClip('Walk', 2)] },
      component: { state: 'idle', clip: '' },
      states: STATES,
    });

    rig.clock.advance(0.1);
    rig.system.update(0.016);
    expect(rig.system.getPlayingClip('mob-1')).toBe('Idle');

    // The AI asks for a state the transition table does not allow from
    // 'idle'. The refusal is visible and the clip does not change.
    rig.entity.component.data.state = 'run';
    rig.clock.advance(0.1);
    rig.system.update(0.016);

    expect(rig.system.getPlayingClip('mob-1')).toBe('Idle');
    expect(rig.system.getStats().refusedTransitions).toBe(1);
  });

  it('counts an unknown state instead of reinterpreting it', () => {
    const rig = makeSystem({
      clips: { 'mob-1': [makeSlideClip('Idle', 2), makeSlideClip('Walk', 2)] },
      component: { state: 'sprint', clip: 'Walk' },
      states: STATES,
    });

    rig.clock.advance(0.1);
    rig.system.update(0.016);

    // The state is not in the table, so it is counted…
    expect(rig.system.getStats().unknownStates).toBe(1);
    // …and the component's own clip is still honoured, because that is an
    // explicit instruction rather than a state the table does not know.
    expect(rig.system.getPlayingClip('mob-1')).toBe('Walk');
  });
});

describe('AnimationSystem — the cross-fade fades', () => {
  beforeEach(() => {
    resetAnimationFeatureFlag();
    setAnimationEnabled(true);
  });

  afterEach(() => {
    resetAnimationFeatureFlag();
  });

  it('fades the old clip out and the new one in over the blend time', () => {
    const rig = makeSystem({
      clips: { 'mob-1': [makeSlideClip('Walk', 2), makeSlideClip('Run', 2)] },
      component: { clip: 'Walk', blendTime: 0.5 },
    });

    rig.clock.advance(0.2);
    rig.system.update(0.016);
    expect(rig.system.getPlayingClip('mob-1')).toBe('Walk');

    // The state changes.
    rig.entity.component.data.clip = 'Run';
    rig.clock.advance(0.016);
    rig.system.update(0.016);

    const walk = rig.system.getAction('mob-1');
    expect(walk).not.toBeNull();

    const actions = rig.system.getActions('mob-1');
    const walkAction = actions.find((action) => action.getClip().name === 'Walk');
    const runAction = actions.find((action) => action.getClip().name === 'Run');
    expect(walkAction).toBeDefined();
    expect(runAction).toBeDefined();

    // Right after the switch the new clip is NOT at full weight: the fade is
    // running. A `reset()` after the cross-fade would cancel the fade and
    // pop the new clip in at full weight — which is the defect this pins.
    expect(runAction!.getEffectiveWeight()).toBeLessThan(1);
    expect(runAction!.getEffectiveWeight()).toBeGreaterThan(0);
    expect(walkAction!.getEffectiveWeight()).toBeLessThan(1);
  });

  it('reaches full weight after the blend time', () => {
    const rig = makeSystem({
      clips: { 'mob-1': [makeSlideClip('Walk', 2), makeSlideClip('Run', 2)] },
      component: { clip: 'Walk', blendTime: 0.5 },
    });

    rig.clock.advance(0.2);
    rig.system.update(0.016);
    rig.entity.component.data.clip = 'Run';
    rig.clock.advance(0.016);
    rig.system.update(0.016);

    rig.clock.advance(0.6);
    rig.system.update(0.6);

    const runAction = rig.system.getActions('mob-1').find((a) => a.getClip().name === 'Run');
    expect(runAction!.getEffectiveWeight()).toBeCloseTo(1, 3);
  });
});

describe('AnimationSystem — the footstep marker drives the footstep sound', () => {
  beforeEach(() => {
    resetAnimationFeatureFlag();
    setAnimationEnabled(true);
  });

  afterEach(() => {
    resetAnimationFeatureFlag();
  });

  it('fires the footstep when the clip crosses the marker, and not before', () => {
    const rig = makeSystem({ clips: { 'mob-1': [makeClipWithFootstep('Walk', 2, 0.5)] } });

    rig.clock.advance(0.4);
    rig.system.update(0.016);
    expect(rig.footsteps.length).toBe(0);

    rig.clock.advance(0.2);
    rig.system.update(0.016);
    expect(rig.footsteps.length).toBe(1);
    expect(rig.footsteps[0].entityId).toBe('mob-1');
    expect(rig.footsteps[0].position).toEqual({ x: 1, y: 2, z: 3 });
  });

  it('does not fire the same marker twice', () => {
    const rig = makeSystem({ clips: { 'mob-1': [makeClipWithFootstep('Walk', 2, 0.5)] } });

    rig.clock.advance(0.4);
    rig.system.update(0.016);
    rig.clock.advance(0.2);
    rig.system.update(0.016);
    rig.clock.advance(0.016);
    rig.system.update(0.016);

    expect(rig.footsteps.length).toBe(1);
  });

  it('fires again on the next loop of the clip', () => {
    const rig = makeSystem({ clips: { 'mob-1': [makeClipWithFootstep('Walk', 1, 0.5)] } });

    // The entity appears before the marker: the first advance PLACES the
    // clip, and the markers it skipped are not footsteps.
    rig.clock.advance(0.1);
    rig.system.update(0.016);
    expect(rig.footsteps.length).toBe(0);

    rig.clock.advance(0.5);
    rig.system.update(0.016);
    expect(rig.footsteps.length).toBe(1);

    // Past the end of the one-second clip: the loop wrapped, and the marker
    // at 0.5 is crossed again on the next cycle.
    rig.clock.advance(0.9);
    rig.system.update(0.016);
    expect(rig.footsteps.length).toBe(2);
  });
});
