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

// ─────────────────────────────────────────────────────────────────────────────
// RACE (3-pillar character: race × class × vocation)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The character's RACE / body type — the first pillar, chosen beside class and
 * vocation at creation and changeable later only through the spawn NPC respec
 * path (server-authorised, cooldown-gated — see `VOCATION_SWITCH_COOLDOWN_MS`).
 *
 * DELIBERATELY PARALLEL to `CharacterGender`, not a replacement for it. Gender
 * already carries the avatar builder's silhouette branches (including the
 * `undead` skeleton), and years of appearances are stored against it.
 * `raceGenderFor` below is the ONE mapping from race to that existing branch,
 * so phase-2 mesh work has a single place to read "which silhouette does this
 * race draw". A second reader of that mapping is a second owner.
 */
export type RaceId = 'human_male' | 'human_female' | 'automaton' | 'undead';

export const RACE_IDS: readonly RaceId[] = ['human_male', 'human_female', 'automaton', 'undead'];

/** The default every pre-race character migrates to — the old default silhouette. */
export const DEFAULT_RACE_ID: RaceId = 'human_male';

/**
 * Small, fair flavour traits. DATA, not enforcement: the server systems that
 * would honour `breathless`/`poisonBleedImmune` (a breath timer, damage-over-
 * time) do not exist yet, so these fields state the design without pretending
 * a reader exists. `merchantBonusFraction` is honoured by the vendor price
 * path and reads +5 % for humans.
 */
export interface RaceProfile {
  readonly id: RaceId;
  readonly label: string;
  readonly blurb: string;
  /** The existing avatar-silhouette branch this race draws through. */
  readonly gender: CharacterGender;
  /** No breath/air meter to manage (trait data; no breath system exists yet). */
  readonly breathless: boolean;
  /** Fraction of shadow damage ignored, 0..1. */
  readonly shadowResistance: number;
  /** Immune to poison/bleed damage-over-time effects (none exist yet). */
  readonly poisonBleedImmune: boolean;
  /** Fraction added to vendor sell prices / reputation gains, 0..1. */
  readonly merchantBonusFraction: number;
}

export const RACE_PROFILES: Readonly<Record<RaceId, RaceProfile>> = {
  human_male: {
    id: 'human_male',
    label: 'Human Man',
    blurb: 'Broad-shouldered settler of the frontier. +5% merchant prices.',
    gender: 'masculine',
    breathless: false,
    shadowResistance: 0,
    poisonBleedImmune: false,
    merchantBonusFraction: 0.05,
  },
  human_female: {
    id: 'human_female',
    label: 'Human Woman',
    blurb: 'Narrow-waisted settler of the frontier. +5% merchant prices.',
    gender: 'feminine',
    breathless: false,
    shadowResistance: 0,
    poisonBleedImmune: false,
    merchantBonusFraction: 0.05,
  },
  automaton: {
    id: 'automaton',
    label: 'Automaton',
    blurb: 'Brass-and-rivet construct. Immune to poison and bleeding.',
    gender: 'neutral',
    breathless: true,
    shadowResistance: 0.1,
    poisonBleedImmune: true,
    merchantBonusFraction: 0,
  },
  undead: {
    id: 'undead',
    label: 'Undead',
    blurb: 'Risen skeleton. Needs no breath; shadow passes through it.',
    gender: 'undead',
    breathless: true,
    shadowResistance: 0.25,
    poisonBleedImmune: true,
    merchantBonusFraction: 0,
  },
};

/** The avatar silhouette branch a race draws through — the one mapping, read once here. */
export function raceGenderFor(raceId: RaceId): CharacterGender {
  return RACE_PROFILES[raceId].gender;
}

/**
 * Coerce anything to a race id. Unknown/absent/garbage become `human_male` —
 * the same default-not-reject rule as gender, for the same reason: every
 * character stored before this field existed migrates to the silhouette it
 * already had, instead of losing its sheet over a cosmetic field.
 */
export function sanitizeRaceId(value: unknown): RaceId {
  return typeof value === 'string' && (RACE_IDS as readonly string[]).includes(value)
    ? (value as RaceId)
    : DEFAULT_RACE_ID;
}

// ─────────────────────────────────────────────────────────────────────────────
// VOCATION (the RP calling — parallel to the Silkroad job above)
// ─────────────────────────────────────────────────────────────────────────────

/** RP actions a vocation unlocks. The server checks these; the client only offers them. */
export type VocationActionId = 'arrest' | 'ticket' | 'beg' | 'pray' | 'campfire' | 'informant';

/**
 * The character's VOCATION — the third pillar, and the Fantasy-FiveM layer:
 * what the character DOES in the hub world between fights.
 *
 * PARALLEL to `FrontierJobId` by decision: the three Silkroad factions
 * (unsworn/hunter/thief) stay exactly as they are — anyone may still swear
 * one — and a vocation is an independent calling on top. A hunter-constable
 * and a thief-beggar are both legal characters.
 */
export type VocationId = 'vagabond' | 'pilgrim' | 'constable' | 'beggar';

export const VOCATION_IDS: readonly VocationId[] = ['vagabond', 'pilgrim', 'constable', 'beggar'];

/** The default every pre-vocation character migrates to: the uncommitted wanderer. */
export const DEFAULT_VOCATION_ID: VocationId = 'vagabond';

/**
 * How long a vocation (or race) switch stays locked after the last one.
 * 24 h of ENGINE time is not expressible here (contracts own no clock), so
 * this is a duration in wall-clock milliseconds the server compares against
 * its own stored `vocationChangedAtMs`. The spawn-NPC respec is the only
 * writer; character creation writes the timestamp once at birth.
 */
export const VOCATION_SWITCH_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export interface VocationProfile {
  readonly id: VocationId;
  readonly label: string;
  /** Short title shown before the name, e.g. `[Büttel] Sir Kaelen`. */
  readonly title: string;
  /** Icon id the client maps to a glyph (contracts carry no rendering). */
  readonly icon: string;
  /** Standard accent colour for the nametag frame. */
  readonly accentColor: number;
  readonly blurb: string;
  readonly allowedActions: readonly VocationActionId[];
}

export const VOCATION_PROFILES: Readonly<Record<VocationId, VocationProfile>> = {
  vagabond: {
    id: 'vagabond',
    label: 'Vagabund',
    title: 'Vagabund',
    icon: 'compass',
    accentColor: 0x7a9a5a,
    blurb: 'Road-worn traveller. Plants a campfire that heals and hastens nearby travellers.',
    allowedActions: ['campfire'],
  },
  pilgrim: {
    id: 'pilgrim',
    label: 'Pilger',
    title: 'Pilger',
    icon: 'sun',
    accentColor: 0xe8d8a8,
    blurb: 'Shrine pilgrim. Praying blesses nearby travellers with regeneration and +5% XP.',
    allowedActions: ['pray'],
  },
  constable: {
    id: 'constable',
    label: 'Büttel',
    title: 'Büttel',
    icon: 'shield',
    accentColor: 0x3a6fd8,
    blurb: 'Town watch. Sees wanted players and can cuff or fine them (cooldown-gated).',
    allowedActions: ['arrest', 'ticket'],
  },
  beggar: {
    id: 'beggar',
    label: 'Penner',
    title: 'Penner',
    icon: 'bowl',
    accentColor: 0x8a7a5a,
    blurb: 'Street beggar. Holds out a bowl for donations and deals with shady informants.',
    allowedActions: ['beg', 'informant'],
  },
};

/** Coerce anything to a vocation id. Unknown/absent/garbage become `vagabond` (see `sanitizeRaceId`). */
export function sanitizeVocationId(value: unknown): VocationId {
  return typeof value === 'string' && (VOCATION_IDS as readonly string[]).includes(value)
    ? (value as VocationId)
    : DEFAULT_VOCATION_ID;
}

// ─────────────────────────────────────────────────────────────────────────────
// WANTED
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Infamy at/above which a player is publicly wanted. MUST stay equal to the
 * client's `FRONTIER_WANTED_THRESHOLD` (`FrontierContracts.ts`) — the shared
 * value lives here so the server's nametag/compass gating and the client's
 * job system read one number. The client keeps its constant as a re-export
 * candidate; until it imports this one, this note is the contract.
 */
export const WANTED_INFAMY_THRESHOLD = 300;

/** How long an arrest cuff holds the target still (server-enforced, client mirrors). */
export const WANTED_ARREST_DURATION_MS = 4_000;

/**
 * Minimum gap between two arrests BY THE SAME constable — the anti-grief
 * rule. Without it the cuff is a permanent stun-lock on any wanted player.
 */
export const WANTED_ARREST_COOLDOWN_MS = 30_000;

export interface WantedState {
  /** 0 = clear; 1..3 escalate with infamy. The constable sees level > 0. */
  readonly level: number;
  /** Epoch ms until which an arrest cuff holds, or null when not cuffed. */
  readonly cuffedUntilMs: number | null;
}

export function wantedLevelForInfamy(infamy: number): number {
  if (!Number.isFinite(infamy) || infamy < WANTED_INFAMY_THRESHOLD) return 0;
  if (infamy >= WANTED_INFAMY_THRESHOLD * 3) return 3;
  if (infamy >= WANTED_INFAMY_THRESHOLD * 2) return 2;
  return 1;
}

export function createClearWantedState(): WantedState {
  return { level: 0, cuffedUntilMs: null };
}
