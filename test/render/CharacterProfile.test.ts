// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

// File: test/render/CharacterProfile.test.ts
//
// THE CHARACTER SHEET'S SAVE FORMAT
// =================================
// localStorage is user-editable, so every function in here treats its input as hostile.
// That makes these cases less about "does the happy path work" — which the character
// screen's own tests cover by driving real clicks — and more about what a hand-edited or
// out-of-date save does.
//
// The two that matter most:
//
//   · a v1 sheet MIGRATES instead of being discarded. A player who spent their fifteen
//     points before the gender field existed has a real character, and throwing it away
//     over a cosmetic value they never had would be an absurd trade.
//   · a garbage gender COERCES instead of rejecting the whole sheet, and lands on
//     `neutral` — which is the silhouette the avatar already draws, so nothing visibly
//     changes. A hand-edited `"gender": "yes"` must not make the character vanish.

import { describe, expect, it } from 'vitest';

import {
  AVATAR_SCALE_XZ_MAX,
  AVATAR_SCALE_Y_MAX,
} from '../../client/src/2-systems/gameplay/game/AvatarBuilder';
import {
  CHARACTER_GENDER_SILHOUETTE,
  CHARACTER_GENDERS,
  createDefaultCharacterProfile,
  readStoredCharacterProfile,
  sanitizeCharacterGender,
  type CharacterGender,
  type ICharacterProfile,
} from '../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts';

/** A v1 payload, as it would be found under the pre-gender storage key. */
function v1Sheet(): Record<string, unknown> {
  return {
    version: 1,
    name: 'Vaelen',
    archetypeId: 'arcanist',
    allocation: { strength: 6, dexterity: 12, vitality: 10, energy: 34 },
    hardcore: false,
    jobId: 'neutral',
    createdAtMs: 1_700_000_000_000,
    sessionId: 'aurelia_character_select',
  };
}

/** A valid v2 payload, with the given overrides applied. */
function v2Sheet(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    name: 'Vaelen',
    archetypeId: 'arcanist',
    allocation: { strength: 6, dexterity: 12, vitality: 10, energy: 34 },
    hardcore: false,
    jobId: 'neutral',
    gender: 'feminine',
    createdAtMs: 1_700_000_000_000,
    sessionId: 'main_menu_character_sheet',
    ...overrides,
  };
}

describe('sanitizeCharacterGender', () => {
  it('passes through every declared gender', () => {
    for (const gender of CHARACTER_GENDERS) {
      expect(sanitizeCharacterGender(gender)).toBe(gender);
    }
  });

  it('coerces everything else to neutral, including absent and wrong-typed values', () => {
    // One case for all of them because they are all the same behaviour, and because a
    // `switch` that quietly falls through to `undefined` would produce a string no
    // silhouette lookup matches.
    for (const value of [undefined, null, '', 'yes', 'Masculine', 1, {}, [], true]) {
      expect(sanitizeCharacterGender(value)).toBe('neutral');
    }
  });

  it('is case-sensitive, unlike the frontier archetype sanitizer', () => {
    // Deliberate. `sanitizeFrontierArchetypeId` accepts a label because labels are what
    // players read and type; gender is written by a three-button picker and read off a
    // wire, so a second spelling rule would be one more thing to keep in sync.
    expect(sanitizeCharacterGender('Masculine')).toBe('neutral');
  });
});

describe('readStoredCharacterProfile', () => {
  it('migrates a v1 sheet, keeping everything the player chose', () => {
    const migrated = readStoredCharacterProfile(v1Sheet());
    expect(migrated).not.toBeNull();
    expect(migrated?.version).toBe(2);
    expect(migrated?.name).toBe('Vaelen');
    expect(migrated?.archetypeId).toBe('arcanist');
    expect(migrated?.allocation).toEqual({ strength: 6, dexterity: 12, vitality: 10, energy: 34 });
    expect(migrated?.hardcore).toBe(false);
    // The one field that changed, defaulted to the value that changes nothing on screen.
    expect(migrated?.gender).toBe('neutral');
  });

  it('does not alias the migrated allocation, so a later edit cannot mutate the source', () => {
    const source = v1Sheet();
    const migrated = readStoredCharacterProfile(source);
    const allocation = migrated?.allocation as Record<string, number>;
    allocation.energy = 999;
    expect((source.allocation as Record<string, number>).energy).toBe(34);
  });

  it('reads a v2 sheet unchanged', () => {
    const profile = readStoredCharacterProfile(v2Sheet());
    expect(profile?.gender).toBe('feminine');
    expect(profile?.name).toBe('Vaelen');
  });

  it('repairs a hand-edited gender instead of discarding the character', () => {
    const profile = readStoredCharacterProfile(v2Sheet({ gender: 'not-a-gender' }));
    expect(profile).not.toBeNull();
    expect(profile?.gender).toBe('neutral');
    expect(profile?.name).toBe('Vaelen');
  });

  it('rejects a sheet from a future version rather than guessing at it', () => {
    // Guessing is how a v3 field would be silently dropped and then written back as v2,
    // which loses the player's data on the next save.
    expect(readStoredCharacterProfile(v2Sheet({ version: 3 }))).toBeNull();
  });

  it('rejects every invalid core field, on both versions', () => {
    const corruptions: Record<string, unknown>[] = [
      { name: '' },
      { name: 'x'.repeat(25) },
      { name: 42 },
      { archetypeId: 'wizard' },
      { archetypeId: 'WARLOCK' },
      { hardcore: 'yes' },
      { jobId: 'monk' },
      { jobId: 7 },
      { createdAtMs: 'yesterday' },
      { createdAtMs: Number.NaN },
      { sessionId: '' },
      { sessionId: 3 },
      { allocation: null },
      { allocation: { strength: 1, dexterity: 1, vitality: 1 } },
      { allocation: { strength: -1, dexterity: 1, vitality: 1, energy: 1 } },
      { allocation: { strength: 1, dexterity: 1, vitality: 1, energy: Number.POSITIVE_INFINITY } },
    ];
    for (const corruption of corruptions) {
      expect(readStoredCharacterProfile(v2Sheet(corruption))).toBeNull();
      // v1 too: the two readers share one validator on purpose, and this is the test that
      // says so. A corruption the migration path accepts but the current path rejects
      // would mean the two could drift.
      expect(readStoredCharacterProfile({ ...v1Sheet(), ...corruption })).toBeNull();
    }
  });

  it('rejects non-objects', () => {
    for (const value of [null, undefined, 0, '', 'profile', [], true]) {
      expect(readStoredCharacterProfile(value)).toBeNull();
    }
  });
});

describe('round-tripping a freshly created sheet', () => {
  it('comes back out of storage identical, so a created character is a kept character', () => {
    // The replacement for the strict `isCharacterProfile` guard. Equality rather than a
    // boolean, because "valid" is not the property that matters — the sheet has to survive
    // the trip with every field intact, and a validator that only said `true` would pass
    // a reader that quietly dropped one.
    const sheet: ICharacterProfile = createDefaultCharacterProfile('vanguard', false, 1, 'test');
    expect(readStoredCharacterProfile(JSON.parse(JSON.stringify(sheet)))).toEqual(sheet);
  });
});

describe('CHARACTER_GENDER_SILHOUETTE', () => {
  it('covers every declared gender', () => {
    for (const gender of CHARACTER_GENDERS) {
      expect(CHARACTER_GENDER_SILHOUETTE[gender]).toBeDefined();
    }
  });

  it('is inside the avatar builder clamps, so a gender can never produce an invalid body', () => {
    // These numbers are written straight into `AvatarAppearance.scaleX`/`scaleY`. The
    // clamps live in `AvatarBuilder`, so a value outside them is not "a bit too wide" —
    // it is a body the builder will correct or collapse, and the gender silently stops
    // meaning anything.
    for (const gender of CHARACTER_GENDERS) {
      const { scaleX, scaleY } = CHARACTER_GENDER_SILHOUETTE[gender];
      expect(scaleX).toBeGreaterThan(0);
      expect(scaleX).toBeLessThanOrEqual(AVATAR_SCALE_XZ_MAX);
      expect(scaleY).toBeGreaterThan(0);
      expect(scaleY).toBeLessThanOrEqual(AVATAR_SCALE_Y_MAX);
    }
  });

  it('gives neutral a 1:1 body, which is what the builder draws with no override', () => {
    // The migration target, so it has to be a no-op on screen. If `DEFAULT_APPEARANCE`
    // ever stops being 1:1 this constant has to move with it.
    expect(CHARACTER_GENDER_SILHOUETTE.neutral).toEqual({ scaleX: 1, scaleY: 1 });
  });

  it('gives the three genders three distinguishable bodies', () => {
    const widths = CHARACTER_GENDERS.map((g: CharacterGender) => CHARACTER_GENDER_SILHOUETTE[g].scaleX);
    expect(new Set(widths).size).toBe(CHARACTER_GENDERS.length);
  });
});

describe('createDefaultCharacterProfile', () => {
  it('produces a sheet the validator accepts', () => {
    for (const archetypeId of ['vanguard', 'ranger', 'arcanist'] as const) {
      const sheet = createDefaultCharacterProfile(archetypeId, true, 42, 'test-session');
      expect(readStoredCharacterProfile(sheet)).toEqual(sheet);
      expect(sheet.archetypeId).toBe(archetypeId);
      expect(sheet.hardcore).toBe(true);
    }
  });

  it('starts every archetype with all fifteen points still unspent', () => {
    // The base allocation must be the archetype's alone. Adding the free points here
    // would make the sheet's own point budget unspent-but-applied, and the allocator
    // would then hand fifteen more out on top.
    const sheet = createDefaultCharacterProfile('ranger', false, 42, 'test-session');
    expect(sheet.allocation).toEqual({ strength: 8, dexterity: 22, vitality: 14, energy: 12 });
    const spent = sheet.allocation.strength + sheet.allocation.dexterity
      + sheet.allocation.vitality + sheet.allocation.energy;
    expect(spent).toBe(56);
  });

  it('coerces a nonsense gender argument instead of writing it', () => {
    const sheet = createDefaultCharacterProfile('ranger', false, 42, 's', 'nope' as CharacterGender);
    expect(sheet.gender).toBe('neutral');
  });

  it('round-trips through storage without loss', () => {
    const original = createDefaultCharacterProfile('arcanist', true, 7, 'round-trip');
    const restored = readStoredCharacterProfile(JSON.parse(JSON.stringify(original)));
    expect(restored).toEqual(original);
  });
});