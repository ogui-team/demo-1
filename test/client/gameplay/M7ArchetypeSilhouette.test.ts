import { describe, expect, it } from 'vitest';
import { CHARACTER_ARCHETYPE_SILHOUETTE, applyCharacterArchetypeSilhouette } from '@engine/gameplay/systems/frontier/FrontierContracts';
import type { FrontierArchetypeId } from '@shared/contracts';

describe('M7 archetype silhouettes', () => {
  const sink = new Map<string, unknown>();
  const makeProfile = (archetypeId: FrontierArchetypeId) => ({ archetypeId });

  it('has a silhouette for every archetype', () => {
    const ids: FrontierArchetypeId[] = ['vanguard', 'ranger', 'arcanist'];
    for (const id of ids) {
      expect(CHARACTER_ARCHETYPE_SILHOUETTE[id]).toBeDefined();
    }
  });

  it('vanguard wears a rogue bandana on the face', () => {
    expect(CHARACTER_ARCHETYPE_SILHOUETTE.vanguard.face).toBe('model_head_rogue_bandana');
  });

  it('ranger wears a dreadlock-iroke on the head', () => {
    expect(CHARACTER_ARCHETYPE_SILHOUETTE.ranger.headwear).toBe('model_head_ranger_dreadlock_iroke');
  });

  it('arcanist has mage long hair', () => {
    expect(CHARACTER_ARCHETYPE_SILHOUETTE.arcanist.hair).toBe('model_head_mage_long_hair');
  });

  it('applies the silhouette to every path without wiping prior state', () => {
    sink.set('player.local.appearance', { color: 0xff0000, scaleX: 1 });
    applyCharacterArchetypeSilhouette(
      { get: (p) => sink.get(p), set: (p, v) => { sink.set(p, v); return true; } },
      makeProfile('ranger'),
    );
    const result = sink.get('player.local.appearance') as Record<string, unknown>;
    expect(result.color).toBe(0xff0000);
    expect(result.scaleX).toBe(1);
    expect(result.headwear).toBe('model_head_ranger_dreadlock_iroke');
  });

  it('unknown archetype is a no-op', () => {
    const before = new Map(sink);
    applyCharacterArchetypeSilhouette(
      { get: (p) => sink.get(p), set: () => false },
      { archetypeId: 'no_such_archetype' } as unknown as { archetypeId: FrontierArchetypeId },
    );
    expect(sink).toEqual(before);
  });
});
