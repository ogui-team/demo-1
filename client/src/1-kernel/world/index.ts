export { WorldInteractionService } from './WorldInteractionService'
export type {
  WorldObjectKind,
  InteractionResultKind,
  WorldObject,
  InteractionResult,
  WorldObjectOptions,
  ShrineBuffDef,
} from './WorldInteractionService'

export { WorldChunkStreamer } from './WorldChunkStreamer'
export type {
  ChunkState,
  ChunkCoord,
  ChunkData,
  ChunkSlot,
  WorldChunkStreamerOptions,
  StreamerEvent,
  PlayerPosition,
} from './WorldChunkStreamer'

export { BossEncounterManager } from './BossEncounterManager'
export type {
  BossPhase,
  BossState,
  HazardType,
  BossPhaseConfig,
  BossEncounterConfig,
  BossEncounterSnapshot,
  EncounterEvent,
  ArenaPosition,
} from './BossEncounterManager'
export { makeDefaultBossConfig } from './BossEncounterManager'

export { SceneStateMachine } from './SceneStateMachine'
export type {
  SceneId,
  SceneState,
  SceneDef,
  StageCleanup,
  TransitionResult,
  SceneProgress,
  SceneStateMachineOptions,
} from './SceneStateMachine'
export { SCENE_DEFS, VALID_TRANSITIONS, isValidTransition } from './SceneStateMachine'
