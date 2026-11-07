/**
 * ============================================================================
 * 0-foundation/public-api.ts - FOUNDATION DOMAIN PUBLIC API
 * ============================================================================
 * 
 * Public API barrel for the Foundation domain.
 * 
 * Foundation layer defines core interfaces and contracts that all systems
 * must implement. These are foundational types used across the engine.
 * 
 * All exports from the foundation domain MUST go through this file.
 * Other domains MUST use:
 *   import type { INetworkReplicator } from '@engine/0-foundation/public-api'
 * 
 * NOT:
 *   import type { INetworkReplicator } from '@engine/0-foundation/index'
 * 
 * ============================================================================
 */

// Re-export all foundation types from the foundation index
export type {
  INetworkReplicator,
  IGameplayStateProvider,
  IWeaponRules,
  IPlayerStateManager,
  IKernelEntity,
  IPhysicsSystem,
  IMeshBinding,
  IEngineRuntime,
  SystemCapabilities,
} from './index';

export { EventBus } from './foundation/EventBus';
export type { Listener } from './foundation/EventBus';
export { TeardownRegistry } from './foundation/TeardownRegistry';
export type { DisposableLike, TeardownLike, DestroyLike, TeardownTarget } from './foundation/TeardownRegistry';
export { TerrainHeightProvider } from './foundation/TerrainHeightProvider';
export { WorldSeed } from './foundation/WorldSeed';
export type { WorldSeedKind } from './foundation/WorldSeed';
export { SeededRNG } from './math/SeededRNG';
export type { DiagnosticsPort } from './DiagnosticsPort';
export type { HelperPort } from './HelperPort';
export type { SnapshotPort } from './SnapshotPort';
export {
  KEYBINDING_ACTIONS,
  describeBinding,
  describeCombo,
  findConflicts,
  getBinding,
  getKeybindingAction,
  getPrimaryBinding,
  invalidateKeybindingCache,
  isActionBindingActive,
  keyCapForAction,
  keyForCode,
  labelForCode,
  loadKeybindingMap,
  resetAllBindings,
  resetBinding,
  setBinding,
  swapBindings,
} from './foundation/KeybindingStore';
export type {
  KeyCombo,
  KeyEventLike,
  KeybindingAction,
  KeybindingGroup,
  KeybindingMap,
  RebindOutcome,
} from './foundation/KeybindingStore';
