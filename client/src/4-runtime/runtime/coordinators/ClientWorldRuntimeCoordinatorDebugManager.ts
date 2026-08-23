import * as Engine from '../../../0-foundation/foundation/Engine';
import type { Entity } from '../../../1-kernel/core/Entity';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import { createClientDebugConsoleManager } from './ClientWorldRuntimeCoordinatorDebugConsoleManager';
import { ensureDebugConsoleManager } from './ClientWorldRuntimeCoordinatorHelpers';
import {
  equipDebugFireball as equipClientDebugFireball,
  dropDebugFireball as dropClientDebugFireball,
  runDebugBootSequence as runClientDebugBootSequence,
  spawnDebugFireballWeapon as spawnClientDebugFireballWeapon,
  type DebugActionContext,
} from './ClientWorldRuntimeCoordinatorDebugActions';

export interface ClientWorldRuntimeCoordinatorDebugContext {
  getLocalPlayerEntity: () => Entity | null;
  getActiveRuntimePlayerId: () => string | null;
  abilitySystem: AbilitySystem;
  networkSyncSystem: NetworkSyncSystem;
  engineController: { is(state: string): boolean };
  gameHUD: HUDSystem;
  debugConsoleManager: ReturnType<typeof createClientDebugConsoleManager> | null;
  setDebugConsoleManager: (manager: ReturnType<typeof createClientDebugConsoleManager> | null) => void;
  debugWeaponEntityId: string | null;
  setDebugWeaponEntityId: (id: string | null) => void;
  debugLocalReconciliationEnabled: boolean;
  setDebugLocalReconciliationEnabled: (value: boolean) => void;
  debugVisualCorrectionEnabled: boolean;
  setDebugVisualCorrectionEnabled: (value: boolean) => void;
  debugReconciliationOverrideEnabled: boolean;
  setDebugReconciliationOverrideEnabled: (value: boolean) => void;
  getDebugActionContext: () => DebugActionContext;
}

export function toggleDebugConsoleOverlay(context: ClientWorldRuntimeCoordinatorDebugContext): void {
  const manager = ensureDebugConsoleManager({
    currentManager: context.debugConsoleManager,
    createCallbacks: {
      onToggleServerReconciliation: () => toggleServerReconciliation(context),
      onToggleVisualCorrection: () => toggleVisualCorrection(context),
      onToggleReconciliationOverride: () => toggleReconciliationOverride(context),
      onEquipFireball: () => equipDebugFireball(context),
      onDropFireball: () => dropDebugFireball(context),
      onSpawnFireballWeapon: () => spawnDebugFireballWeapon(context),
    },
    currentStates: {
      isServerReconciliationEnabled: () => context.debugLocalReconciliationEnabled,
      isVisualCorrectionEnabled: () => context.debugVisualCorrectionEnabled,
      isReconciliationOverrideEnabled: () => context.debugReconciliationOverrideEnabled,
    },
    initialMessage: 'Press F to cast once equipped.',
  });

  context.setDebugConsoleManager(manager);
  manager.toggle();
}

export function equipDebugFireball(context: ClientWorldRuntimeCoordinatorDebugContext): string {
  equipClientDebugFireball(context.getDebugActionContext());
  return 'Fireball equipped. Press F to cast.';
}

export function dropDebugFireball(context: ClientWorldRuntimeCoordinatorDebugContext): string {
  dropClientDebugFireball(context.getDebugActionContext());
  context.setDebugWeaponEntityId(null);
  return 'Fireball dropped.';
}

export function toggleServerReconciliation(context: ClientWorldRuntimeCoordinatorDebugContext): string {
  const value = !context.debugLocalReconciliationEnabled;
  context.setDebugLocalReconciliationEnabled(value);
  context.networkSyncSystem.setLocalReconciliationEnabled(value);
  return `Server reconciliation ${value ? 'enabled' : 'disabled'}.`;
}

export function toggleVisualCorrection(context: ClientWorldRuntimeCoordinatorDebugContext): string {
  const value = !context.debugVisualCorrectionEnabled;
  context.setDebugVisualCorrectionEnabled(value);
  context.networkSyncSystem.setVisualCorrectionEnabled(value);
  return `Correction smoothing ${value ? 'enabled' : 'disabled'}.`;
}

export function toggleReconciliationOverride(context: ClientWorldRuntimeCoordinatorDebugContext): string {
  const value = !context.debugReconciliationOverrideEnabled;
  context.setDebugReconciliationOverrideEnabled(value);
  context.networkSyncSystem.setReconciliationOverrideEnabled(value);
  return `Reconciliation override ${value ? 'enabled' : 'disabled'}.`;
}

export function grantFireball(context: ClientWorldRuntimeCoordinatorDebugContext, playerId: string | null): void {
  if (!playerId) return;
  const tags = new Set(context.abilitySystem.getConditionTags(playerId));
  tags.add('HasFireball');
  context.abilitySystem.setConditionTags(playerId, [...tags]);
}

export function runDebugBootSequence(context: ClientWorldRuntimeCoordinatorDebugContext): string {
  runClientDebugBootSequence(context.getDebugActionContext());
  return 'Debug boot sequence initiated.';
}

export function spawnDebugFireballWeapon(context: ClientWorldRuntimeCoordinatorDebugContext): string {
  const weaponId = spawnClientDebugFireballWeapon(context.getDebugActionContext());
  if (weaponId) {
    context.setDebugWeaponEntityId(weaponId);
    return `Spawned fireball weapon: ${weaponId}`;
  }
  return 'Failed to spawn fireball weapon.';
}

export function destroyDebugWeaponEntity(context: ClientWorldRuntimeCoordinatorDebugContext): void {
  if (!context.debugWeaponEntityId) return;
  Engine.getEntityManager()?.destroyEntity(context.debugWeaponEntityId);
  context.setDebugWeaponEntityId(null);
}
