import { describe, expect, it } from 'vitest';
import {
  ALL_DUNGEON_PORTALS,
  AURELIA_DUNGEON_PORTALS,
  FOREST_ARENA_RETURN_PORTAL,
  HUB_TEST_PORTAL,
  MMO_HETZNER_STARTER_PROFILE,
  SUNWELL_CATACOMBS_RETURN_PORTAL,
  SUNWELL_DUNGEON_PORTAL,
  SUNWELL_X,
  SUNWELL_Z,
  findDungeonPortalById,
  getDungeonPortalsForMap,
  isNearDungeonPortal,
} from '@shared/contracts';

describe('Dungeon portals (explicit MMO topology)', () => {
  it('defines a test dungeon portal near the Sunwell centre, outside auto-trigger ranges', () => {
    expect(SUNWELL_DUNGEON_PORTAL.id).toBe('portal_sunwell_catacombs_test');
    expect(SUNWELL_DUNGEON_PORTAL.topology).toBe('separate_instance_via_portal');
    expect(SUNWELL_DUNGEON_PORTAL.instanceKind).toBe('instanced_dungeon');
    expect(SUNWELL_DUNGEON_PORTAL.maxPlayers).toBe(5);

    // Authored against the Sunwell SETTLEMENT, not the player start — W1.1
    // moved the start to the Crownspire square, and the portal stays a short
    // walk from Sunwell's centre where the road from the hub arrives.
    const dx = SUNWELL_DUNGEON_PORTAL.x - SUNWELL_X;
    const dz = SUNWELL_DUNGEON_PORTAL.z - SUNWELL_Z;
    const distance = Math.hypot(dx, dz);
    // Must be reachable on foot but outside vendor auto-open (9m) and the NPC ring (14.1m from the centre).
    expect(distance).toBeGreaterThan(14.5);
    expect(distance).toBeLessThan(40);
    expect(isNearDungeonPortal(SUNWELL_DUNGEON_PORTAL.x, SUNWELL_DUNGEON_PORTAL.z)).toBe(true);
  });

  it('registers the portal in the shared portal table', () => {
    expect(AURELIA_DUNGEON_PORTALS.length).toBeGreaterThan(0);
    expect(findDungeonPortalById(SUNWELL_DUNGEON_PORTAL.id)).toEqual(SUNWELL_DUNGEON_PORTAL);
    expect(findDungeonPortalById('missing_portal')).toBeNull();
  });

  it('defines an explicit return portal inside Sunwell Catacombs back to the persistent overworld', () => {
    expect(SUNWELL_CATACOMBS_RETURN_PORTAL.id).toBe('portal_sunwell_catacombs_return');
    expect(SUNWELL_CATACOMBS_RETURN_PORTAL.sourceMap).toBe('sunwell_catacombs');
    expect(SUNWELL_CATACOMBS_RETURN_PORTAL.targetKind).toBe('persistent_overworld');
    expect(SUNWELL_CATACOMBS_RETURN_PORTAL.targetMap).toBe('aurelia_frontier');
    expect(SUNWELL_CATACOMBS_RETURN_PORTAL.topology).toBe('return_to_persistent_overworld');
    expect(isNearDungeonPortal(SUNWELL_CATACOMBS_RETURN_PORTAL.x, SUNWELL_CATACOMBS_RETURN_PORTAL.z, SUNWELL_CATACOMBS_RETURN_PORTAL)).toBe(true);
    expect(findDungeonPortalById(SUNWELL_CATACOMBS_RETURN_PORTAL.id)).toEqual(SUNWELL_CATACOMBS_RETURN_PORTAL);
    expect(AURELIA_DUNGEON_PORTALS.some((portal) => portal.id === SUNWELL_CATACOMBS_RETURN_PORTAL.id)).toBe(false);
    expect(ALL_DUNGEON_PORTALS.some((portal) => portal.id === SUNWELL_CATACOMBS_RETURN_PORTAL.id)).toBe(true);
  });

  it('documents the Hetzner starter MMO profile explicitly', () => {
    expect(MMO_HETZNER_STARTER_PROFILE.targetConcurrentOverworldPlayers).toBe(16);
    expect(MMO_HETZNER_STARTER_PROFILE.topology).toBe('persistent_overworld_plus_instanced_dungeons');
    expect(MMO_HETZNER_STARTER_PROFILE.transitionModel).toBe('portal_to_separate_room_session');
  });

  it('puts a test portal within walking distance of the hub spawn', () => {
    // The Sunwell portal is ~210 m from the Aurelia spawn — right for the real
    // overworld, unusable for a quick playtest. The test portal is a few metres
    // away and points at a real map (forest_arena) with collision and spawns.
    const distance = Math.hypot(HUB_TEST_PORTAL.x - 0, HUB_TEST_PORTAL.z - 58);
    expect(distance).toBeLessThanOrEqual(10);
    expect(HUB_TEST_PORTAL.dungeonId).toBe('forest_arena');
    expect(HUB_TEST_PORTAL.topology).toBe('separate_instance_via_portal');
    expect(findDungeonPortalById(HUB_TEST_PORTAL.id)).toEqual(HUB_TEST_PORTAL);
  });

  it('resolves entry portals in the hub/overworld and return portals in a dungeon', () => {
    const overworld = getDungeonPortalsForMap('aurelia_hub');
    expect(overworld.some((portal) => portal.id === HUB_TEST_PORTAL.id)).toBe(true);
    expect(overworld.some((portal) => portal.id === SUNWELL_DUNGEON_PORTAL.id)).toBe(true);
    expect(overworld.some((portal) => portal.id === SUNWELL_CATACOMBS_RETURN_PORTAL.id)).toBe(false);

    const dungeon = getDungeonPortalsForMap('sunwell_catacombs');
    expect(dungeon.map((portal) => portal.id)).toEqual([SUNWELL_CATACOMBS_RETURN_PORTAL.id]);
  });

  it('gives the forest arena a return portal to the persistent hub', () => {
    const portals = getDungeonPortalsForMap('forest_arena');
    expect(portals.map((portal) => portal.id)).toEqual([FOREST_ARENA_RETURN_PORTAL.id]);
    expect(FOREST_ARENA_RETURN_PORTAL.sourceMap).toBe('forest_arena');
    expect(FOREST_ARENA_RETURN_PORTAL.topology).toBe('return_to_persistent_overworld');
    expect(FOREST_ARENA_RETURN_PORTAL.targetMap).toBe('aurelia_frontier');
    expect(findDungeonPortalById(FOREST_ARENA_RETURN_PORTAL.id)).toEqual(FOREST_ARENA_RETURN_PORTAL);
  });
});
