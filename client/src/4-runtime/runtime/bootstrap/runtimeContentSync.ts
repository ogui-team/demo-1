import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { SceneSerializationSystem } from '../../editor/SceneSerializationSystem';
import type { TitanContentPipeline } from '../../content/TitanContentPipeline';

export function wireInitialMapSync(
  mpClient: MultiplayerClient,
  titanContentPipeline: TitanContentPipeline | null,
  sceneSerializationSystem: SceneSerializationSystem | null,
): () => void {
  const onInitialMapSync = ({ mapData }: { mapData: any }) => {
    const productionResult = titanContentPipeline?.applyNetworkProductionSync(mapData.productionSync ?? null);
    if (productionResult && !productionResult.accepted) {
      console.error('[bootstrapClientRuntime] Rejected world production sync', productionResult.reason);
      return;
    }
    sceneSerializationSystem?.deserializeScene(mapData, {
      authority: 'replicated',
      skipAuthoritySync: true,
    });
  };

  mpClient.on('initial_map_sync', onInitialMapSync);
  return () => mpClient.off('initial_map_sync', onInitialMapSync);
}
