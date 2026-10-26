import { describe, expect, it } from 'vitest';
import {
  CHARACTER_APPEARANCE_PATHS,
  CHARACTER_ARCHETYPE_APPEARANCE_PATHS,
  CHARACTER_ARCHETYPE_SILHOUETTE,
  applyCharacterArchetypeSilhouette,
  type CharacterAppearanceSink,
} from '@engine/gameplay/systems/frontier/FrontierContracts';
import type { FrontierArchetypeId } from '@shared/contracts';

describe('M7 archetype silhouettes', () => {
  const sink = new Map<string, unknown>();
  const makeProfile = (archetypeId: FrontierArchetypeId) => ({ archetypeId });

  it('has a silhouette for every archetype', () => {
    const ids: FrontierArchetypeId[] = ['vanguard', 'ranger', 'arcanist', 'graveborn'];
    for (const id of ids) {
      expect(CHARACTER_ARCHETYPE_SILHOUETTE[id]).toBeDefined();
    }
  });

  it('covers exactly the four archetypes, no more and no less', () => {
    expect(Object.keys(CHARACTER_ARCHETYPE_SILHOUETTE).sort()).toEqual([
      'arcanist',
      'graveborn',
      'ranger',
      'vanguard',
    ]);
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

  it('graveborn wears a bone circlet', () => {
    expect(CHARACTER_ARCHETYPE_SILHOUETTE.graveborn.headwear).toBe('model_head_bone_circlet');
  });

  it('every silhouette names exactly one frontal tell', () => {
    for (const id of ['vanguard', 'ranger', 'arcanist', 'graveborn'] as const) {
      const sil = CHARACTER_ARCHETYPE_SILHOUETTE[id];
      const keys = Object.keys(sil);
      expect(keys).toHaveLength(1);
      expect(['headwear', 'face', 'hair']).toContain(keys[0]);
      const value = (sil as Record<string, unknown>)[keys[0]];
      expect(typeof value).toBe('string');
      expect(String(value)).toMatch(/^model_head_/);
    }
  });

  it('the four archetypes use four distinct frontal tells', () => {
    const values = (['vanguard', 'ranger', 'arcanist', 'graveborn'] as const).map((id) => {
      const sil = CHARACTER_ARCHETYPE_SILHOUETTE[id];
      return Object.values(sil)[0];
    });
    expect(new Set(values).size).toBe(values.length);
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

  it('merges onto both documented appearance paths', () => {
    const local = new Map<string, unknown>();
    const store: CharacterAppearanceSink = {
      get: (p) => local.get(p),
      set: (p, v) => { local.set(p, v); },
    };
    applyCharacterArchetypeSilhouette(store, makeProfile('vanguard'));
    for (const path of CHARACTER_APPEARANCE_PATHS) {
      const value = local.get(path) as Record<string, unknown>;
      expect(value).toBeDefined();
      expect(value.face).toBe('model_head_rogue_bandana');
    }
  });

  it('writes to caller-supplied paths instead of the defaults', () => {
    const local = new Map<string, unknown>();
    const store: CharacterAppearanceSink = {
      get: (p) => local.get(p),
      set: (p, v) => { local.set(p, v); },
    };
    applyCharacterArchetypeSilhouette(store, makeProfile('arcanist'), ['custom.path']);
    expect((local.get('custom.path') as Record<string, unknown>).hair).toBe('model_head_mage_long_hair');
    expect(local.has('player.local.appearance')).toBe(false);
  });

  it('coerces a non-object current value to an empty base', () => {
    for (const current of [42, null, [1, 2], 'stale']) {
      const local = new Map<string, unknown>([['player.local.appearance', current]]);
      const store: CharacterAppearanceSink = {
        get: (p) => local.get(p),
        set: (p, v) => { local.set(p, v); },
      };
      applyCharacterArchetypeSilhouette(store, makeProfile('ranger'));
      const result = local.get('player.local.appearance') as Record<string, unknown>;
      expect(result.headwear).toBe('model_head_ranger_dreadlock_iroke');
      expect(Object.keys(result)).toEqual(['headwear']);
    }
  });

  it('works when sink.set returns void', () => {
    const local = new Map<string, unknown>();
    const store: CharacterAppearanceSink = {
      get: (p) => local.get(p),
      set: (p, v) => { local.set(p, v); },
    };
    expect(() => applyCharacterArchetypeSilhouette(store, makeProfile('vanguard'))).not.toThrow();
    expect((local.get('player.local.appearance') as Record<string, unknown>).face).toBe('model_head_rogue_bandana');
  });

  it('unknown archetype is a no-op', () => {
    const before = new Map(sink);
    applyCharacterArchetypeSilhouette(
      { get: (p) => sink.get(p), set: () => false },
      { archetypeId: 'no_such_archetype' } as unknown as { archetypeId: FrontierArchetypeId },
    );
    expect(sink).toEqual(before);
  });

  it('does not call set for an unknown archetype', () => {
    let calls = 0;
    applyCharacterArchetypeSilhouette(
      { get: () => undefined, set: () => { calls += 1; } },
      { archetypeId: 'no_such_archetype' } as unknown as { archetypeId: FrontierArchetypeId },
    );
    expect(calls).toBe(0);
  });
});

describe('M7 silhouette path contract', () => {
  it('archetype paths are the same as the gender paths', () => {
    expect(CHARACTER_ARCHETYPE_APPEARANCE_PATHS).toBe(CHARACTER_APPEARANCE_PATHS);
  });

  it('documents both appearance paths', () => {
    expect(CHARACTER_APPEARANCE_PATHS).toEqual(['lobby.localPlayer.appearance', 'player.local.appearance']);
  });
});
