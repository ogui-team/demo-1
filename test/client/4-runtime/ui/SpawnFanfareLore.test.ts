// File: test/client/4-runtime/ui/SpawnFanfareLore.test.ts
import { describe, expect, it } from 'vitest';
import type { CharacterGender, FrontierArchetypeId } from '@shared/contracts';
import { selectLore } from '@engine/ui/spawnFanfareLore';

type Profile = { archetypeId: FrontierArchetypeId | null; gender: CharacterGender; hardcore: boolean };

function profile(archetypeId: FrontierArchetypeId | null = null, gender: CharacterGender = 'neutral'): Profile {
  return { archetypeId, gender, hardcore: false };
}

describe('selectLore', () => {
  it('returns the default when there is no profile', () => {
    const text = selectLore(null);
    expect(text).toBe('Sunwell Meadow waits at the edge of the known world, and the Crownspire Citadel stands beyond it. Whatever brought you to the frontier, the road is yours now. Walk it.');
  });

  it('returns the default for an unknown archetype', () => {
    expect(selectLore(profile('not_a_real_archetype' as FrontierArchetypeId))).not.toHaveLength(0);
  });

  it('picks the vanguard paragraph', () => {
    const text = selectLore(profile('vanguard'));
    expect(text).toContain('Vanguard');
    expect(text).toContain('hold the line');
  });

  it('picks the arcanist paragraph', () => {
    const text = selectLore(profile('arcanist'));
    expect(text).toContain('arcane');
    expect(text).toContain('fire in your hands');
  });

  it('picks the graveborn paragraph', () => {
    const text = selectLore(profile('graveborn'));
    expect(text).toContain('Death');
    expect(text).toContain('buried');
  });

  it('picks the ranger paragraph', () => {
    const text = selectLore(profile('ranger'));
    expect(text).toContain('frontier belongs to those who can read it');
  });

  it('is deterministic for the same sheet', () => {
    const p = profile('arcanist', 'feminine');
    expect(selectLore(p)).toBe(selectLore(p));
  });

  it('never returns empty', () => {
    for (const archetype of ['vanguard', 'ranger', 'arcanist', 'graveborn'] as const) {
      for (const gender of ['masculine', 'feminine', 'neutral', 'undead'] as const) {
        const text = selectLore(profile(archetype, gender));
        expect(typeof text).toBe('string');
        expect(text.length).toBeGreaterThan(0);
      }
    }
  });
});
