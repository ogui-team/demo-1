import type { EditorAuthorityCoordinator } from '../EditorAuthorityCoordinator';
import type { WorldObjectAuthorityService } from '../../../2-systems/gameplay/game/WorldObjectAuthorityService';
import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { MultiplayerRuntimeCoordinator } from '../coordinators/MultiplayerRuntimeCoordinator';
import type { SessionLifecycleCoordinator } from '../../../2-systems/gameplay/game/SessionLifecycleCoordinator';
import type { GameLaunchCoordinator } from '@engine/4-runtime/runtime/GameLaunchCoordinator';
import type { RuntimeAuxiliaryAssembly } from '../RuntimeAuxiliaryAssembly';

interface WireRuntimeAssembliesOptions {
  multiplayerRuntime: MultiplayerRuntimeCoordinator;
  sessionLifecycleCoordinator: SessionLifecycleCoordinator;
  gameLaunchCoordinator: GameLaunchCoordinator;
  editorAuthorityCoordinator: EditorAuthorityCoordinator;
  auxiliaryAssembly: RuntimeAuxiliaryAssembly;
  worldObjectAuthorityService: WorldObjectAuthorityService;
  mpClient: MultiplayerClient;
  kernelMovementIntegration: any;
}

export function wireRuntimeAssemblies(options: WireRuntimeAssembliesOptions): void {
  options.multiplayerRuntime.setSessionLifecycleCoordinator(options.sessionLifecycleCoordinator);
  options.multiplayerRuntime.setGameLaunchCoordinator(options.gameLaunchCoordinator);
  options.multiplayerRuntime.wire();
  options.editorAuthorityCoordinator.syncEditorPrefabLibrary();
  options.editorAuthorityCoordinator.wire();
  options.auxiliaryAssembly.register(options.kernelMovementIntegration);

  options.worldObjectAuthorityService.bindTransport({
    on: (event, handler) => {
      options.mpClient.on(event as never, handler as never);
    },
    isConnected: () => options.mpClient.connected,
    sendWorldObjectPlace: (obj) => options.mpClient.sendWorldObjectPlace(obj),
    sendWorldObjectUpdate: (obj) => options.mpClient.sendWorldObjectUpdate(obj),
    sendWorldObjectRemove: (id) => options.mpClient.sendWorldObjectRemove(id),
    // The three holder-lock intents. Wired through the same transport so a
    // disconnected socket fails the `isConnected()` gate inside the service
    // rather than throwing here.
    sendWorldObjectGrab: (id) => options.mpClient.sendWorldObjectGrab(id),
    sendWorldObjectMoveIntent: (id, position) => options.mpClient.sendWorldObjectMoveIntent(id, position),
    sendWorldObjectRelease: (id) => options.mpClient.sendWorldObjectRelease(id),
  });
  // Resolved lazily rather than captured: the service is constructed long
  // before a session exists, so a captured id would freeze at null for the
  // whole run and every move intent would be declined as "not the holder".
  options.worldObjectAuthorityService.setLocalPlayerIdResolver(() => options.mpClient.playerId || null);
}