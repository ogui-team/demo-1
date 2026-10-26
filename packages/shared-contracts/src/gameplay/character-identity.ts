/**
 * The two character-sheet unions the SERVER has to be able to validate.
 *
 * WHY THIS FILE IS HERE AND NOT IN `FrontierContracts.ts`
 * -------------------------------------------------------
 * Once the server owns a character (`POST /characters`, and a join payload carrying only a
 * `characterId`), it can no longer take these on trust. It has to answer "is this a real
 * gender?" and "is this a real job?" with the same answer the client's creation screen gives,
 * because a second answer is a second source of truth — and this repo's most expensive bugs
 * are all one side computing something the other side assumed.
 *
 * They used to live in `client/src/2-systems/gameplay/systems/frontier/FrontierContracts.ts`,
 * which the server cannot import. The alternative was to copy the member lists over here, and
 * a copied list is not a shared one: nothing would have stopped `'masculine' | 'feminine' |
 * 'neutral'` and `'masculine' | 'feminine' | 'neutral' | 'other'` from coexisting.
 *
 * SO: the UNION and its member list live here, and the client's authored TABLES stay in
 * `FrontierContracts.ts` — re-exporting these. `FRONTIER_JOBS` is typed
 * `Readonly<Record<FrontierJobId, FrontierJobDefinition>>`, so adding a job to this union
 * without adding it to that table is a compile error in the client, and adding an entry to the
 * table with an id this file does not declare is the same error. That is the whole enforcement
 * mechanism, and it is a compile error rather than a test because a test only runs if someone
 * thinks to run it.
 *
 * WHAT IS DELIBERATELY NOT HERE
 * -----------------------------
 * The job TABLE — labels, factions, condition tags, where each oath is sworn. Those are
 * authored content the server has no use for: it stores a `jobId` and never renders one. Moving
 * the whole table would have been a much larger diff for no server-side benefit, and it would
 * have pulled `FRONTIER_SAFE_ZONES` across with it.
 */

// ─────────────────────────────────────────────────────────────────────────────
// GENDER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The character's build, as the player chose it.
 *
 * NOT a capability set. `archetypeId` plus `allocation` decide what the character can do, and
 * the server re-derives those from its own copy of the shared archetype table
 * (`resolveAuthoritativeCharacter`) rather than trusting anything on this object. What lives
 * here is identity: what the character is called and what it looks like.
 */
export type CharacterGender = 'masculine' | 'feminine' | 'neutral' | 'undead';

/**
 * The members, as DATA.
 *
 * Declared next to the union rather than derived from it, because TypeScript cannot derive a
 * runtime list from a type. The pairing is checked by `sanitizeCharacterGender`'s behaviour
 * test: adding a member to the union without adding it here makes `CHARACTER_GENDER_LABELS`
 * incomplete, which the compiler reports — so the two cannot drift without a red build.
 */
export const CHARACTER_GENDERS: readonly CharacterGender[] = ['masculine', 'feminine', 'neutral', 'undead'];

/**
 * Coerce anything to a gender. Unknown, absent and garbage all become `neutral`.
 *
 * A DEFAULT rather than a rejection, and the reason is the migration this file sits on: a sheet
 * written before this field existed has no value to validate, and discarding a player's spent
 * attribute points over a cosmetic choice would be an absurd trade. `neutral` is also the right
 * answer semantically — it is the silhouette the avatar builder already draws when nothing
 * overrides it, so a migrated character looks exactly as it did before the field was added
 * rather than snapping to a new shape on next launch.
 *
 * The SERVER uses this too, and that is the second reason it is here rather than copied. It is
 * the one place that answers "what does an unrecognised gender become", and the client's
 * localStorage reader and the server's HTTP reader both call it.
 */
export function sanitizeCharacterGender(value: unknown): CharacterGender {
  return typeof value === 'string' && (CHARACTER_GENDERS as readonly string[]).includes(value)
    ? (value as CharacterGender)
    : 'neutral';
}

// ─────────────────────────────────────────────────────────────────────────────
// JOB
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The Silkroad job a character has sworn. `neutral` is "unsworn", not "no job".
 *
 * The union is shared; `FRONTIER_JOBS` — the table of labels, factions and tags — is not, and
 * the client's copy is typed against this union so the two cannot disagree about the member
 * list. See the header.
 */
export type FrontierJobId = 'neutral' | 'hunter' | 'thief';

/**
 * Every job id, for iteration without allocating, and for server-side validation.
 *
 * `includes` on a `readonly FrontierJobId[]` with an `unknown` argument needs the widening
 * cast; there is no way to ask "is this unknown value one of these" in the type system without
 * one, and the cast is on a constant this file owns.
 */
export const FRONTIER_JOB_IDS: readonly FrontierJobId[] = ['neutral', 'hunter', 'thief'];

/**
 * Coerce anything to a job id. Unknown, absent and garbage all become `neutral`.
 *
 * `neutral` because it is the real "has not sworn anything" state and every character's
 * starting point — a rejected unknown must not become an error the player cannot recover from
 * on a field that does not affect any stat. A Thief who somehow submitted `'assassin'` would
 * otherwise be a player with a sheet the server refuses to load.
 */
export function sanitizeFrontierJobId(value: unknown): FrontierJobId {
  return typeof value === 'string' && (FRONTIER_JOB_IDS as readonly string[]).includes(value)
    ? (value as FrontierJobId)
    : 'neutral';
}
