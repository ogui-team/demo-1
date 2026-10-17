import { describe, expect, it } from 'vitest';
import { AURELIA_NPCS, getAureliaNpc, findAureliaNpcsAt, isInsideNpcRange } from '@shared/contracts';

describe('Aurelia NPCs (M6: castle NPCs, world waypoints)', () => {
  it('has the castle king and the two Sunwell NPCs', () => {
    const ids = AURELIA_NPCS.map((n) => n.id);
    expect(ids).toContain('npc_castle_king');
    expect(ids).toContain('npc_sunwell_bounty_board');
    expect(ids).toContain('npc_sunwell_smith');
  });

  it('every NPC has a positive interact range', () => {
    for (const npc of AURELIA_NPCS) {
      expect(npc.interactRange).toBeGreaterThan(0);
    }
  });

  it('getAureliaNpc returns the right NPC by id', () => {
    expect(getAureliaNpc('npc_castle_king')?.label).toBe('King Aldric');
    expect(getAureliaNpc('npc_sunwell_smith')?.label).toBe('Sunwell Smith');
    expect(getAureliaNpc('no_such_npc')).toBeNull();
  });

  it('isInsideNpcRange uses the NPCs own range', () => {
    const king = getAureliaNpc('npc_castle_king')!;
    expect(isInsideNpcRange(king, king.x, king.z)).toBe(true);
    expect(isInsideNpcRange(king, king.x + king.interactRange + 1, king.z)).toBe(false);
  });

  it('findAureliaNpcsAt returns all NPCs in range', () => {
    const king = getAureliaNpc('npc_castle_king')!;
    const found = findAureliaNpcsAt(king.x, king.z);
    expect(found.some((n) => n.id === 'npc_castle_king')).toBe(true);
  });

  it('the two Sunwell NPC rings do not overlap', () => {
    const board = getAureliaNpc('npc_sunwell_bounty_board')!;
    const smith = getAureliaNpc('npc_sunwell_smith')!;
    const dx = board.x - smith.x;
    const dz = board.z - smith.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    expect(dist).toBeGreaterThan(board.interactRange + smith.interactRange);
  });

  it('the king is far enough from spawn to require a walk', () => {
    const king = getAureliaNpc('npc_castle_king')!;
    const dx = king.x - 178;
    const dz = king.z - 128;
    const dist = Math.sqrt(dx * dx + dz * dz);
    expect(dist).toBeGreaterThan(100);
  });
});
