/**
 * The `animation` component: what an entity's animation is doing.
 *
 * ── THE COMPONENT NAME IS ALREADY TAKEN, AND TWO SYSTEMS ALREADY WRITE IT ────
 *
 * This is not a new component. `SimulationActivationSystem.ts:186` reads
 * `entity.getComponent('animation')` and writes `data.paused`, and the AI
 * behaviour layer reads the same component and writes `data.state`.
 * (Historically `AIBehaviorSystem.ts:519` — deleted 2026-12-14 because it was
 * never constructed; the `state` field contract below remains for its revival.)
 * Both were written before anything played a clip, so the shape they assume is
 * the shape this component has to have:
 *
 *   - `paused` — set to true when the entity goes to sleep. A sleeping entity
 *     must not animate, and the system that decides that is not this one.
 *   - `state` — the state-machine state, set to the AI's behaviour state
 *     (`idle`, `chase`, …) or to `'idle'` when the entity stops moving.
 *
 * A component that declared only `{clip, speed, loop, blendTime}` would have
 * had those two writes land on a shape that does not declare them: TypeScript
 * would not have complained, because the component is stored as
 * `data: Record<string, any>` and nothing validates the string. The fields are
 * declared here so the two existing writers have a contract to keep.
 */

/** The ECS component name. Owned by this module. */
export const ANIMATION_COMPONENT_NAME = 'animation';

export interface AnimationComponentData {
  /**
   * The clip to play — the NAME of an authored clip, matched against the
   * clips the entity's model carries.
   *
   * An empty string means "no clip", which is the DEFAULT for every entity in
   * this repository: every model here is procedurally built and has no clips
   * at all. An entity with no clip keeps its existing static/procedural
   * rendering, untouched.
   */
  clip: string;

  /** Playback rate. 1 is the authored speed. */
  speed: number;

  /** Whether the clip repeats. */
  loop: boolean;

  /**
   * How long the cross-fade to a new clip takes, in seconds.
   *
   * 0 is a hard cut, which is correct for a state change that must be seen
   * (a hit reaction) and wrong for locomotion (a hard cut between a walk and a
   * run pops).
   */
  blendTime: number;

  /**
   * The state-machine state. WRITTEN by the AI behaviour layer (historically
   * `AIBehaviorSystem`, deleted 2026-12-14 as never-constructed); read here to
   * pick the clip when a state table is configured.
   */
  state?: string;

  /**
   * Paused. WRITTEN by `SimulationActivationSystem`; read here to stop
   * animating an entity that has gone to sleep.
   */
  paused?: boolean;
}

export interface AnimationComponent {
  name: typeof ANIMATION_COMPONENT_NAME;
  data: AnimationComponentData;
}

/**
 * The defaults.
 *
 * `clip: ''` and `loop: true` are the pair that makes "no authored clip" the
 * default: an entity with this component and no authored model is left alone,
 * because there is nothing to play and nothing to cross-fade to.
 */
export const DEFAULT_ANIMATION_COMPONENT: Omit<AnimationComponentData, 'clip'> = {
  speed: 1,
  loop: true,
  blendTime: 0.2,
};

export function createAnimationComponent(
  config: Partial<AnimationComponentData> = {},
): AnimationComponent {
  return {
    name: ANIMATION_COMPONENT_NAME,
    data: {
      ...DEFAULT_ANIMATION_COMPONENT,
      clip: '',
      ...config,
    },
  };
}
