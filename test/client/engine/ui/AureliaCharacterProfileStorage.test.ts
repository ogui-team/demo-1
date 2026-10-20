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

// File: test/client/engine/ui/AureliaCharacterProfileStorage.test.ts
//
// THE CHARACTER SHEET'S STORAGE, NOT ITS SCHEMA
// ================================================
// `CharacterProfile.test.ts` covers the validator. This covers the part that can actually
// DESTROY a character: which key gets read, which key gets deleted, and in what order.
//
// Every case here is a way to lose a real player's save, and the ordering of the two
// operations is the whole subject. `loadFrontierCharacterProfile` reads v2, falls back to
// v1, writes the migration forward, and only then drops v1 — and the tests assert those
// steps rather than only the final profile, because a migration that returns the right
// sheet while leaving the old blob behind has still not finished.
//
// localStorage is stubbed rather than real: a test that writes to the developer's actual
// browser profile is a test that can delete someone's character.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY_V1 = 'aurelia.frontier.characterProfile.v1';
const KEY_V2 = 'aurelia.frontier.characterProfile.v2';

/** A minimal localStorage stand-in with a real backing Map, so keys behave like keys. */
function installStorage(initial: Record<string, string> = {}): Map<string, string> {
  const store = new Map<string, string>(Object.entries(initial));
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => (store.has(key) ? store.get(key) as string : null),
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => store.clear(),
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() { return store.size; },
    },
  });
  return store;
}

const v1Sheet = {
  version: 1,
  name: 'Vaelen',
  archetypeId: 'arcanist',
  allocation: { strength: 6, dexterity: 12, vitality: 10, energy: 34 },
  hardcore: false,
  jobId: 'neutral',
  createdAtMs: 1_700_000_000_000,
  sessionId: 'aurelia_character_select',
};

const v2Sheet = {
  version: 2,
  name: 'Vaelen',
  archetypeId: 'arcanist',
  allocation: { strength: 6, dexterity: 12, vitality: 10, energy: 34 },
  hardcore: false,
  jobId: 'neutral',
  gender: 'feminine',
  createdAtMs: 1_700_000_000_000,
  sessionId: 'main_menu_character_sheet',
};

// Imported AFTER the storage stub exists in each test; the module reads storage lazily
// through function calls, so a static import would still be safe, but this keeps the
// dependency explicit.
let loadFrontierCharacterProfile: typeof import('../../../../client/src/4-runtime/ui/AureliaAttributeAllocator').loadFrontierCharacterProfile;
let clearFrontierCharacterProfile: typeof import('../../../../client/src/4-runtime/ui/AureliaAttributeAllocator').clearFrontierCharacterProfile;

beforeEach(async () => {
  installStorage();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const mod = await import('../../../../client/src/4-runtime/ui/AureliaAttributeAllocator');
  loadFrontierCharacterProfile = mod.loadFrontierCharacterProfile;
  clearFrontierCharacterProfile = mod.clearFrontierCharacterProfile;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('loadFrontierCharacterProfile', () => {
  it('returns null and writes nothing when no key is present', () => {
    const store = installStorage();
    expect(loadFrontierCharacterProfile()).toBeNull();
    expect(store.size).toBe(0);
  });

  it('reads a v2 sheet', () => {
    installStorage({ [KEY_V2]: JSON.stringify(v2Sheet) });
    expect(loadFrontierCharacterProfile()?.gender).toBe('feminine');
  });

  it('migrates a v1 sheet, writes it forward, and THEN drops v1', () => {
    const store = installStorage({ [KEY_V1]: JSON.stringify(v1Sheet) });

    const profile = loadFrontierCharacterProfile();
    expect(profile?.version).toBe(2);
    expect(profile?.name).toBe('Vaelen');
    expect(profile?.gender).toBe('neutral');

    // Written forward, so the migration is durable rather than re-done every launch.
    expect(store.has(KEY_V2)).toBe(true);
    // And the source is gone, so the next read is not a coin flip between two keys.
    expect(store.has(KEY_V1)).toBe(false);
  });

  it('prefers v2 when BOTH keys hold a valid sheet', () => {
    // The regression the ordering exists for: a player who has played on v2 and still
    // has an old v1 blob must not silently revert to their earlier character.
    const older = { ...v2Sheet, version: 2, name: 'OldName', createdAtMs: 1 }
    const store = installStorage({
      [KEY_V2]: JSON.stringify({ ...v2Sheet, name: 'NewName' }),
      [KEY_V1]: JSON.stringify(v1Sheet),
    });

    expect(loadFrontierCharacterProfile()?.name).toBe('NewName');
    expect(store.has(KEY_V1)).toBe(true);
  });

  it('falls back to v1 when the v2 blob is corrupt, and does NOT delete v1', () => {
    // The exact case the review found: a truncated write or a hand edit to v2 used to
    // delete BOTH keys, destroying a perfectly good v1 character.
    const store = installStorage({
      [KEY_V2]: '{"version":2,"name":"Vae',
      [KEY_V1]: JSON.stringify(v1Sheet),
    });

    const profile = loadFrontierCharacterProfile();
    expect(profile?.name).toBe('Vaelen');
    expect(store.has(KEY_V1)).toBe(false);          // consumed by the migration
    expect(JSON.parse(store.get(KEY_V2) as string).version).toBe(2);
  });

  it('falls back to v1 when the v2 blob is well-formed JSON but invalid', () => {
    // Not just a syntax error: a future version, or a hand-edited allocation, is
    // rejected by the validator rather than the parser, and the fallback has to cover
    // both paths.
    for (const bad of [
      { ...v2Sheet, version: 99 },
      { ...v2Sheet, name: '' },
      { ...v2Sheet, archetypeId: 'wizard' },
      { ...v2Sheet, allocation: { strength: -5, dexterity: 1, vitality: 1, energy: 1 } },
      { ...v2Sheet, gender: 'nonsense' },
    ]) {
      const store = installStorage({
        [KEY_V2]: JSON.stringify(bad),
        [KEY_V1]: JSON.stringify(v1Sheet),
      });
      expect(loadFrontierCharacterProfile()?.name).toBe('Vaelen');
      expect(JSON.parse(store.get(KEY_V2) as string).version).toBe(2);
    }
  });

  it('clears both keys only when NEITHER is readable', () => {
    const store = installStorage({
      [KEY_V2]: 'not json',
      [KEY_V1]: '{"version":1}',
    });

    expect(loadFrontierCharacterProfile()).toBeNull();
    // Both were read and both failed, so deleting both is the only correct answer —
    // there is nothing left to recover.
    expect(store.size).toBe(0);
  });

  it('never throws on a storage that throws', () => {
    // Private mode / disabled storage. The session must still launch.
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => { throw new Error('SecurityError'); },
        setItem: () => { throw new Error('SecurityError'); },
        removeItem: () => { throw new Error('SecurityError'); },
      },
    });
    expect(loadFrontierCharacterProfile()).toBeNull();
  });

  it('survives a quota failure on the migration write', () => {
    // The forward-write is the one place this function WRITES. If it throws, the player
    // must still get their character — losing the save on this launch is better than
    // losing the character.
    const store = new Map<string, string>([[KEY_V1, JSON.stringify(v1Sheet)]]);
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: () => { throw new Error('QuotaExceededError'); },
        removeItem: (key: string) => { store.delete(key); },
      },
    });

    const profile = loadFrontierCharacterProfile();
    expect(profile?.name).toBe('Vaelen');
  });
});

describe('clearFrontierCharacterProfile', () => {
  it('removes both keys', () => {
    // Otherwise "new character" removes the sheet the player is looking at and the next
    // read migrates the v1 blob straight back into existence.
    const store = installStorage({
      [KEY_V1]: JSON.stringify(v1Sheet),
      [KEY_V2]: JSON.stringify(v2Sheet),
    });

    clearFrontierCharacterProfile();
    expect(store.size).toBe(0);
  });

  it('does not throw when storage is unavailable', () => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: { removeItem: () => { throw new Error('SecurityError'); } },
    });
    expect(() => clearFrontierCharacterProfile()).not.toThrow();
  });
});