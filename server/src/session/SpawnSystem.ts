import * as fs from 'fs';
import * as path from 'path';
import type { EntityState, PlayerState, PlayerPrefabDefinition, PlayerSpawnResult, Vec3 } from '@shared/contracts';

function resolvePlayerPrefabPath(fileName: string): string {
  const candidates = [
    path.resolve(__dirname, `../prefabs/${fileName}`),
    path.resolve(__dirname, `../../../../src/prefabs/${fileName}`),
    path.resolve(process.cwd(), `src/prefabs/${fileName}`),
    path.resolve(process.cwd(), `server/src/prefabs/${fileName}`),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(`Prefab file not found: ${fileName}. Checked: ${candidates.join(', ')}`);
}

const playerV1PrefabPath = resolvePlayerPrefabPath('player_v1.json');
const playerV1Prefab = JSON.parse(fs.readFileSync(playerV1PrefabPath, 'utf8')) as PlayerPrefabDefinition;

const PLAYER_PREFABS: Record<string, PlayerPrefabDefinition> = {
  player_v1: playerV1Prefab,
};

function cloneVec3(source: Vec3): Vec3 {
  return { x: source.x, y: source.y, z: source.z };
}

export class SpawnSystem {
  spawnPlayer(player: PlayerState, prefabId: string, spawn: Vec3): PlayerSpawnResult {
    const prefab = PLAYER_PREFABS[prefabId];
    if (!prefab) {
      throw new Error(`Unknown player prefab: ${prefabId}`);
    }

    const health = prefab.dodComponents?.health;
    const inventory = prefab.dodComponents?.inventory;
    const prefabLoadout = inventory?.loadout?.length ? [...inventory.loadout] : ['pistol', 'knife'];

    // THE CLASS'S OWN LOADOUT WINS over the prefab's, and this line is the
    // whole of CLASS-001 on the server side.
    //
    // `player.equipment` was derived from the character sheet a moment ago —
    // `createPlayerState`/`applyPlayerArchetypeState` fill it from
    // `FRONTIER_ARCHETYPES[*].startItems`, so an Arcanist arrives holding their
    // Spirit-Swarm Staff. Writing the prefab's list over it here is what made
    // every class spawn with pistol + knife: two writers of one field, the
    // more specific one losing to the more recent one. That is the "a later
    // pass silently undid a builder" shape, one layer up from the scene graph.
    //
    // The prefab is still the FALLBACK — a player state with no equipment (a
    // test, a bot, a future caller that constructs one by hand) still gets the
    // weapon the prefab says.
    //
    // `Array.isArray`, and not `player.equipment.length > 0`: the field is
    // OPTIONAL on the player record, and a caller that omits it is a real input
    // — `test/server/SpawnSystem.test.ts` builds one by hand and this line
    // crashed it on its first run. "Absent" and "present but empty" are two
    // states of one field and they both mean "no class kit", which is why the
    // check asks whether there IS a list rather than whether it is long.
    const classLoadout = Array.isArray(player.equipment) ? player.equipment : [];
    const loadout = classLoadout.length > 0 ? [...classLoadout] : prefabLoadout;

    player.position = cloneVec3(spawn);
    player.rotation = { x: 0, y: 0, z: 0 };
    player.velocity = { x: 0, y: 0, z: 0 };
    player.health = health?.hp ?? 100;
    player.maxHealth = health?.maxHp ?? 100;
    player.equipment = loadout;

    const entity: EntityState = {
      id: player.id,
      type: prefab.entityType,
      position: cloneVec3(spawn),
      rotation: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      health: player.health,
      maxHealth: player.maxHealth,
      equipment: [...loadout],
      // The prefab's own `equipped` is a FALLBACK, not an override, for the
      // same reason as `loadout` above: it names a weapon in the generic kit,
      // and a class player whose equipment no longer contains it would be
      // announced as holding something they do not have. `loadout[0]` is the
      // class's own first weapon.
      activeWeaponId: loadout.includes(inventory?.equipped ?? '') ? (inventory?.equipped as string) : (loadout[0] ?? 'pistol'),
      isPlayerControlled: prefab.flags?.isPlayerControlled === true,
      IS_PLAYER_CONTROLLED: prefab.flags?.isPlayerControlled === true,
    };

    return { player, entity };
  }
}
