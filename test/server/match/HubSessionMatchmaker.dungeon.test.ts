import { describe, expect, it } from 'vitest';
import { HubSessionMatchmaker } from '../../../server/src/match/HubSessionMatchmaker';
import { MMO_HETZNER_STARTER_PROFILE, SUNWELL_DUNGEON_PORTAL } from '@shared/contracts';

describe('HubSessionMatchmaker dungeon/MMO integration (explicit)', () => {
  it('allocates a separate dungeon instance for the Sunwell test portal', () => {
    const mm = new HubSessionMatchmaker({ maxPlayersPerHub: MMO_HETZNER_STARTER_PROFILE.targetConcurrentOverworldPlayers });
    const allocation = mm.allocateDungeonInstance({
      portalId: SUNWELL_DUNGEON_PORTAL.id,
      dungeonId: SUNWELL_DUNGEON_PORTAL.dungeonId,
      maxPlayers: SUNWELL_DUNGEON_PORTAL.maxPlayers,
      worldSeed: 0xa17e11a,
    });

    expect(allocation.ok).toBe(true);
    expect(allocation.portalId).toBe(SUNWELL_DUNGEON_PORTAL.id);
    expect(allocation.dungeonId).toBe('sunwell_catacombs');
    expect(allocation.topology).toBe('separate_instance_via_portal');
    expect(allocation.maxPlayers).toBe(5);
    expect(allocation.seed).toBe(0xa17e11a);
    expect(allocation.roomId).toBe(allocation.instanceId);

    const room = mm.getRoom(allocation.roomId);
    expect(room?.type).toBe('dungeon');
    expect(room?.config.isDungeonInstance).toBe(true);
    expect(room?.config.maxPlayers).toBe(5);
  });

  it('keeps hub sharding policy explicit for a 16-player Hetzner starter overworld', () => {
    const mm = new HubSessionMatchmaker({ maxPlayersPerHub: 16 });
    for (let i = 0; i < 16; i++) mm.joinRoom(`p${i}`, `c${i}`);
    expect(mm.getStats().totalPlayersInHubs).toBe(16);

    const overflow = mm.joinRoom('p16', 'c16');
    expect(overflow.success).toBe(true);
    expect(mm.roomCount).toBe(2); // second hub/shard created for overflow
  });
});
