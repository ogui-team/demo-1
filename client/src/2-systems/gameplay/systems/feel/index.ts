/**
 * Public surface of the combat-feel layer.
 *
 * Everything exported here is pure, allocation-free per frame, and driven by a
 * caller-supplied fixed dt. Nothing in this directory reads a clock, allocates
 * during `update`, or draws from the shared `Engine.random` stream.
 */

export { ImpactKind, isHeavyImpact, ticksForImpactKind, createPooledImpact, type ImpactEvent } from './ImpactEvent';
export { ImpactBus, DEFAULT_IMPACT_CAPACITY, type ImpactVisitor } from './ImpactBus';
export { hash32, hash32Pair, hashString, signedNoise, PerlinNoise } from './Deterministic';
// Re-exported from the kernel layer, where the dense-compaction swap requires it.
export { HitstopStorage, MAX_HITSTOP_TICKS } from '@engine/1-kernel/core/kernel/HitstopStorage';
export {
  TraumaShake,
  DEFAULT_TRAUMA_CONFIG,
  TRAUMA_POSITION_CHANNEL,
  TRAUMA_ROTATION_CHANNEL,
  type TraumaShakeConfig,
} from './TraumaShake';
export {
  SpringFollow3,
  stepSpring1,
  stepSpring3,
  settleTime,
  CRITICAL,
  UNDERDAMPED,
  OVERDAMPED,
} from './SpringDamper';
export {
  FovImpulse,
  DEFAULT_FOV_IMPULSE_CONFIG,
  FOV_IMPULSE_CHANNEL,
  FOV_FOCUS_CHANNEL,
  type FovImpulseConfig,
  type DualFocusTarget,
} from './FovImpulse';
export {
  AudioDucking,
  DEFAULT_AUDIO_DUCKING_CONFIG,
  type AudioDuckingConfig,
  type FeelAudioPort,
} from './AudioDucking';
export {
  FeelCoordinator,
  FEEL_FIXED_STEP,
  MAX_FRAME_DT,
  type FeelCoordinatorOptions,
  type DenseIndexResolver,
} from './FeelCoordinator';
export {
  WeaponTrail,
  WeaponTrailBuffer,
  DEFAULT_WEAPON_TRAIL_CONFIG,
  type WeaponTrailConfig,
  type WeaponTrailSegment,
} from './WeaponTrail';
export {
  HitFlash,
  hitFlashEnvelope,
  DEFAULT_HIT_FLASH_CONFIG,
  type HitFlashConfig,
  type HitFlashMeshPort,
} from './HitFlash';
export {
  slideVelocity,
  slideDisplacement,
  wallSplatVelocity,
  DEFAULT_WALL_SLIDE_CONFIG,
  type WallSlideConfig,
  type Vec3Like,
} from './WallSlide';
export {
  InputBuffer,
  DEFAULT_INPUT_BUFFER_CONFIG,
  type InputBufferConfig,
  type BufferedCommand,
  type ConsumeOutcome,
} from './InputBuffer';
export {
  SubFrameInput,
  type SubFrameSample,
  type CoalescedEventSource,
} from './SubFrameInput';
export {
  occlusionVisibility,
  ditherKeepsFragment,
  ditherCoverage,
  BAYER4X4,
  DITHER_OCCLUSION_CHUNK,
  DEFAULT_DITHER_OCCLUSION_CONFIG,
  type DitherOcclusionConfig,
} from './DitherOcclusion';
