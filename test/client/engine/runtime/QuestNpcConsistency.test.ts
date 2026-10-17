import { describe, expect, it } from 'vitest';
import { AURELIA_NPCS, getAureliaNpc } from '@shared/contracts';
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

  it('AURELIA_NPCS has no orphan entries without a quest', () => {
    const referenced = new Set(questNpcIds(ALL_QUESTS));
    const orphaned = AURELIA_NPCS.filter((n) => !referenced.has(n.id));
    expect(orphaned).toEqual([]);
  });

  it('the Skyclasp Warden stands at the Skyclasp Sunspire waypoint', () => {
    const warden = getAureliaNpc('skyclasp_warden')!;
    expect(warden.x).toBe(980);
    expect(warden.z).toBe(1180);
  });
});
