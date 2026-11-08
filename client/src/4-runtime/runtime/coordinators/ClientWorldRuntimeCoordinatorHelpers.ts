import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { Entity } from '../../../1-kernel/core/Entity';
import type { ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import type { MapGeneratorCleanupService, MapGeneratorCleanupLayer } from '../MapGeneratorCleanupService';
import type { CollisionAuthoritySystem } from '../../../3-network/network/CollisionAuthoritySystem';
import { createClientDebugConsoleManager } from './ClientWorldRuntimeCoordinatorDebugConsoleManager';

export interface DebugConsoleManagerFactoryParams {
  currentManager: ReturnType<typeof createClientDebugConsoleManager> | null;
  createCallbacks: {
    onToggleServerReconciliation: () => string;
    onToggleVisualCorrection: () => string;
    onToggleReconciliationOverride: () => string;
    onEquipFireball: () => string;
    onDropFireball: () => string;
    onSpawnFireballWeapon: () => string;
  };
  currentStates: {
    isServerReconciliationEnabled: () => boolean;
    isVisualCorrectionEnabled: () => boolean;
    isReconciliationOverrideEnabled: () => boolean;
  };
  initialMessage: string;
}

export function ensureDebugConsoleManager(
  params: DebugConsoleManagerFactoryParams,
): ReturnType<typeof createClientDebugConsoleManager> {
  if (params.currentManager) return params.currentManager;

  return createClientDebugConsoleManager(
    {
      onToggleServerReconciliation: params.createCallbacks.onToggleServerReconciliation,
      onToggleVisualCorrection: params.createCallbacks.onToggleVisualCorrection,
      onToggleReconciliationOverride: params.createCallbacks.onToggleReconciliationOverride,
      onEquipFireball: params.createCallbacks.onEquipFireball,
      onDropFireball: params.createCallbacks.onDropFireball,
      onSpawnFireballWeapon: params.createCallbacks.onSpawnFireballWeapon,
    },
    {
      isServerReconciliationEnabled: params.currentStates.isServerReconciliationEnabled,
      isVisualCorrectionEnabled: params.currentStates.isVisualCorrectionEnabled,
      isReconciliationOverrideEnabled: params.currentStates.isReconciliationOverrideEnabled,
    },
    params.initialMessage,
  );
}

export function cleanupGeneratedMapArtifactsHelper(
  mapGeneratorCleanupService: MapGeneratorCleanupService,
  reason: string,
): void {
  const result = mapGeneratorCleanupService.cleanupRuntimeArtifacts(reason);
  if (result.orphanedRemaining > 0) {
    console.warn('[ClientWorldRuntimeCoordinator] Generated map artifacts remain after cleanup', {
      reason,
      orphanedRemaining: result.orphanedRemaining,
    });
  }
}

export function tagGeneratedBoundsEntityHelper(
  mapGeneratorCleanupService: MapGeneratorCleanupService,
  entity: Entity,
  layer: MapGeneratorCleanupLayer,
): void {
  mapGeneratorCleanupService.tagEntity(entity, layer);
}

export function getControllerGameModeHelper(): string | null {
  const mode = Engine.getStateManagerInstance()?.getRaw('game.mode');
  return typeof mode === 'string' && mode.length > 0 ? mode : null;
}

export interface BuildMatchLevelContext {
  scriptedLevelSystem: ScriptedLevelSystem | null;
  setActiveMapCollisionLayout: (map: string, sessionId: string) => void;
  buildAureliaFrontier: (sessionId: string) => THREE.Group;
  buildForestArena: (sessionId: string) => THREE.Group;
  buildFlatTestMap: (sessionId: string) => THREE.Group;
  buildRTSTestMap: (sessionId: string) => THREE.Group;
  buildDriftBombClassicMap: (sessionId: string) => THREE.Group;
  buildSunwellCatacombs: (sessionId: string) => THREE.Group;
}

export function buildMatchLevelHelper(
  context: BuildMatchLevelContext,
  sessionId: string,
  map = 'forest_arena',
): THREE.Group {
  if (map === 'aurelia_frontier') {
    context.setActiveMapCollisionLayout(map, sessionId);
    return context.buildAureliaFrontier(sessionId);
  }

  if (map === 'forest_arena') {
    context.setActiveMapCollisionLayout(map, sessionId);
    return context.buildForestArena(sessionId);
  }

  if (map === 'map_default' || map === 'drift_bomb_debug_map') {
    context.setActiveMapCollisionLayout(map, sessionId);
    return context.buildFlatTestMap(sessionId);
  }

  if (map === 'drift_bomb_classic') {
    context.setActiveMapCollisionLayout(map, sessionId);
    return context.buildDriftBombClassicMap(sessionId);
  }

  if (map === 'rts_test_arena') {
    context.setActiveMapCollisionLayout(map, sessionId);
    return context.buildRTSTestMap(sessionId);
  }

  if (map === 'sunwell_catacombs') {
    context.setActiveMapCollisionLayout(map, sessionId);
    return context.buildSunwellCatacombs(sessionId);
  }

  const scriptedLevel = context.scriptedLevelSystem?.getLevel(map);
  if (scriptedLevel) {
    context.setActiveMapCollisionLayout(`scripted:${map}`, sessionId);
    return context.scriptedLevelSystem?.buildLevel(map) ?? context.buildFlatTestMap(sessionId);
  }

  context.setActiveMapCollisionLayout(map, sessionId);

  const availableMaps = Engine.listMaps();
  if (availableMaps.includes(map)) {
    const loadResult = Engine.loadMap(map);
    if (loadResult.success) {
      const group = new THREE.Group();
      group.name = `saved_map_${sessionId}_${map}`;
      return group;
    }
    return context.buildFlatTestMap(sessionId);
  }

  console.warn(`[ClientWorldRuntimeCoordinator] Unknown match map "${map}" - using flat test map`);
  return context.buildFlatTestMap(sessionId);
}

export interface ClearActiveLevelContext {
  activeLevelGroup: THREE.Group | null;
  scriptedLevelSystem: ScriptedLevelSystem | null;
  collisionAuthoritySystem: CollisionAuthoritySystem;
  unregisterStaticLevelGeometryFromCulling: (group: THREE.Group) => void;
}

export function clearActiveLevelHelper(context: ClearActiveLevelContext): THREE.Group | null {
  if (context.scriptedLevelSystem?.getCurrentLevelId()) {
    context.scriptedLevelSystem.unloadCurrent();
    context.collisionAuthoritySystem.clearDynamicColliders();
    return null;
  }

  if (context.activeLevelGroup) {
    context.unregisterStaticLevelGeometryFromCulling(context.activeLevelGroup);
    Engine.getEngineScene()?.remove(context.activeLevelGroup);
    context.activeLevelGroup.traverse((object) => {
      // Disposes anything that OWNS GPU RESOURCES, not just `THREE.Mesh`.
      //
      // This used to test `object instanceof THREE.Mesh` alone, and
      // `THREE.Line` / `LineLoop` / `LineSegments` / `Points` all extend
      // `Object3D` directly rather than `Mesh` — so every line in the level was
      // skipped: its `BufferGeometry` and its material were never released.
      //
      // The lines are not a handful of decorative extras. The Aurelia zone
      // rings are 10 `LineLoop`s and the spawner gizmos are 2 `Line`s each
      // across roughly 35 sites, and the world is torn down and rebuilt on
      // every editor/play cycle. That is on the order of a hundred geometry
      // and a hundred material allocations per cycle that were never freed,
      // on a path whose entire job is freeing them.
      //
      // Keyed on the presence of a `geometry` rather than on a type list, so a
      // new line-ish primitive is covered by construction instead of needing
      // to be remembered here. `Scene` and `Group` have no `geometry`, so they
      // are excluded without a type check.
      //
      // Sprites are the exception that must be handled BEFORE that rule, not
      // by it: three.js hands every Sprite the same module-level quad as its
      // `geometry` (`_geometry` in Sprite.js), so a sprite DOES have a
      // geometry — one this level does not own. Disposing it would release a
      // resource shared by every sprite still alive (enemy health bars, the
      // pickup prompt) and force their re-upload. The material is the
      // opposite: it is built per label, and disposing a SpriteMaterial does
      // not dispose its map. Each world label's CanvasTexture — one 512×96
      // GPU upload per authored label — is owned by this tree and is released
      // here; without this, the GPU copy of every label survived every
      // editor/play cycle.
      const sprite = object as THREE.Sprite;
      if (sprite.isSprite) {
        const map = sprite.material.map;
        if (map instanceof THREE.CanvasTexture) {
          map.dispose();
        }
        sprite.material.dispose();
        return;
      }

      const disposable = object as THREE.Mesh;
      if (!disposable.geometry) return;
      disposable.geometry?.dispose?.();
      const material = disposable.material;
      if (Array.isArray(material)) {
        material.forEach((entry) => entry.dispose?.());
      } else {
        material?.dispose?.();
      }
    });
    context.activeLevelGroup = null;
  }

  context.collisionAuthoritySystem.clearDynamicColliders();
  return null;
}
