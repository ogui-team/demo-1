import { describe, expect, it } from 'vitest';
import { AURELIA_NPCS, getAureliaNpc, SUNWELL_X, SUNWELL_Z } from '@shared/contracts';
import { FRONTIER_QUESTS, FRONTIER_DAILY, FRONTIER_ISLAND_PROBE, CASTLE_KING_QUESTS } from '@shared/contracts';

/** Every quest definition the frontier offers, flattened. */
const ALL_QUESTS = [
  ...FRONTIER_QUESTS,
  ...FRONTIER_DAILY,
  ...FRONTIER_ISLAND_PROBE,
  ...CASTLE_KING_QUESTS,
];

/** Collect every npc id a quest touches: its giver and each visit objective's target. */
function questNpcIds(quests: readonly { readonly giverNpcId: string; readonly objectives: readonly { readonly kind: string; readonly npcId?: string }[] }[]): string[] {
  const ids: string[] = [];
  for (const q of quests) {
    ids.push(q.giverNpcId);
    for (const obj of q.objectives) {
      if (obj.kind === 'visit' && obj.npcId) ids.push(obj.npcId);
    }
  }
  return ids;
}

describe('M6 quest-NPC consistency', () => {
  it('every quest giver NPC exists in AURELIA_NPCS', () => {
    const missing = ALL_QUESTS.filter((q) => !getAureliaNpc(q.giverNpcId));
    expect(missing).toEqual([]);
  });

  it('every visit objective target NPC exists in AURELIA_NPCS', () => {
    const missing: string[] = [];
    for (const q of ALL_QUESTS) {
      for (const obj of q.objectives) {
        if (obj.kind === 'visit' && obj.npcId && !getAureliaNpc(obj.npcId)) {
          missing.push(`${q.id}->${obj.npcId}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('the king stands at Castle Gate, far from Sunwell spawn', () => {
    const king = getAureliaNpc('npc_castle_king')!;
    const dx = king.x - SUNWELL_X;
    const dz = king.z - SUNWELL_Z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    expect(dist).toBeGreaterThan(100);
  });

  it('the castle guard stands at the citadel gates', () => {
    const guard = getAureliaNpc('npc_castle_guard')!;
    expect(guard.x).toBe(0);
    expect(guard.z).toBe(44);
  });

  it('the sunwell merchant is outside the spawn auto-trigger radius', () => {
    const merchant = getAureliaNpc('npc_sunwell_merchant')!;
    const dx = merchant.x - SUNWELL_X;
    const dz = merchant.z - SUNWELL_Z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    expect(dist).toBeGreaterThan(9);
  });
});
