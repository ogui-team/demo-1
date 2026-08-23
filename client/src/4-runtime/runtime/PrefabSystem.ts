// PrefabSystem.ts
// Handles prefab spawning and management with deferred hydration (Option B).
// spawnPrefab is synchronous: returns a skeleton entity immediately, then
// hydrates components asynchronously when the prefab asset resolves.

import { entityManager } from '../entityManager';
import { entityRenderer } from '../entityRenderer';

// Persistence fix: ensure prefab hydration always triggers a render sync.

// Define required types
interface PrefabId {}
interface PrefabData {}
interface Vector3 { x: number; y: number; z: number; }
interface Entity { id: string; components: Record<string, any>; }

class PrefabSystem {
	private prefabCache = new Map<PrefabId, PrefabData>();

	async resolvePrefab(prefabId: string): Promise<PrefabData> {
		// Check cache first
		if (this.prefabCache.has(prefabId)) {
			const cachedPrefab = this.prefabCache.get(prefabId)!;
			console.log('[PrefabSystem:Debug] Cache HIT for:', prefabId);
			console.log('Components:', cachedPrefab.components || 'No components found');
			console.log('Component IDs:', Object.keys(cachedPrefab.components || {}).join(','));
			return cachedPrefab;
		}
		console.log('[PrefabSystem:Debug] Cache MISS for:', prefabId, 'Resolving prefab...');
		const asset = PrefabLoader.loadPrefab(prefabId) || { components: {} };
		// Fallback for missing assets
		this.prefabCache.set(prefabId, asset);
		console.log('Components:', asset.components || 'No components found');
		console.log('Component IDs:', Object.keys(asset.components || {}).join(','));
		return asset;
	}

	private applyPrefabComponents(entity: Entity, prefabData: PrefabData): void {
		// Add component application logic here
		entity.addComponent({ name: 'prefab', data: prefabData });
	}

	/**
	 * Synchronous spawn with deferred hydration.
	 * Returns a skeleton entity immediately. If the prefab is not yet cached,
	 * components are applied asynchronously once the asset resolves.
	 */
	spawnPrefab(prefabId: string, position: Vector3): Entity {
		// Create skeleton entity immediately
		const entity = entityManager.createEntity(prefabId, position);
		// Get cached or resolve prefab asynchronously
		const cacheHit = this.prefabCache.get(prefabId);
		if (cacheHit) {
			this.applyPrefabComponents(entity, cacheHit);
		} else {
			// Deferred hydration: resolve without blocking
			this.resolvePrefab(prefabId).then((resolvedPrefab) => {
				this.applyPrefabComponents(entity, resolvedPrefab);
				entityRenderer.syncEntity(entity);
			}).catch(err => {
				console.error(`[PrefabSystem] Lazy-hydration failed for ${prefabId}:`, err);
			});
		}
		return entity;
	}
}

// Export for use in other modules
export const prefabSystem = new PrefabSystem();