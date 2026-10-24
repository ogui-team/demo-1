/**
 * The animation module's public surface.
 *
 * One barrel, so the rest of the client has ONE import path for the
 * animation system and a reader can see the whole vocabulary in one place:
 * the component, the clock, the state machine, the clip events, the feature
 * flag and the system itself.
 */

export {
  ANIMATION_COMPONENT_NAME,
  DEFAULT_ANIMATION_COMPONENT,
  createAnimationComponent,
  type AnimationComponent,
  type AnimationComponentData,
} from './AnimationComponent';

export {
  createManualSimulationClock,
  createTickManagerClock,
  type ManualSimulationClock,
  type SimulationClock,
  type SimulationClockSource,
} from './AnimationClock';

export {
  collectCrossedMarkers,
  isFootstepMarkerTrack,
  prepareClip,
  readFootstepMarkers,
  trackTargetNodeName,
  FOOTSTEP_MARKER_NODE_PATTERN,
  type PreparedClip,
} from './AnimationClipEvents';

export {
  AnimationStateMachine,
  type AnimationStateDefinition,
  type AnimationStateTable,
  type AnimationTransitionOptions,
} from './AnimationStateMachine';

export {
  ANIMATION_FEATURE_DEFAULT,
  isAnimationEnabled,
  resetAnimationFeatureFlag,
  setAnimationEnabled,
} from './AnimationFeatureFlag';

export {
  AnimationSystem,
  findClip,
  type AnimationClipSource,
  type AnimationEntity,
  type AnimationEntitySource,
  type AnimationObjectSource,
  type AnimationSystemOptions,
  type AnimationSystemStats,
  type FootstepSink,
} from './AnimationSystem';

export {
  registerClipsForKey,
  getClipsForKey,
  getClipDefinitionsForKey,
  hasClipsForKey,
  unregisterClipsForKey,
  listClipKeys,
  getClipRegistryStats,
  clearClipRegistry,
} from './AnimationClipRegistry';
