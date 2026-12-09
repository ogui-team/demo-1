import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { SceneSerializationSystem } from '../../editor/SceneSerializationSystem';
import type { TitanContentPipeline } from '../../content/TitanContentPipeline';

export function wireInitialMapSync(
  mpClient: MultiplayerClient,
  titanContentPipeline: TitanContentPipeline | null,
  sceneSerializationSystem: SceneSerializationSystem | null,
): () => void {
    const onInitialMapSync = async ({ mapData }: { mapData: any }) => {
    if (!mapData || typeof mapData !== 'object') {
      console.error('[bootstrapClientRuntime] Ignoring invalid initial map sync payload', { mapData });
      return;
    }
    console.info('[bootstrapClientRuntime] Applying initial map sync', {
      entityCount: Array.isArray((mapData as any).entities) ? (mapData as any).entities.length : null,
      hasScene: !!(mapData as any).scene,
      hasSceneRoot: !!(mapData as any).sceneRoot,
    });
    const productionResult = titanContentPipeline?.applyNetworkProductionSync((mapData as any).productionSync ?? null);
    if (productionResult && !productionResult.accepted) {
      console.error('[bootstrapClientRuntime] Rejected world production sync', productionResult.reason);
      return;
    }
    try {
      await sceneSerializationSystem?.deserializeSceneBatched(mapData, {
        authority: 'replicated',
        skipAuthoritySync: true,
      });
    } catch (error) {
      console.error('[bootstrapClientRuntime] Initial map sync failed', error);
      if (error instanceof Error && error.stack) {
        console.error(`[bootstrapClientRuntime] Initial map sync stack:\n${error.stack}`);
      }
    }
  };

  mpClient.on('initial_map_sync', onInitialMapSync);
  return () => mpClient.off('initial_map_sync', onInitialMapSync);
}
