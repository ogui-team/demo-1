import type { EngineInternalContext } from './EngineTypes';
import { ResourceScope } from '../../lifecycle/ResourceScope';

type EngineModeContext = Pick<EngineInternalContext, 'engineController' | 'gizmoSystem'>;

type EditorLifecycleContext = Pick<EngineInternalContext, 'editorController' | 'playController' | 'selectionSystem' | 'editorToolCoordinator' | 'editorPainterSystem' | 'triggerVolumeTool'>;

type PlayLifecycleContext = Pick<EngineInternalContext, 'playController' | 'editorController' | 'selectionSystem' | 'physGunSystem' | 'pickupSystem' | 'inventoryGridManager' | 'inventoryGridUI' | 'toolbarSystem' | 'preferredRuntimePlayerId' | 'networkManager' | 'engineScope' | 'playScope'>;

type RuntimeInventoryContext = Pick<EngineInternalContext, 'preferredRuntimePlayerId' | 'networkManager'>;

export function addLifecycleCleanup(context: EngineInternalContext, callback: () => void): void {
  // Legacy array preserved for existing readers (EngineBootstrapper stop path).
  context.cleanupCallbacks?.push(callback);
  // Formal engine-root scope when present: disposed with the engine itself.
  context.engineScope?.add(callback);
}

export function suspendRuntimeLifecycle(context: EngineInternalContext): void {
  context.inputManager?.disable();
  disablePlayRuntimeLifecycle(context);
  disableEditorRuntimeLifecycle(context);
}

export function resumeRuntimeLifecycle(context: EngineInternalContext): void {
    context.inputManager?.enable();
  if (getEngineMode(context) === 'play') {
    enablePlayRuntimeLifecycle(context, false);
    return;
  }
  enableEditorRuntimeLifecycle(context);
}

export function enableEditorRuntimeLifecycle(context: EditorLifecycleContext): void {
    context.editorController?.enable();
    context.playController?.disable();
    context.selectionSystem?.enable();
    console.log('[Engine] Editor lifecycle enabled');
}

export function disableEditorRuntimeLifecycle(context: EditorLifecycleContext, resetReason?: string): void {
  context.editorController?.disable();
  context.selectionSystem?.disable();
  if (resetReason) {
    context.editorToolCoordinator?.reset(resetReason);
  }
  context.editorPainterSystem?.disable();
  context.triggerVolumeTool?.disable();
  console.log('[Engine] Editor lifecycle disabled');
}

export function enablePlayRuntimeLifecycle(context: PlayLifecycleContext, initializeInventory: boolean): void {
  console.log('[Engine] Entering Play mode');

  // PURGE: dispose any lingering prior play-session resources (ghost
  // listeners, timers, subscriptions from a previous play session).
  context.playScope?.dispose();

  // ALLOCATE: fresh session scope — a child of the engine root scope when
  // available (so engine teardown also reclaims it), standalone otherwise.
  if (context.engineScope) {
    context.playScope = context.engineScope.createChild();
  } else {
    context.playScope = new ResourceScope();
  }

  context.playController?.enable();
  context.editorController?.disable();
  context.selectionSystem?.disable();
  context.physGunSystem?.enable();
  context.pickupSystem?.enable();

  if (initializeInventory && context.inventoryGridManager) {
    const playerId = resolveInventoryPlayerId(context);
    if (playerId) {
      console.log(`[Engine] Initializing inventory for player: ${playerId}`);
      context.inventoryGridManager.init(playerId);
    }
  }

  context.inventoryGridUI?.enable();
  if (context.toolbarSystem) {
    console.log('[Engine] Enabling toolbar system');
    context.toolbarSystem.setPhysGunCallbacks(
      () => context.physGunSystem?.activate(),
      () => context.physGunSystem?.deactivate(),
    );
    context.toolbarSystem.enable();
  }
}

export function disablePlayRuntimeLifecycle(context: PlayLifecycleContext): void {
  context.playController?.disable();
  context.physGunSystem?.disable();
  context.pickupSystem?.disable();
  context.inventoryGridUI?.disable();
  context.toolbarSystem?.disable();

  // PURGE: dispose all Play-session DOM listeners, timers and subscriptions
  // registered through the session scope.
  if (context.playScope) {
    context.playScope.dispose();
    context.playScope = undefined;
  }

  console.log('[Engine] Play lifecycle disabled and session resources purged');
}

export function resolveInventoryPlayerId(context: RuntimeInventoryContext): string | null {
  return context.preferredRuntimePlayerId ?? context.networkManager?.getLocalPlayerId() ?? null;
}

export function getEngineMode(context: EngineModeContext): 'editor' | 'play' {
  if (context.engineController) {
    return context.engineController.getRuntimeMode();
  }
  return context.gizmoSystem?.isEnabled ? 'play' : 'editor';
}
