// File: server/src/auth/character-store.ts
//
// THE SERVER OWNS THE CHARACTER
// ==============================
// A character sheet used to live in `localStorage` and travel to the server on every join as
// `frontierArchetypeId` + `allocation`. The server re-derived the STATS from its own copy of
// the shared table and ignored the client's numbers — so the cheat was closed — but three
// things were still true, and all three are wrong for a permanent world:
//
//   1. It was PER-BROWSER. The same account had a different character on another machine, and
//      a second player on the same machine could claim the first one's name.
//   2. The server stored NO character. Restart the process and every sheet was simply gone,
//      along with the `usr_` id it was filed under — so even a durable identity had nothing
//      durable to point at.
//   3. `hardcore`, `jobId` and `gender` never reached the server AT ALL, because the join
//      payload had no field for them. The server could not have displayed or enforced any of
//      them, and nothing was failing about that.
//
// So the sheet moves here. `POST /characters` create-or-fetches it, bound to the auth identity,
// and the join payload carries a `characterId` instead of the sheet itself.
//
// WHAT IS AND IS NOT TRUSTED
// --------------------------
// The VALUES are taken from the request, once, and validated by `resolveAuthoritativeCharacter`
// — which is the same function that used to run per-join, so the validation rules are
// unchanged. What changes is WHERE the sheet lives afterwards.
//
//   · FIRST WRITE WINS. `createOrFetch` never overwrites. That is the property that makes this
//     an authority rather than a suggestion: a client that could re-POST a better sheet would
//     be a respec endpoint, and respec has rules (a recruiter NPC, a cost, a cooldown) that do
//     not exist yet. Until they do, one character per identity, chosen once.
//   · THE STATS ARE NEVER STORED. Only point totals. `resolveAuthoritativeCharacter` derives
//     them on every read from the shared table, so a hand-edited data file cannot hand somebody
//     12 000 HP — and neither can a stale one, when the derivation table is retuned.
//   · A GUESTS CHARACTER IS FILED UNDER THE GUEST ID, which is the server's own
//     `guest_<ip|ua>` fingerprint. So guests keep continuity across reconnects exactly as
//     their inventory does, without a guest being able to name themselves `usr_…`.
//
// WHY THE ID IS A SERVER-MINTED STRING AND NOT THE USER ID
// --------------------------------------------------------
// They are equal today, and they must not be assumed to stay equal. One account owning several
// characters is the obvious next feature, and if `characterId === userId` that feature has no
// representation to migrate into. Keeping them separate costs one field and keeps that door open.

import { randomUUID } from 'node:crypto';
import {
  FRONTIER_ARCHETYPES,
  resolveAuthoritativeCharacter,
  sanitizeCharacterGender,
  sanitizeFrontierJobId,
  type CharacterGender,
  type FrontierArchetypeId,
  type FrontierAttributeAllocation,
  type FrontierJobId,
  deriveFrontierStats,
} from '@shared/contracts';
import { loadRecords, resolveRecordFile, saveRecords, type RecordFileCodec } from './record-store';

/** What one point of an allocation becomes, as computed by the shared table. */
export type FrontierDerivedStats = ReturnType<typeof deriveFrontierStats>;

/** A character as the SERVER holds it. */
export interface CharacterRecord {
  readonly characterId: string;
  /** The identity that owns it. `usr_…` or `guest_…`; never a client-supplied string. */
  readonly ownerUserId: string;
  readonly name: string;
  readonly archetypeId: FrontierArchetypeId;
  /** POINT TOTALS. Never derived stats — those are recomputed on every read. */
  readonly allocation: Readonly<FrontierAttributeAllocation>;
  readonly hardcore: boolean;
  readonly jobId: FrontierJobId;
  readonly gender: CharacterGender;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** The character as it goes over the wire, with the derived stats attached. */
export interface CharacterSnapshot extends CharacterRecord {
  /**
   * Derived HERE, on every read, from the shared table and the stored point totals.
   *
   * Never persisted and never accepted from a client — that is the whole reason the store keeps
   * an allocation instead of a stat block. See the header.
   */
  readonly stats: FrontierDerivedStats;
}

export class CharacterValidationError extends Error {
  constructor(readonly field: string, message: string) {
    super(message);
    this.name = 'CharacterValidationError';
  }
}

const CHARACTER_NAME_MAX_LENGTH = 24;

/**
 * Coerce one untrusted object into a character REQUEST, or throw naming the field that failed.
 *
 * The archetypes halves go through `resolveAuthoritativeCharacter` rather than through the
 * individual sanitizers, and that is the point: it is the function the server already trusted
 * per-join, so a sheet accepted here is accepted on exactly the terms it would have been
 * accepted on before. Re-implementing the rules "more strictly, for a new endpoint" is how two
 * different answers to "is this a legal sheet" come to exist.
 *
 * `name` is checked for LENGTH and CONTROL CHARACTERS only. It is a display string that goes
 * into a scoreboard, so it must not be empty and must not be able to smuggle markup or a
 * terminal escape — but it is not a filename and not an authority input, so an aggressive
 * character-class allow-list would reject names people legitimately want.
 */
function parseCharacterRequest(
  raw: unknown,
): Omit<CharacterRecord, 'characterId' | 'ownerUserId' | 'createdAt' | 'updatedAt'> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new CharacterValidationError('body', 'A character must be a JSON object.');
  }
  const body = raw as Record<string, unknown>;

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length === 0) {
    throw new CharacterValidationError('name', 'A character needs a name.');
  }
  if (name.length > CHARACTER_NAME_MAX_LENGTH) {
    throw new CharacterValidationError('name', `A character name may be at most ${CHARACTER_NAME_MAX_LENGTH} characters.`);
  }
  // Control characters and the two Unicode line/paragraph separators. A name is a display
  // string that reaches a scoreboard and a log, so a newline in it is a log-forging primitive
  // and a name that is entirely invisible is a support ticket. Deliberately NOT a
  // character-class allow-list: the set of legitimate names is international, and rejecting a
  // name a player chose over a letter range is a worse failure than accepting a diacritic.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(name)) {
    throw new CharacterValidationError('name', 'A character name may not contain control characters.');
  }

  const character = resolveAuthoritativeCharacter({
    archetypeId: body.archetypeId,
    allocation: body.allocation,
  });
  if (!character) {
    // Both halves are named, because "invalid character" with no field is the least useful
    // error this endpoint can produce: the caller cannot tell a typo'd class from an
    // over-budget allocation, and those have completely different fixes.
    throw new CharacterValidationError(
      'archetypeId/allocation',
      'archetypeId must be a known class and allocation must be a point total inside the budget.',
    );
  }

  // The allocation the server stores is the one `resolveAuthoritativeCharacter` RETURNED, not
  // the one that arrived. They are equal today because the sanitizer builds a fresh four-key
  // object; they are not equal the day someone adds a field to the request and forgets it here,
  // and then the extra would ride along into storage unexamined. Copying the returned value is
  // the shape that cannot drift.
  return {
    name,
    archetypeId: character.archetypeId,
    allocation: { ...character.allocation },
    // `hardcore` is a boolean FLAG, so anything that is not exactly `true` is `false`. Defaulting
    // a truthy non-boolean to true would let `"hardcore": "no"` produce a permadeath character,
    // which is the one field where guessing wrong is unrecoverable.
    hardcore: body.hardcore === true,
    jobId: sanitizeFrontierJobId(body.jobId),
    gender: sanitizeCharacterGender(body.gender),
  };
}

const characterCodec: RecordFileCodec<CharacterRecord> = {
  onInvalid: () => {
    // Counted and reported by `loadRecords`.
  },
  parse: (raw): CharacterRecord | null => {
    if (typeof raw !== 'object' || raw === null) return null;
    const value = raw as Record<string, unknown>;
    if (typeof value.characterId !== 'string' || value.characterId.length === 0) return null;
    if (typeof value.ownerUserId !== 'string' || value.ownerUserId.length === 0) return null;
    if (typeof value.name !== 'string' || value.name.length === 0) return null;

    // Same authority check as the write path, on the way IN from disk. A file that fails it is
    // not "a character with a weird allocation" — it is a record this server would refuse to
    // create, and loading it would put an unvalidatable sheet back into the store.
    const character = resolveAuthoritativeCharacter({
      archetypeId: value.archetypeId,
      allocation: value.allocation,
    });
    if (!character) return null;

    const createdAt = value.createdAt;
    const updatedAt = value.updatedAt;
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null;
    if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;

    return {
      characterId: value.characterId,
      ownerUserId: value.ownerUserId,
      name: value.name,
      archetypeId: character.archetypeId,
      allocation: { ...character.allocation },
      hardcore: value.hardcore === true,
      jobId: sanitizeFrontierJobId(value.jobId),
      gender: sanitizeCharacterGender(value.gender),
      createdAt,
      updatedAt,
    };
  },
};

/**
 * The one place a `characterId` becomes a FILENAME.
 *
 * Ids are minted here and are `chr_<32 hex>`, but the path is still built through
 * `resolveRecordFile`, because a store that concatenates a caller-influenced string into a path
 * is the exact defect `player-id.ts` was rewritten to remove. `assertCharacterIdShape` below
 * makes that unreachable, and the assertion is the reason this function is safe rather than the
 * fact that the ids are nice.
 */
const CHARACTER_ID_SHAPE = /^chr_[0-9a-f]{32}$/;

function assertCharacterIdShape(characterId: string): string {
  if (!CHARACTER_ID_SHAPE.test(characterId)) {
    throw new CharacterValidationError('characterId', `Not a character id this server issued: ${characterId}`);
  }
  return characterId;
}

export class InMemoryCharacterStore {
  private readonly byCharacterId = new Map<string, CharacterRecord>();
  private readonly byOwner = new Map<string, string>();

  findById(characterId: string): CharacterRecord | null {
    return this.byCharacterId.get(assertCharacterIdShape(characterId)) ?? null;
  }

  findByOwner(ownerUserId: string): CharacterRecord | null {
    const characterId = this.byOwner.get(ownerUserId);
    return characterId ? (this.byCharacterId.get(characterId) ?? null) : null;
  }

  put(record: CharacterRecord): CharacterRecord {
    this.byCharacterId.set(record.characterId, record);
    // First write wins, and this is where it is enforced. `createOrFetch` is the only writer,
    // and it returns the existing record before reaching here — so `put` existing an id would
    // mean a second writer appeared, which is the thing to notice.
    this.byOwner.set(record.ownerUserId, record.characterId);
    return record;
  }

  /**
   * The character a join should use, and what to make of the id the client claimed.
   *
   * A METHOD rather than a free function over the singleton, which is a correction rather than
   * a style choice: the free-function version read through the module-level `characterStore`, so
   * a test that created its own store and asserted ownership was silently asserting against an
   * EMPTY one — the lookup returned null, the assertions that only compared names passed
   * vacuously, and the suite was green while proving nothing. Binding the receiver is what makes
   * the test able to mean what it says.
   *
   * THE CLIENT'S `characterId` HAS NO POWER HERE, and that is the design, not an oversight. It
   * is READ, COMPARED, and REPORTED — and the answer is always whatever this identity owns.
   * The obvious implementation, `this.findById(msg.characterId)`, would let any player send any
   * other player's id and spawn wearing their sheet: their name, their spent points, and their
   * `hardcore` flag. The id is a string on a socket, so it is exactly as forgeable as the
   * `playerId` this codebase already had to stop trusting — and the same fix applies.
   *
   * So the lookup key is the identity the handshake resolved, never the payload. A client that
   * sends the RIGHT id and one that sends a wrong or absent one get the same character, which is
   * the only outcome in which a client cannot improve its own situation by editing a message.
   *
   * `claimedIdMatched` is diagnostics, not behaviour. It is the difference between "the join
   * carried no id, because the client has not called `POST /characters` yet" and "the join
   * carried someone else's id", and only the second is a client that deserves a bug report.
   */
  characterForJoin(ownerUserId: string, claimedCharacterId: unknown): {
    character: CharacterRecord | null;
    claimedIdMatched: boolean;
  } {
    const character = this.findByOwner(ownerUserId);
    if (!character) {
      return { character: null, claimedIdMatched: false };
    }
    const claimed = typeof claimedCharacterId === 'string' ? claimedCharacterId : null;
    return { character, claimedIdMatched: claimed === null || claimed === character.characterId };
  }

  count(): number {
    return this.byCharacterId.size;
  }

  all(): CharacterRecord[] {
    return [...this.byCharacterId.values()];
  }

  clear(): void {
    this.byCharacterId.clear();
    this.byOwner.clear();
  }

  /**
   * Create this identity's character, or hand back the one it already has.
   *
   * `created` is in the return because the caller genuinely needs to distinguish the two: the
   * client uses it to decide whether to open the creation screen or adopt what came back, and a
   * player who is quietly handed a default character instead of the one they designed is the
   * "two sheets, one character" failure the previous session documented.
   *
   * THE REQUEST IS IGNORED WHEN A CHARACTER ALREADY EXISTS. Not merged, not validated-then-
   * discarded, not logged as a warning about the caller — ignored. A rejected re-spec would
   * need a user-facing message and a rule for when it is allowed, and inventing either here
   * would ship a respec endpoint by accident.
   */
  createOrFetch(ownerUserId: string, request: unknown, now: number = Date.now()): {
    character: CharacterRecord;
    created: boolean;
  } {
    const existing = this.findByOwner(ownerUserId);
    if (existing) {
      return { character: existing, created: false };
    }

    const parsed = parseCharacterRequest(request);
    const characterId = `chr_${randomUUID().replace(/-/g, '')}`;
    const record: CharacterRecord = {
      characterId,
      ownerUserId,
      ...parsed,
      createdAt: now,
      updatedAt: now,
    };
    this.put(record);
    return { character: record, created: true };
  }
}

/**
 * A record plus its derived stats.
 *
 * DERIVED ON EVERY CALL, never cached and never stored. That is deliberate and it is the reason
 * the store keeps point totals: retuning a coefficient in `frontier-archetypes.ts` changes what
 * every existing character IS, on the next read, with no migration and no chance of the stored
 * copy disagreeing with the table that defines it. A store that cached stats would need an
 * invalidation story, and "the table changed" is not an event anything can currently observe.
 */
export function toCharacterSnapshot(record: CharacterRecord): CharacterSnapshot {
  return {
    ...record,
    stats: deriveFrontierStats(FRONTIER_ARCHETYPES[record.archetypeId], record.allocation),
  };
}

const CHARACTER_FILE = 'characters.json';

/**
 * A character store whose characters outlive the process.
 *
 * Lazy hydration for the reason `DataPaths` gives: probing the filesystem as an import side
 * effect makes a module unimportable under any test that mocks `fs`. The singleton below is
 * therefore constructed eagerly but touches nothing until the first lookup, which is also what
 * lets a test point a second store at a temp file without fighting module state.
 */
export class FileCharacterStore extends InMemoryCharacterStore {
  private hydrated = false;

  constructor(private readonly file: string = resolveCharacterFile()) {
    super();
  }

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;

    const { records } = loadRecords(this.file, characterCodec, 'CharacterStore');
    for (const record of records) {
      super.put(record);
    }
    if (records.length > 0) {
      console.log(`[CharacterStore] Restored ${records.length} character(s) from ${this.file}`);
    }
  }

  private persist(): void {
    saveRecords(this.file, this.all(), 'CharacterStore');
  }

  override findById(characterId: string): CharacterRecord | null {
    this.ensureHydrated();
    return super.findById(characterId);
  }

  override findByOwner(ownerUserId: string): CharacterRecord | null {
    this.ensureHydrated();
    return super.findByOwner(ownerUserId);
  }

  override createOrFetch(ownerUserId: string, request: unknown, now?: number): {
    character: CharacterRecord;
    created: boolean;
  } {
    this.ensureHydrated();
    const result = super.createOrFetch(ownerUserId, request, now);
    // Only a creation is a change worth writing. A fetch is a read, and making a read rewrite
    // the file would mean every join touched the disk — and, worse, that the write count would
    // no longer distinguish "a character was made" from "somebody looked".
    if (result.created) {
      this.persist();
    }
    return result;
  }

  resetHydrationForTests(): void {
    this.hydrated = false;
  }
}

export function resolveCharacterFile(): string {
  return resolveRecordFile('characters.json');
}

export const characterStore = new FileCharacterStore();
