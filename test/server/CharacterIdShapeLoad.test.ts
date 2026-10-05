/**
 * A `characterId` this server never minted must not be able to fail a join.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * `characterCodec.parse` accepted any non-empty string as a `characterId`, while
 * `assertCharacterIdShape` THROWS on anything not matching `/^chr_[0-9a-f]{32}$/`.
 * The two disagreed about what an id is, and the disagreement only fired on the
 * read path:
 *
 *   load  → parse          accepts `chr_legacy` (any non-empty string)
 *   join  → markPlayed     → findById → assertCharacterIdShape → THROWS
 *
 * `markPlayed` is called from the WebSocket message dispatch, which wraps only
 * `JSON.parse`. So the throw escaped as an **uncaught exception from a socket
 * listener** rather than a rejected join — and because it fires on the player's
 * first join after a restart, the symptom is a permanent per-player lockout
 * over a file this server itself wrote. Nothing else reports it: no store
 * invariant, no response frame, and the character still loads, so the record
 * looks healthy right up until it is used.
 *
 * WHY BOTH HALVES ARE TESTED
 * -------------------------
 * Closing this needs two changes in different places, and each alone leaves a
 * gap. Validating only in `parse` fixes the load path but leaves `markPlayed`
 * one caller away from throwing again on any future id source. Making only
 * `markPlayed` non-throwing hides the bad record instead of reporting it, and
 * the file keeps a character its owner can never join. So: `parse` rejects AND
 * says so, and `markPlayed` returns `false` rather than throwing.
 */

import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileCharacterStore, InMemoryCharacterStore } from '../../server/src/auth/character-store';
import { FRONTIER_ARCHETYPES } from '@shared/contracts';

const VANGUARD_BASE = FRONTIER_ARCHETYPES.vanguard.baseAllocation;

function sheet(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Aurelia',
    archetypeId: 'vanguard',
    allocation: { ...VANGUARD_BASE },
    ...overrides,
  };
}

function tempRecordFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'character-id-shape-'));
  return path.join(dir, name);
}

/** A well-formed, server-issued id. */
const VALID_ID = `chr_${'a'.repeat(32)}`;

/** Write a records file directly, bypassing `createOrFetch`, as a crash would leave it. */
function writeRecords(file: string, records: Array<Record<string, unknown>>): void {
  fs.writeFileSync(file, JSON.stringify(records, null, 2), 'utf-8');
}

describe('a characterId this server never minted', () => {
  it('is rejected at load rather than admitted and thrown on later', () => {
    const file = tempRecordFile('characters.json');
    writeRecords(file, [
      {
        characterId: 'chr_legacy',
        ownerUserId: 'usr_abc',
        name: 'Legacy',
        archetypeId: 'vanguard',
        allocation: { ...VANGUARD_BASE },
        createdAt: 1,
        updatedAt: 1,
      },
    ]);

    const store = new FileCharacterStore(file);
    // The load itself must not throw, and the owner must come back empty-handed
    // rather than holding a record that can never be read back.
    expect(() => store.findByOwner('usr_abc')).not.toThrow();
    expect(store.findByOwner('usr_abc')).toBeNull();
  });

  it('says which record it dropped, instead of failing quietly', () => {
    // A dropped character is a player who has lost their sheet. Silently emptying
    // the file is the failure mode `playedAt`'s migration comment in this file
    // warns about by name, so the rejection is logged.
    const file = tempRecordFile('characters.json');
    writeRecords(file, [
      {
        characterId: 'chr_legacy',
        ownerUserId: 'usr_abc',
        name: 'Legacy',
        archetypeId: 'vanguard',
        allocation: { ...VANGUARD_BASE },
        createdAt: 1,
        updatedAt: 1,
      },
    ]);

    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = new FileCharacterStore(file);
      // Hydration is LAZY — `ensureHydrated` runs on first read, not in the constructor — so
      // without this the codec never runs and the assertion below would pass vacuously.
      store.findByOwner('usr_abc');
      expect(spy).toHaveBeenCalled();
      expect(String(spy.mock.calls[0]?.[0] ?? '')).toContain('chr_legacy');
    } finally {
      spy.mockRestore();
    }
  });

  it('cannot fail a join through markPlayed, whatever id it is handed', () => {
    // The property that matters at the call site. `markPlayed` is bookkeeping on
    // the join path; a join must not fail because of a timestamp write.
    const store = new InMemoryCharacterStore();
    for (const badId of ['chr_legacy', '', 'usr_abc', '../../escape', 'A'.repeat(64)]) {
      expect(() => store.markPlayed(badId), `markPlayed threw on ${JSON.stringify(badId)}`).not.toThrow();
      expect(store.markPlayed(badId)).toBe(false);
    }
  });

  it('still marks a real character played, so the fix is not a blanket no-op', () => {
    // The case that must stay clean. If `markPlayed` returned `false` for
    // everything the guard would pass while the feature silently stopped working.
    const store = new InMemoryCharacterStore();
    const { character } = store.createOrFetch('usr_abc', sheet());

    expect(character.characterId).toMatch(/^chr_[0-9a-f]{32}$/);
    expect(store.markPlayed(character.characterId)).toBe(true);
    expect(store.findById(character.characterId)?.playedAt).not.toBeNull();
    // Idempotent: a second call is a no-op, not a second write.
    expect(store.markPlayed(character.characterId)).toBe(false);
    expect(VALID_ID).toMatch(/^chr_[0-9a-f]{32}$/);
  });

  it('round-trips a valid record through the file unchanged', () => {
    // Guards against over-tightening the load filter into "reject anything",
    // which would delete every real character on the next save.
    const file = tempRecordFile('characters.json');
    const first = new FileCharacterStore(file);
    const { character } = first.createOrFetch('usr_abc', sheet());

    const reloaded = new FileCharacterStore(file);
    expect(reloaded.findByOwner('usr_abc')?.characterId).toBe(character.characterId);
  });
});
