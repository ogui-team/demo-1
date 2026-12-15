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
  PROGRESSION_MAX_LEVEL,
  SKILL_NODES_BY_ID,
  attributePointsUnspent,
  canSpendSkillPoint,
  levelForXp,
  creditsForLevelUps,
  type CharacterGender,
  type FrontierArchetypeId,
  type FrontierAttributeAllocation,
  type FrontierJobId,
  type RaceId,
  type VocationId,
  deriveFrontierStats,
  resolveAuthoritativeCharacter,
  sanitizeCharacterGender,
  sanitizeFrontierJobId,
  sanitizeRaceId,
  sanitizeVocationId,
  VOCATION_SWITCH_COOLDOWN_MS,
  type QuestProgressRecord,
} from '@shared/contracts';
import { loadRecords, resolveRecordFile, saveRecords, type RecordFileCodec } from './record-store';
import { getAccountDatabase } from '../db/accountDatabase';
import type { SQLiteAccountDatabase } from '../db/SQLiteAccountDatabase';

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
   * Body type + RP calling (the two identity pillars added beside class).
   * REQUIRED on the record: the codec migrates absent values to the shared
   * defaults (`human_male`/`vagabond`), so every record in the store carries
   * real values and no reader needs an absent-case. Records written before
   * these fields existed load with defaults — migration, not rejection.
   */
  readonly raceId: RaceId;
  readonly vocationId: VocationId;
  /**
   * When the pillars were last switched through the spawn-NPC respec
   * (epoch ms). 0 = never switched (creation writes it once). The switch
   * endpoint refuses inside `VOCATION_SWITCH_COOLDOWN_MS` of this stamp;
   * character creation itself is exempt (it writes, never checks).
   */
  readonly vocationChangedAtMs: number;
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
  /**
   * PROGRESSION. Cumulative XP, derived level (mirrored from `levelForXp(exp)` — stored so the
   * list endpoint need not recompute, recomputed on every award so the two cannot drift),
   * spendable skill-credit balance, and spent ranks per skill node id.
   *
   * Skills are NOT part of the sheet `POST /characters` accepts: a sheet re-entry must never
   * wipe progression, so only the dedicated spend endpoint writes these. Absent on records
   * written before progression existed — the codec migrates to 0/1/0/{}.
   */
  readonly exp: number;
  readonly level: number;
  readonly skillCredits: number;
  readonly skills: Readonly<Record<string, number>>;
  /** Server-owned frontier quest progress; absent on legacy files means no progress. */
  readonly questProgress: readonly QuestProgressRecord[];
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
  if (existing.raceId !== parsed.raceId) return false;
  if (existing.vocationId !== parsed.vocationId) return false;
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
 *
 * Progression (`exp`, `level`, `skillCredits`, `skills`) is excluded for the same reason, one
 * field stricter: only the award and spend paths write those, and a sheet re-entry carrying
 * them would wipe earned progress with whatever the browser claims.
 */
type CharacterRequestFields = Omit<CharacterRecord, 'characterId' | 'ownerUserId' | 'createdAt' | 'updatedAt' | 'playedAt' | 'exp' | 'level' | 'skillCredits' | 'skills' | 'questProgress' | 'vocationChangedAtMs'>;

/**
 * The character a request claims to be about, or null.
 *
 * Shape-checked but NOT ownership-checked: callers verify `ownerUserId` themselves, because
 * only they know whose set to check against. A malformed id is null, not an error — it simply
 * names nothing, and the caller falls through to creation.
 */
function readNamedCharacterId(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const id = (raw as Record<string, unknown>).characterId;
  return typeof id === 'string' && CHARACTER_ID_SHAPE.test(id) ? id : null;
}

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
    raceId: sanitizeRaceId(body.raceId),
    vocationId: sanitizeVocationId(body.vocationId),
  };
}

/**
 * Progression fields off disk, migrated or rejected.
 *
 * Returns the four fields for the record spread, or throws `CharacterValidationError`
 * (via the null-return convention of the codec: callers treat null as "drop this record").
 * Absent → zero progress. Present-and-sane → taken. Present-and-insane → null (corruption,
 * same as a bad playedAt: repairing it would mint progress nobody earned).
 */
function readProgressionFields(value: Record<string, unknown>): {
  exp: number;
  level: number;
  skillCredits: number;
  skills: Record<string, number>;
} | null {
  const num = (raw: unknown, fallback: number): number | null => {
    if (raw === undefined) return fallback;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null;
    return Math.floor(raw);
  };
  const exp = num(value.exp, 0);
  const skillCredits = num(value.skillCredits, 0);
  if (exp === null || skillCredits === null) return null;
  // Level is DERIVED, not stored-trusted: a hand-edited file claiming level 100 with 0 XP
  // gets recomputed, so the stored value is at most a hint. Take it when sane, else derive.
  const rawLevel = num(value.level, 1);
  const level = rawLevel === null || rawLevel < 1 ? levelForXp(exp) : Math.min(rawLevel, PROGRESSION_MAX_LEVEL);
  let skills: Record<string, number> = {};
  if (value.skills !== undefined) {
    if (typeof value.skills !== 'object' || value.skills === null || Array.isArray(value.skills)) return null;
    skills = {};
    for (const [nodeId, ranks] of Object.entries(value.skills as Record<string, unknown>)) {
      const node = SKILL_NODES_BY_ID.get(nodeId);
      if (!node) continue;
      if (typeof ranks !== 'number' || !Number.isFinite(ranks)) return null;
      const clamped = Math.max(0, Math.min(node.maxRanks, Math.floor(ranks)));
      if (clamped > 0) skills[nodeId] = clamped;
    }
  }
  return { exp, level, skillCredits, skills };
}

function readQuestProgress(value: Record<string, unknown>): readonly QuestProgressRecord[] {
  const raw = value.questProgress;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    console.error('[CharacterStore] Ignoring malformed saved quest progress.');
    return [];
  }

  const records: QuestProgressRecord[] = [];
  const questIds = new Set<string>();
  let rejected = 0;
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      rejected += 1;
      continue;
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.questId !== 'string' || record.questId.length === 0 || questIds.has(record.questId)) {
      rejected += 1;
      continue;
    }
    if (record.state !== 'active' && record.state !== 'ready' && record.state !== 'claimed') {
      rejected += 1;
      continue;
    }
    if (!Array.isArray(record.counts)) {
      rejected += 1;
      continue;
    }
    const counts: number[] = [];
    let validCounts = true;
    for (const count of record.counts) {
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
        validCounts = false;
        break;
      }
      counts.push(count);
    }
    if (!validCounts
      || typeof record.dayIndex !== 'number' || !Number.isInteger(record.dayIndex)
      || typeof record.claimedOnDay !== 'number' || !Number.isInteger(record.claimedOnDay)) {
      rejected += 1;
      continue;
    }

    questIds.add(record.questId);
    records.push({
      questId: record.questId,
      state: record.state,
      counts,
      dayIndex: record.dayIndex,
      claimedOnDay: record.claimedOnDay,
    });
  }
  if (rejected > 0) {
    console.error(`[CharacterStore] Ignored ${rejected} malformed saved quest progress record(s).`);
  }
  return records;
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

    // PROGRESSION MIGRATION. Same rule as `playedAt` above: absent means "predates the
    // concept", and the honest reading is zero progress — not a validation failure. Present
    // but malformed is corruption, and (like a bad playedAt) rejects the record rather than
    // repairing it into something the player did not earn.
    const progression = readProgressionFields(value);
    if (!progression) return null;
    const questProgress = readQuestProgress(value);
    return {
      characterId: value.characterId,
      ownerUserId: value.ownerUserId,
      name: value.name,
      archetypeId: character.archetypeId,
      allocation: { ...character.allocation },
      hardcore: value.hardcore === true,
      jobId: sanitizeFrontierJobId(value.jobId),
      gender: sanitizeCharacterGender(value.gender),
      // Absent on every record written before the race/vocation pillars:
      // the sanitizers' defaults ARE the migration (same rule as playedAt).
      raceId: sanitizeRaceId(value.raceId),
      vocationId: sanitizeVocationId(value.vocationId),
      vocationChangedAtMs: typeof value.vocationChangedAtMs === 'number' && Number.isFinite(value.vocationChangedAtMs)
        ? Math.max(0, Math.floor(value.vocationChangedAtMs))
        : 0,
      playedAt,
      createdAt,
      updatedAt,
      ...progression,
      questProgress,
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
  /**
   * Every character id an identity owns, in creation order (oldest first).
   *
   * A SET, not a single id: one identity owns MANY characters. The single-character
   * era stored one id here; the set is the whole migration. `findByOwner` (singular)
   * survives as the join-path default — most recently updated wins — so old callers
   * keep working while the list endpoints use `listByOwner`.
   */
  private readonly byOwner = new Map<string, Set<string>>();
  /**
   * The character an identity last brought into a world, by owner id.
   *
   * Written by `markPlayed` (which runs on every join, on the SELECTED character), read by
   * progression awards (mob XP, quest XP). The session never carries a characterId, so without
   * this the award path could only guess "most recently updated" — wrong whenever the player
   * touched another sheet after joining. Last-played IS the character in the world.
   */
  private readonly lastPlayedByOwner = new Map<string, string | null>();

  findById(characterId: string): CharacterRecord | null {
    return this.byCharacterId.get(assertCharacterIdShape(characterId)) ?? null;
  }

  /**
   * Every character an identity owns, most recently updated first.
   *
   * ORDER IS THE CONTRACT: the first element is the join-path default and the screen's
   * pre-selection, so "most recently touched" is what a returning player expects to see.
   */
  listByOwner(ownerUserId: string): CharacterRecord[] {
    const ids = this.byOwner.get(ownerUserId);
    if (!ids) return [];
    const records: CharacterRecord[] = [];
    for (const id of ids) {
      const record = this.byCharacterId.get(id);
      if (record) records.push(record);
    }
    records.sort((a, b) => b.updatedAt - a.updatedAt);
    return records;
  }

  /**
   * The join-path default: most recently updated character, or null.
   *
   * Kept for the two socket handlers that do not (yet) carry a selection. New code
   * should call `characterForJoin`, which honours the client's claimed id after
   * verifying ownership.
   */
  findByOwner(ownerUserId: string): CharacterRecord | null {
    return this.listByOwner(ownerUserId)[0] ?? null;
  }

  put(record: CharacterRecord): CharacterRecord {
    this.byCharacterId.set(record.characterId, record);
    // ADDITIVE, never replacing: one identity owns many characters, so putting a second
    // character must not orphan the first. A re-put of the same id is an update, and the
    // set absorbs it — which is why ownership and identity are separate maps.
    let owned = this.byOwner.get(record.ownerUserId);
    if (!owned) {
      owned = new Set();
      this.byOwner.set(record.ownerUserId, owned);
    }
    owned.add(record.characterId);
    return record;
  }

  /**
   * Delete any character an identity owns. The character sheet is a player-owned
   * profile; its removal must also clear the identity's current-character pointer.
   * Returns true when something was actually removed.
   */
  deleteOwned(ownerUserId: string, characterId: string): boolean {
    if (!CHARACTER_ID_SHAPE.test(characterId)) return false;
    const owned = this.byOwner.get(ownerUserId);
    if (!owned || !owned.has(characterId)) return false;
    const record = this.byCharacterId.get(characterId);
    if (!record) return false;
    owned.delete(characterId);
    this.byCharacterId.delete(characterId);
    if (this.lastPlayedByOwner.get(ownerUserId) === characterId) {
      // Keep an explicit "no current character" marker. Falling back to a different
      // owned character here would award the deleted character's ongoing session to it.
      this.lastPlayedByOwner.set(ownerUserId, null);
    }
    if (owned.size === 0) this.byOwner.delete(ownerUserId);
    return true;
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
   * THE CLAIMED ID SELECTS, OWNERSHIP AUTHORISES. With one character per identity the id was
   * powerless on purpose; with many it has to choose, or selection cannot work. The rule is:
   * a claimed id this identity OWNS resolves to that character; anything else (absent, malformed,
   * somebody else's) falls back to the most recently updated one. A client can therefore never
   * improve its situation by editing the message — the best forgery buys is the default it would
   * have received anyway — which is the same property the single-character version had.
   *
   * So the lookup key is still never trusted blindly: the claim is READ, checked against the
   * owner's set, and only then honoured. `findById(msg.characterId)` without that check would
   * let any player spawn wearing any other player's sheet, and that has not changed.
   *
   * `claimedIdMatched` is diagnostics, not behaviour. It is the difference between "the join
   * carried no id, because the client has not called `POST /characters` yet" and "the join
   * carried someone else's id", and only the second is a client that deserves a bug report.
   */
  characterForJoin(ownerUserId: string, claimedCharacterId: unknown): {
    character: CharacterRecord | null;
    claimedIdMatched: boolean;
  } {
    const owned = this.listByOwner(ownerUserId);
    if (owned.length === 0) {
      return { character: null, claimedIdMatched: false };
    }
    const fallback = owned[0]!;
    const claimed = typeof claimedCharacterId === 'string' ? claimedCharacterId : null;
    if (claimed === null) {
      return { character: fallback, claimedIdMatched: true };
    }
    if (!CHARACTER_ID_SHAPE.test(claimed)) {
      return { character: fallback, claimedIdMatched: false };
    }
    const selected = this.byCharacterId.get(claimed) ?? null;
    if (!selected || selected.ownerUserId !== ownerUserId) {
      return { character: fallback, claimedIdMatched: false };
    }
    return { character: selected, claimedIdMatched: true };
  }

  count(): number {
    return this.byCharacterId.size;
  }

  all(): CharacterRecord[] {
    return [...this.byCharacterId.values()];
  }

  updateQuestProgress(
    characterId: string,
    questProgress: readonly QuestProgressRecord[],
    now: number = Date.now(),
  ): CharacterRecord | null {
    if (!CHARACTER_ID_SHAPE.test(characterId)) return null;
    const existing = this.byCharacterId.get(characterId);
    if (!existing) return null;
    const updated: CharacterRecord = {
      ...existing,
      questProgress: questProgress.map((record) => ({ ...record, counts: [...record.counts] })),
      updatedAt: now,
    };
    this.put(updated);
    return updated;
  }

  clear(): void {
    this.byCharacterId.clear();
    this.byOwner.clear();
    this.lastPlayedByOwner.clear();
  }

  /**
   * Create a character for this identity, hand back the one it names, or re-enter one it has
   * not played yet.
   *
   * THE REQUEST MAY NAME A CHARACTER (`characterId`). When it names one this identity owns,
   * that character is the target — updated if unplayed, returned locked if played. When it
   * names nothing, or a stranger's id, or garbage, a NEW character is created: the client
   * picks among its own by naming, and can never touch another identity's by doing so.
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
    const namedId = readNamedCharacterId(request);
    const named = namedId ? this.byCharacterId.get(namedId) ?? null : null;
    if (named && named.ownerUserId === ownerUserId) {
      if (named.playedAt !== null) {
        return { character: named, created: false, locked: true, updated: false };
      }
      const parsed = parseCharacterRequest(request);
      if (sameSheet(named, parsed)) {
        return { character: named, created: false, locked: false, updated: false };
      }
      const updatedRecord: CharacterRecord = { ...named, ...parsed, updatedAt: now };
      this.put(updatedRecord);
      return { character: updatedRecord, created: false, locked: false, updated: true };
    }

    // No name, a stranger's id, or garbage. Before minting, check whether this identity
    // already holds this EXACT sheet unplayed: the join path posts the browser copy on every
    // join, and without this check every join would mint a duplicate. An identical unplayed
    // sheet is the same intention, not a second character.
    const parsed = parseCharacterRequest(request);
    for (const owned of this.listByOwner(ownerUserId)) {
      if (owned.playedAt === null && sameSheet(owned, parsed)) {
        return { character: owned, created: false, locked: false, updated: false };
      }
    }
    const characterId = `chr_${randomUUID().replace(/-/g, '')}`;
    const record: CharacterRecord = {
      characterId,
      ownerUserId,
      ...parsed,
      // 0, NOT now: the cooldown gates SWITCHES, and creation is not a
      // switch. Stamping `now` here locked every new character out of the
      // calling post for 24 h — including its very first, intended choice.
      vocationChangedAtMs: 0,
      playedAt: null,
      createdAt: now,
      updatedAt: now,
      exp: 0,
      level: 1,
      skillCredits: 0,
      skills: {},
      questProgress: [],
    };
    this.put(record);
    return { character: record, created: true, locked: false, updated: false };
  }

  /**
   * The spawn-NPC respec: change race/vocation (and optionally faction) on a
   * PLAYED character — the one authorised hole in the playedAt lock, gated by
   * `VOCATION_SWITCH_COOLDOWN_MS` against the record's own stamp.
   *
   * Deliberately separate from `createOrFetch`: that path is the sheet POST
   * and must never rewrite a played character (the lock is what makes the
   * sheet trustworthy). This method takes already-sanitized values from its
   * caller (the session, which also checks NPC proximity), re-checks the
   * cooldown against the stored stamp, and stamps the change. A no-change
   * switch (same race+vocation+job) is reported as such, not stamped — a
   * retry must not burn the cooldown.
   */
  switchPillars(
    ownerUserId: string,
    characterId: string,
    next: { raceId: RaceId; vocationId: VocationId; jobId: FrontierJobId },
    now: number,
  ): { ok: true; character: CharacterRecord; changed: boolean } | { ok: false; reason: 'not-found' | 'cooldown' } {
    const existing = this.byCharacterId.get(characterId);
    if (!existing || existing.ownerUserId !== ownerUserId) return { ok: false, reason: 'not-found' };
    const changed = existing.raceId !== next.raceId || existing.vocationId !== next.vocationId || existing.jobId !== next.jobId;
    if (!changed) return { ok: true, character: existing, changed: false };
    if (now - existing.vocationChangedAtMs < VOCATION_SWITCH_COOLDOWN_MS) {
      return { ok: false, reason: 'cooldown' };
    }
    const updated: CharacterRecord = {
      ...existing,
      raceId: next.raceId,
      vocationId: next.vocationId,
      jobId: next.jobId,
      vocationChangedAtMs: now,
      updatedAt: now,
    };
    this.put(updated);
    return { ok: true, character: updated, changed: true };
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
    if (!existing) return false;
    // Every join, not just the first: a rejoin refreshes which character is in the world, and
    // the award path reads exactly this. Placed before the played-check so an already-played
    // character still becomes current on rejoin.
    this.lastPlayedByOwner.set(existing.ownerUserId, characterId);
    if (existing.playedAt !== null) return false;
    this.put({ ...existing, playedAt: now });
    return true;
  }

  /**
   * The character an identity currently has in a world, if any.
   *
   * Falls back to the most-recently-updated character when no join was ever recorded (tests,
   * legacy flows) — and to null when the identity owns nothing. The award path uses this so
   * XP lands on the played character rather than on whatever sheet was touched last.
   */
  findSessionCharacter(ownerUserId: string): CharacterRecord | null {
    if (this.lastPlayedByOwner.has(ownerUserId)) {
      const lastPlayed = this.lastPlayedByOwner.get(ownerUserId);
      if (!lastPlayed) return null;
      const record = this.byCharacterId.get(lastPlayed) ?? null;
      return record?.ownerUserId === ownerUserId ? record : null;
    }
    return this.findByOwner(ownerUserId);
  }

  /**
   * Award XP to a character, levelling it and granting skill credits.
   *
   * Returns the updated record, or null when the id is unknown. Level-ups grant
   * `creditsForLevelUps` (base + hoard bonus on the unspent balance) — the hoard mechanic
   * lives in shared-contracts, this method just applies it. `level` is recomputed from `exp`
   * every time, so the two fields cannot drift.
   */
  awardXp(characterId: string, amount: number, now: number = Date.now()): {
    character: CharacterRecord;
    levelsGained: number;
    creditsEarned: number;
  } | null {
    if (!CHARACTER_ID_SHAPE.test(characterId)) return null;
    if (!(amount > 0)) return null;
    const existing = this.findById(characterId);
    if (!existing) return null;
    const exp = existing.exp + Math.floor(amount);
    const level = levelForXp(exp);
    const levelsGained = Math.max(0, level - existing.level);
    const creditsEarned = creditsForLevelUps(existing.level, level, existing.skillCredits);
    const updated: CharacterRecord = {
      ...existing,
      exp,
      level,
      skillCredits: existing.skillCredits + creditsEarned,
      updatedAt: now,
    };
    this.put(updated);
    return { character: updated, levelsGained, creditsEarned };
  }

  /**
   * Spend one skill credit on a node rank for an owned character.
   *
   * Spending is NOT respec and is NOT gated on the played lock: the lock freezes the SHEET
   * (attributes), while skills are progression — a played character that could not spend
   * earned credits would accumulate a balance it can never use. Validation is shared with
   * the client's affordance check (`canSpendSkillPoint`), so a disabled button and a
   * rejected request always agree.
   *
   * Returns the updated record, or a reason string when refused. A refusal is data, not an
   * exception: the route maps it to a 200-with-reason so the client can display it.
   */
  spendSkillPoint(ownerUserId: string, characterId: string, nodeId: string, now: number = Date.now()): {
    character: CharacterRecord;
  } | { refused: string } {
    if (!CHARACTER_ID_SHAPE.test(characterId)) return { refused: 'Unknown character.' };
    const existing = this.findById(characterId);
    if (!existing || existing.ownerUserId !== ownerUserId) return { refused: 'Unknown character.' };
    const node = SKILL_NODES_BY_ID.get(nodeId);
    if (!node) return { refused: 'Unknown skill.' };
    const currentRanks = existing.skills[nodeId] ?? 0;
    const reason = canSpendSkillPoint(node, currentRanks, existing.level, existing.skillCredits, existing.skills);
    if (reason) return { refused: reason };
    const updated: CharacterRecord = {
      ...existing,
      skills: { ...existing.skills, [nodeId]: currentRanks + 1 },
      skillCredits: existing.skillCredits - node.costPerRank,
      updatedAt: now,
    };
    this.put(updated);
    return { character: updated };
  }

  /**
   * Spend one EARNED attribute point on a primary (Diablo-2 style: STR/DEX/VIT/ENE).
   *
   * Same family as `spendSkillPoint` and for the same reason: spending is not
   * respec and is not gated on the played lock — the lock freezes the CREATE
   * sheet against a stale browser re-post, while this is progression. The
   * budget is STATELESS: `attributePointsUnspent(archetypeId, allocation, level)`
   * reads exactly the two stored fields, so there is no balance to drift, and
   * `awardXp` granting levels implicitly grows it.
   *
   * The stat is checked against an exact set, not `stat in allocation` — a
   * prototype key like `toString` would pass `in` and produce
   * `allocation.toString += 1`, a no-op read as success. Membership is also the
   * allocation's own row type, unknown names refused with a reason like any
   * other failure.
   *
   * Returns the updated record, or a reason string when refused (same
   * 200-with-reason contract as the skill route).
   */
  spendAttributePoint(
    ownerUserId: string,
    characterId: string,
    stat: string,
    now: number = Date.now(),
  ): { character: CharacterRecord } | { refused: string } {
    if (!CHARACTER_ID_SHAPE.test(characterId)) return { refused: 'Unknown character.' };
    const existing = this.findById(characterId);
    if (!existing || existing.ownerUserId !== ownerUserId) return { refused: 'Unknown character.' };
    if (typeof stat !== 'string' || !ATTRIBUTE_SPEND_STATS.has(stat)) return { refused: 'Unknown attribute.' };
    const unspent = attributePointsUnspent(existing.archetypeId, existing.allocation, existing.level);
    if (unspent <= 0) return { refused: 'No attribute points to spend.' };
    const key = stat as keyof FrontierAttributeAllocation;
    const allocation: FrontierAttributeAllocation = {
      ...existing.allocation,
      [key]: existing.allocation[key] + 1,
    };
    // Re-validate against the level-scaled budget — the same formula the
    // balance above came from, so this cannot disagree with it; it is
    // defense-in-depth against a future record corruption, not a rule.
    const resolved = resolveAuthoritativeCharacter({
      archetypeId: existing.archetypeId,
      allocation,
      level: existing.level,
    });
    if (!resolved) return { refused: 'Attribute budget exhausted.' };
    const updated: CharacterRecord = {
      ...existing,
      allocation: resolved.allocation,
      updatedAt: now,
    };
    this.put(updated);
    return { character: updated };
  }
}

const ATTRIBUTE_SPEND_STATS: ReadonlySet<string> = new Set([
  'strength',
  'dexterity',
  'vitality',
  'energy',
]);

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

  override listByOwner(ownerUserId: string): CharacterRecord[] {
    this.ensureHydrated();
    return super.listByOwner(ownerUserId);
  }

  override deleteOwned(ownerUserId: string, characterId: string): boolean {
    this.ensureHydrated();
    const changed = super.deleteOwned(ownerUserId, characterId);
    if (changed) {
      this.persist();
    }
    return changed;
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

  override updateQuestProgress(
    characterId: string,
    questProgress: readonly QuestProgressRecord[],
    now?: number,
  ): CharacterRecord | null {
    this.ensureHydrated();
    const result = super.updateQuestProgress(characterId, questProgress, now);
    if (result) this.persist();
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

  override awardXp(characterId: string, amount: number, now?: number): {
    character: CharacterRecord;
    levelsGained: number;
    creditsEarned: number;
  } | null {
    this.ensureHydrated();
    const result = super.awardXp(characterId, amount, now);
    // Every award changes exp, so every award writes. Kills are rarer than ticks by orders of
    // magnitude — a write per kill is the cost of persistent progression, not a leak.
    if (result) {
      this.persist();
    }
    return result;
  }

  override spendSkillPoint(ownerUserId: string, characterId: string, nodeId: string, now?: number): {
    character: CharacterRecord;
  } | { refused: string } {
    this.ensureHydrated();
    const result = super.spendSkillPoint(ownerUserId, characterId, nodeId, now);
    if ('character' in result) {
      this.persist();
    }
    return result;
  }

  override spendAttributePoint(
    ownerUserId: string,
    characterId: string,
    stat: string,
    now?: number,
  ): { character: CharacterRecord } | { refused: string } {
    this.ensureHydrated();
    const result = super.spendAttributePoint(ownerUserId, characterId, stat, now);
    if ('character' in result) {
      this.persist();
    }
    return result;
  }

  resetHydrationForTests(): void {
    this.hydrated = false;
  }

  /** Import-only: read the file into memory without writing anything. */
  hydrate(): void {
    this.ensureHydrated();
  }
}

export function resolveCharacterFile(): string {
  return resolveRecordFile('characters.json');
}

/**
 * SQLite-backed character store.
 *
 * The live writer. It extends the in-memory store so every rule (first-write-
 * wins, level derivation, skill/attribute spending, join selection) stays in
 * ONE place; only persistence changes. The sheet is stored as the codec's JSON
 * in `character_sheets`, so adding a field to `CharacterRecord` is a codec
 * change, not a schema migration.
 *
 * WHY NOT THE `characters` TABLE
 * ------------------------------
 * `characters` is account metadata (name, level, position) used by joins and
 * marketplace listings. The sheet is the authoritative progression record.
 * Writing both would be two owners of one mapping; the sheet wins, and the
 * metadata row is derived from it by the join path.
 */
export class SqliteCharacterStore extends InMemoryCharacterStore {
  private hydrated = false;

  /**
   * @param database Injectable for tests. Production uses the process singleton;
   * a test that constructed its own would get a second writer on the same file.
   */
  constructor(private readonly database: SQLiteAccountDatabase = getAccountDatabase()) {
    super();
  }

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;

    const rows = this.database.getAllCharacterSheets();
    let restored = 0;
    let rejected = 0;
    for (const row of rows) {
      let parsed: CharacterRecord | null = null;
      try {
        parsed = characterCodec.parse(JSON.parse(row.sheetJson));
      } catch {
        parsed = null;
      }
      if (!parsed || parsed.characterId !== row.characterId) {
        rejected += 1;
        continue;
      }
      super.put(parsed);
      restored += 1;
    }
    if (rejected > 0) {
      console.error(`[CharacterStore] Ignored ${rejected} unreadable character sheet(s) in SQLite.`);
    }
    if (restored > 0) {
      console.log(`[CharacterStore] Restored ${restored} character sheet(s) from SQLite`);
    }
  }

  private persistSheet(record: CharacterRecord): void {
    this.database.saveCharacterSheet({
      characterId: record.characterId,
      ownerAccountId: record.ownerUserId,
      sheetJson: JSON.stringify(record),
      updatedAt: record.updatedAt,
    });
  }

  override findById(characterId: string): CharacterRecord | null {
    this.ensureHydrated();
    return super.findById(characterId);
  }

  override findByOwner(ownerUserId: string): CharacterRecord | null {
    this.ensureHydrated();
    return super.findByOwner(ownerUserId);
  }

  override listByOwner(ownerUserId: string): CharacterRecord[] {
    this.ensureHydrated();
    return super.listByOwner(ownerUserId);
  }

  override count(): number {
    this.ensureHydrated();
    return super.count();
  }

  override all(): CharacterRecord[] {
    this.ensureHydrated();
    return super.all();
  }

  override deleteOwned(ownerUserId: string, characterId: string): boolean {
    this.ensureHydrated();
    const changed = super.deleteOwned(ownerUserId, characterId);
    if (changed) {
      this.database.deleteCharacterSheet(characterId, ownerUserId);
    }
    return changed;
  }

  override createOrFetch(ownerUserId: string, request: unknown, now?: number): {
    character: CharacterRecord;
    created: boolean;
    locked: boolean;
    updated: boolean;
  } {
    this.ensureHydrated();
    const result = super.createOrFetch(ownerUserId, request, now);
    if (result.created || result.updated) this.persistSheet(result.character);
    return result;
  }

  override updateQuestProgress(
    characterId: string,
    questProgress: readonly QuestProgressRecord[],
    now?: number,
  ): CharacterRecord | null {
    this.ensureHydrated();
    const result = super.updateQuestProgress(characterId, questProgress, now);
    if (result) this.persistSheet(result);
    return result;
  }

  override markPlayed(characterId: string, now?: number): boolean {
    this.ensureHydrated();
    const changed = super.markPlayed(characterId, now);
    if (changed) {
      const record = super.findById(characterId);
      if (record) this.persistSheet(record);
    }
    return changed;
  }

  override awardXp(characterId: string, amount: number, now?: number): {
    character: CharacterRecord;
    levelsGained: number;
    creditsEarned: number;
  } | null {
    this.ensureHydrated();
    const result = super.awardXp(characterId, amount, now);
    if (result) this.persistSheet(result.character);
    return result;
  }

  override spendSkillPoint(ownerUserId: string, characterId: string, nodeId: string, now?: number): {
    character: CharacterRecord;
  } | { refused: string } {
    this.ensureHydrated();
    const result = super.spendSkillPoint(ownerUserId, characterId, nodeId, now);
    if ('character' in result) this.persistSheet(result.character);
    return result;
  }

  override spendAttributePoint(
    ownerUserId: string,
    characterId: string,
    stat: string,
    now?: number,
  ): { character: CharacterRecord } | { refused: string } {
    this.ensureHydrated();
    const result = super.spendAttributePoint(ownerUserId, characterId, stat, now);
    if ('character' in result) this.persistSheet(result.character);
    return result;
  }

  /** Test-only: re-read the sheets on the next lookup. */
  resetHydrationForTests(): void {
    this.hydrated = false;
    this.clear();
  }

  /** Import-only: write a sheet from the legacy file store. */
  importRecord(record: CharacterRecord): void {
    this.ensureHydrated();
    super.put(record);
    this.persistSheet(record);
  }

  /** Read every sheet into memory (used by the importer and diagnostics). */
  hydrate(): void {
    this.ensureHydrated();
  }
}

export const characterStore = new SqliteCharacterStore();
