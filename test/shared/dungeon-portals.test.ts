import { describe, expect, it } from 'vitest';
import {
  AURELIA_DUNGEON_PORTALS,
  AURELIA_STARTING_SPAWN,
  MMO_HETZNER_STARTER_PROFILE,
  SUNWELL_DUNGEON_PORTAL,
  findDungeonPortalById,
  isNearDungeonPortal,
} from '@shared/contracts';

describe('Dungeon portals (explicit MMO topology)', () => {
  it('defines a test dungeon portal near Sunwell spawn, outside auto-trigger ranges', () => {
    expect(SUNWELL_DUNGEON_PORTAL.id).toBe('portal_sunwell_catacombs_test');
    expect(SUNWELL_DUNGEON_PORTAL.topology).toBe('separate_instance_via_portal');
    expect(SUNWELL_DUNGEON_PORTAL.instanceKind).toBe('instanced_dungeon');
    expect(SUNWELL_DUNGEON_PORTAL.maxPlayers).toBe(5);

    const dx = SUNWELL_DUNGEON_PORTAL.x - AURELIA_STARTING_SPAWN.x;
    const dz = SUNWELL_DUNGEON_PORTAL.z - AURELIA_STARTING_SPAWN.z;
    const distance = Math.hypot(dx, dz);
    // Must be reachable on foot but outside vendor auto-open (9m) and NPC ring (14.1m from center).
    expect(distance).toBeGreaterThan(14.5);
    expect(distance).toBeLessThan(40);
    expect(isNearDungeonPortal(SUNWELL_DUNGEON_PORTAL.x, SUNWELL_DUNGEON_PORTAL.z)).toBe(true);
  });

  it('registers the portal in the shared portal table', () => {
    expect(AURELIA_DUNGEON_PORTALS.length).toBeGreaterThan(0);
    expect(findDungeonPortalById(SUNWELL_DUNGEON_PORTAL.id)).toEqual(SUNWELL_DUNGEON_PORTAL);
    expect(findDungeonPortalById('missing_portal')).toBeNull();
  });

  it('documents the Hetzner starter MMO profile explicitly', () => {
    expect(MMO_HETZNER_STARTER_PROFILE.targetConcurrentOverworldPlayers).toBe(16);
    expect(MMO_HETZNER_STARTER_PROFILE.topology).toBe('persistent_overworld_plus_instanced_dungeons');
    expect(MMO_HETZNER_STARTER_PROFILE.transitionModel).toBe('portal_to_separate_room_session');
  });
});
