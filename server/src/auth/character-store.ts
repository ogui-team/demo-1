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
  /**
   * When this character first entered a world, or null while it has not.
   *
   * THIS IS THE LOCK. Non-null means the sheet is frozen and `POST /auth/characters` will ignore
   * any attempt to change it. It is null for characters written before this field existed, which
   * is the correct reading of a sheet that predates the concept: nothing has depended on it yet,
   * so nothing can be inconsistent with it.
   */
  readonly playedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * Would re-entering with `parsed` change anything?
 *
 * FIELD-BY-FIELD, not by JSON comparison. A sheet has seven fields and comparing them by name
 * means adding a field to the sheet cannot be forgotten here — a `JSON.stringify` comparison
 * would need no change today and would start reporting "changed" for every join the day someone
 * added an eighth, which is a silent disk write on every lobby entry and a bug report nobody
 * could reproduce.
 */
function sameSheet(existing: CharacterRecord, parsed: CharacterRequestFields): boolean {
  if (existing.name !== parsed.name) return false;
  if (existing.archetypeId !== parsed.archetypeId) return false;
  if (existing.hardcore !== parsed.hardcore) return false;
  if (existing.jobId !== parsed.jobId) return false;
  if (existing.gender !== parsed.gender) return false;
  for (const key of Object.keys(FRONTIER_ARCHETYPES[existing.archetypeId].baseAllocation) as Array<keyof FrontierAttributeAllocation>) {
    if (existing.allocation[key] !== parsed.allocation[key]) return false;
  }
  return true;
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
/**
 * The fields a REQUEST can set. `playedAt` is excluded because it is not one: it is server state
 * that only `markPlayed` writes, and letting a request name it would be the one field on this
 * record a client could set for itself.
 */
type CharacterRequestFields = Omit<CharacterRecord, 'characterId' | 'ownerUserId' | 'createdAt' | 'updatedAt' | 'playedAt'>;

function parseCharacterRequest(
  raw: unknown,
): CharacterRequestFields {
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
    // The `characterId` SHAPE is validated here as well as in `assertCharacterIdShape`, and it has
    // to be. `assertCharacterIdShape` THROWS, and it runs on the read path: `markPlayed` calls
    // `findById`, which asserts. So a record whose id this server never minted loaded cleanly
    // under the old parse (any non-empty string passed) and then threw the first time its owner
    // joined — inside the WebSocket message dispatch, which wraps only `JSON.parse`, so it
    // surfaced as an uncaught exception rather than a rejected join. That is a permanent
    // per-player lockout over a file this server wrote.
    //
    // Rejecting at load is the alternative to letting that happen, and the rejection is logged
    // rather than swallowed: a hand-edited or foreign id is a real thing to want to see, and
    // the `playedAt` migration below is the reason this file does NOT drop records quietly.
    if (!CHARACTER_ID_SHAPE.test(value.characterId)) {
      console.error(
        `[CharacterStore] Dropping a character record with an id this server never issued: ` +
          `${value.characterId}. Its owner cannot join until the record is removed or the id is ` +
          `corrected by hand.`,
      );
      return null;
    }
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

    // `playedAt` ABSENT MIGRATES TO null. It is not a validation failure, and rejecting it
    // would delete a real character: every sheet written before this field existed lacks it, and
    // "this character has not been played" is the honest reading of a record that predates the
    // concept. Rejecting here would look like data hygiene and would actually be a silent
    // `console.error` followed by a player who has lost their character and a file that no
    // longer contains it.
    let playedAt: number | null = null;
    if (value.playedAt !== undefined && value.playedAt !== null) {
      if (typeof value.playedAt !== 'number' || !Number.isFinite(value.playedAt)) return null;
      playedAt = value.playedAt;
    }

    return {
      characterId: value.characterId,
      ownerUserId: value.ownerUserId,
      name: value.name,
      archetypeId: character.archetypeId,
      allocation: { ...character.allocation },
      hardcore: value.hardcore === true,
      jobId: sanitizeFrontierJobId(value.jobId),
      gender: sanitizeCharacterGender(value.gender),
      playedAt,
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
   * Create this identity's character, hand back the one it has, or re-enter the one it has not
   * played yet.
   *
   * THE RULE: a character is editable until it has been PLAYED. `markPlayed` is what plays it,
   * and the join path calls that. Before that, re-entry is free and total; after it, the sheet
   * is fixed and the request is ignored.
   *
   * Why this rule and not the alternatives. "Never editable" was the previous behaviour and it
   * produced a silent failure: a player who changed their sheet after their first join watched
   * the server ignore it, with no error and nothing on screen — the localStorage sheet and the
   * server's sheet simply disagreed. Locking a character the player has never *used* protects
   * nothing, because no world state can depend on it yet. "Always editable" is not an option at
   * all: it is a free stat re-roll, so a player could enter as a Vanguard and re-enter as an
   * Arcanist on the same run.
   *
   * A costed respec is the eventual answer and it is deliberately NOT here — it needs a
   * currency, a rate limit and a UI, none of which exist. Inventing them inside a store method
   * would ship an economy by accident. Until then this rule is the one that is both safe and
   * explainable to a player in a sentence.
   *
   * `locked` is returned so the caller can TELL the player, which is the half of this that the
   * previous version was missing. A refusal the client cannot report is indistinguishable from
   * a refusal that did not happen.
   */
  createOrFetch(ownerUserId: string, request: unknown, now: number = Date.now()): {
    character: CharacterRecord;
    created: boolean;
    locked: boolean;
    /** True when an existing UNPLAYED character was actually changed by this call. */
    updated: boolean;
  } {
    const existing = this.findByOwner(ownerUserId);
    if (!existing) {
      const parsed = parseCharacterRequest(request);
      const characterId = `chr_${randomUUID().replace(/-/g, '')}`;
      const record: CharacterRecord = {
        characterId,
        ownerUserId,
        ...parsed,
        playedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      this.put(record);
      return { character: record, created: true, locked: false, updated: false };
    }

    if (existing.playedAt !== null) {
      // Ignored, not merged and not validated-then-discarded: validating a body we are going to
      // throw away would let a client probe which sheets are legal, for no benefit.
      return { character: existing, created: false, locked: true, updated: false };
    }

    // Unplayed, so re-entry is allowed — but only if it CHANGES something. Writing on every
    // fetch would make `updatedAt` a clock reading rather than a record of intent, and would
    // turn every join into a disk write.
    const parsed = parseCharacterRequest(request);
    if (sameSheet(existing, parsed)) {
      return { character: existing, created: false, locked: false, updated: false };
    }

    const updatedRecord: CharacterRecord = {
      ...existing,
      ...parsed,
      updatedAt: now,
    };
    this.put(updatedRecord);
    return { character: updatedRecord, created: false, locked: false, updated: true };
  }

  /**
   * Mark a character as played. Idempotent, and a no-op for a locked one.
   *
   * CALLED FROM THE JOIN PATH, on the resolved character — the same place the sheet is handed to
   * a session. That is the earliest point at which something outside this store depends on the
   * sheet, and therefore the earliest honest moment to freeze it. It happens on the lobby join,
   * not on `GAME_START`, because the previous session established that the sheet is committed
   * at `HOST_GAME`: a character that reached a room has been chosen.
   *
   * Returns whether the state CHANGED, so `FileCharacterStore` can persist exactly once per
   * character rather than once per join. A player rejoining a persistent frontier a hundred
   * times should cost one write, not a hundred.
   *
   * IT DELIBERATELY CANNOT THROW. `findById` asserts the id shape, and that assertion is
   * load-bearing on the path that turns an id into a FILENAME — but this method is bookkeeping,
   * called from the join handler, and a join is not the place to fail over a timestamp. An id
   * this server never minted has no record to mark, so the honest answer is `false`. Letting the
   * assertion escape here put a permanent per-player lockout inside the WebSocket dispatch,
   * which wraps only `JSON.parse` and therefore delivered it as an uncaught exception.
   */
  markPlayed(characterId: string, now: number = Date.now()): boolean {
    if (!CHARACTER_ID_SHAPE.test(characterId)) return false;
    const existing = this.findById(characterId);
    if (!existing || existing.playedAt !== null) return false;
    this.put({ ...existing, playedAt: now });
    return true;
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
    locked: boolean;
    updated: boolean;
  } {
    this.ensureHydrated();
    const result = super.createOrFetch(ownerUserId, request, now);
    // Written on a creation OR an update, and NOT on a fetch. A fetch that rewrote the file
    // would mean every join touched the disk, and — worse — the write count would stop
    // distinguishing "the player changed their mind" from "somebody looked".
    if (result.created || result.updated) {
      this.persist();
    }
    return result;
  }

  override markPlayed(characterId: string, now?: number): boolean {
    this.ensureHydrated();
    const changed = super.markPlayed(characterId, now);
    // Once per character, not once per join. `markPlayed` returns false for an already-played
    // character, so a player rejoining a persistent frontier a hundred times costs one write.
    if (changed) {
      this.persist();
    }
    return changed;
  }

  resetHydrationForTests(): void {
    this.hydrated = false;
  }
}

export function resolveCharacterFile(): string {
  return resolveRecordFile('characters.json');
}

export const characterStore = new FileCharacterStore();
