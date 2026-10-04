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

export function registerArenaSpawnPoints(
  context: SpawnHelpersContext,
  kind: 'test' | 'default' | 'forest',
  /**
   * Ground height at a world XZ, for levels whose floor is not flat.
   *
   * OPTIONAL and absent for the two flat arenas, because they have always had a
   * correct fixed `y: 1` — their ground IS y≈0. The forest arena is the first
   * caller that needs it, and it was passing nothing, so its ring spawned at a
   * hard-coded height against a rolling heightfield: on any slope the player
   * either spawned buried or dropped a metre on entry.
   *
   * A function rather than a sampler object because this module is about spawn
   * PLACEMENT, not about ground queries, and because the level builder already
   * owns the sampler — passing the one function it needs keeps the dependency
   * to a single callable instead of the whole collision contract.
   */
  groundHeightAt?: (x: number, z: number) => number,
): void {
  context.spawnSystem.clearSpawnPoints();
  const radius = kind === 'test' ? 7 : kind === 'default' ? 16 : 24;
  const count = kind === 'test' ? 6 : 8;
  // One metre of clearance above whatever the ground is, matching
  // `GROUND_SPAWN_CLEARANCE` in GameLaunchCoordinator. Without it the capsule's
  // origin sits ON the surface and the first movement step resolves as a
  // penetration.
  const clearance = 1;
  const groundAt = (x: number, z: number): number => (
    groundHeightAt ? groundHeightAt(x, z) + clearance : 1
  );
  for (let index = 0; index < count; index += 1) {
    const angle = (index / count) * Math.PI * 2;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    context.spawnSystem.registerSpawnPoint({
      id: `${kind}_spawn_${index}`,
      position: { x, y: groundAt(x, z), z },
      weight: 1,
      radius: 1.6,
      tags: ['player'],
    });
  }
  context.spawnSystem.registerSpawnPoint({
    id: `${kind}_center`,
    position: { x: 0, y: groundAt(0, 0), z: 0 },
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
