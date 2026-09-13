import type { SpawnSystem } from '../../../2-systems/gameplay/systems/spawning/SpawnSystem';
import type { ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/inventory/InventorySystem';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { PrefabSystem as PrefabSystemType } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';

export interface SpawnHelpersContext {
  spawnSystem: SpawnSystem;
  scriptedLevelSystem: ScriptedLevelSystem | null;
  weaponSystem: WeaponSystem;
  inventorySystem: InventorySystem;
  prefabSystem: PrefabSystem;
  healthSystem: HealthSystem;
}

export function registerArenaSpawnPoints(context: SpawnHelpersContext, kind: 'test' | 'default' | 'forest'): void {
  context.spawnSystem.clearSpawnPoints();
  const radius = kind === 'test' ? 7 : kind === 'default' ? 16 : 24;
  const count = kind === 'test' ? 6 : 8;
  for (let index = 0; index < count; index += 1) {
    const angle = (index / count) * Math.PI * 2;
    context.spawnSystem.registerSpawnPoint({
      id: `${kind}_spawn_${index}`,
      position: { x: Math.cos(angle) * radius, y: 1, z: Math.sin(angle) * radius },
      weight: 1,
      radius: 1.6,
      tags: ['player'],
    });
  }
  context.spawnSystem.registerSpawnPoint({
    id: `${kind}_center`,
    position: { x: 0, y: 1, z: 0 },
    weight: 0.4,
    radius: 1.4,
    tags: ['player', 'prefab'],
  });
}

export function registerScriptedSpawnPoints(context: SpawnHelpersContext, levelId: string): { x: number; y: number; z: number } {
  context.spawnSystem.clearSpawnPoints();
  const level = context.scriptedLevelSystem?.getLevel(levelId);
  const spawnPoints = level?.spawnPoints?.length ? level.spawnPoints : level ? [level.playerSpawn] : [{ x: 0, y: 1.6, z: 0 }];
  spawnPoints.forEach((spawn, index) => {
    context.spawnSystem.registerSpawnPoint({
      id: `${levelId}_spawn_${index}`,
      position: { x: spawn.x, y: spawn.y, z: spawn.z },
      weight: 1,
      radius: 1.8,
      tags: ['player'],
    });
  });
  return level?.playerSpawn ?? spawnPoints[0];
}

export function restoreRuntimeSnapshot(
  context: SpawnHelpersContext,
  snapshot: unknown,
  syncEditorPrefabLibrary: () => void,
): void {
  if (!snapshot || typeof snapshot !== 'object') return;
  const saved = snapshot as { systemData?: Record<string, unknown> };
  context.weaponSystem.importState(saved.systemData?.weapons as never);
  context.inventorySystem.importState(saved.systemData?.inventories as never);
  context.prefabSystem.importState(saved.systemData?.prefabs as never);
  context.spawnSystem.importState(saved.systemData?.spawns as never);
  syncEditorPrefabLibrary();
}

export function isEditorEditableEntity(entity: { type: string; hasComponent(name: string): boolean }): boolean {
  return entity.type.startsWith('EditorObject_') || entity.type.startsWith('Prefab_') || entity.hasComponent('prefab');
}
