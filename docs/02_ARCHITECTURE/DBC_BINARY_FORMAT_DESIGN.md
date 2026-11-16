# DBC Binary Format — Design Decision

Status: **DESIGN, NOT IMPLEMENTED.** This document records the decision that
must fall *before* the first line of reader code. No code in the tree reads or
writes this format yet.

---

## 1. The problem this format exists to solve

The engine's balancing and authorisation data lives as **TypeScript tables,
duplicated between client and server**. The concrete case that costs us today
is `server/src/rules/AbilityRules.ts`, whose own docblock states the pattern
(and its cost):

> The values are duplicated from the client's ability definitions rather than
> imported, for the reason `FrontierSmithRoll`'s plus bands are duplicated: the
> server must not resolve a security-relevant table through a module the client
> can ship a different version of. A drift test pins the two tables.

So every security-relevant table is:

1. **Authored once** (client-side GAS definitions),
2. **Hand-duplicated** (server-side rules),
3. **Pinned by a drift test** that fires after the author forgot the copy,
4. And the fix is "run the test, re-copy the numbers" — manual, per table.

The same pattern repeats across the balancing surface: `PlusTierSteps`
(duplicated plus bands), `FrontierSmithRoll`, `itemCatalog` vs
`CommerceCatalog`, `MOVEMENT_STATUS_DURATIONS_MS` (server copy of a client
status table). Each duplication is a second owner of one mapping — the exact
bug family of §3 "two builders of one mapping", wearing a data hat.

**The decision: static tables become a compiled binary format (DBC-style)
that BOTH sides read from one file.** One artifact, one owner; the drift test
dies because there is no second copy to drift.

The reference shape is Blizzard's DBC ("Data Base Compound") from World of
Warcraft: a fixed-schema, indexed, read-only table binary with a string
block — built by a compiler from editable source (CSV/JSON), consumed by
every runtime that needs the data. We do not adopt the WoW byte layout
literally; we adopt its architecture: **editable source → deterministic
compiler → binary artifact → two readers, zero drift.**

## 2. Requirements, in priority order

1. **Determinism.** Same input file → byte-identical output. The artifact can
   then be hashed and pinned (the §5 determinism rule: no wall-clock, no
   unseeded randomness in simulation paths — the compiler inherits this).
2. **Authority.** The server is the reader of record. A client may ship a
   different copy only as a *preview*, never as the cast-authorisation input
   (§5 authority rule).
3. **Refuse loudly.** A reader that sees a schema/format version it does not
   know must FAIL, not degrade. Per-player data may be discarded version-wise
   (AutosaveQueue); authority data may not — the server boots on tables it
   understands or not at all.
4. **Cheap reads at tick time.** Table lookups happen inside the tick. The
   in-memory form must be array-backed with integer keys — no string hashing
   in the hot path.
5. **Human-editable source.** Designers author CSV/JSON. The binary is never
   hand-edited.

## 3. File layout

Little-endian throughout. One file = one table.

```
offset  size  field
0       4     magic 'DBCE'                      (game-prefixed, see §6)
4       2     formatVersion (uint16)            — the READER contract, see §5
6       2     tableId (uint16)                  — which table, see §7
8       4     schemaVersion (uint32)            — content contract, see §5
12      4     flags (uint32)                    — bit 0: has index block
16      4     recordCount (uint32)
20      4     fieldCount (uint16 pair ×2 reserved as uint32 pad)
24      8     fieldSchemaOffset (uint64)
32      8     recordDataOffset (uint64)
40      8     stringBlockOffset (uint64)
48      8     indexOffset (uint64)              — 0 when flags bit 0 is clear
56      8     contentHash (uint64)              — xxhash64 of bytes [recordDataOffset .. EOF]
64      8     buildEpochMs (uint64)             — diagnostics only, NEVER read at runtime
```

### Field schema section

One entry per field, in declaration order:

```
offset  size  field
0       2     fieldId (uint16)                  — stable per §6 field numbering
2       1     type (uint8): u8 u16 u32 i32 f32 bool enum stringRef
3       1     flags (uint8): bit 0 nullable
4       4     defaultValueOffset (uint32)       — into string block (strings/enums)
```

The schema section is what lets a reader survive additive schema changes
without a rebuild: a field the reader does not know is skipped by offset, not
misread by position.

### Record data

**Structure-of-Arrays (SoA), not row-major.** Each field occupies a contiguous
block of `recordCount` elements; field k's block starts at
`recordDataOffset + (sum of prior field element sizes)`. Rationale: the
§1 hot-path requirement — a tick that reads only `cooldownMs` over 400 rows
touches one contiguous span, which is the same access pattern the engine's
`CacheLine` work (0-foundation `SmiNumbers`/`CacheLine`) is built around. A
column of fixed-width scalars is exactly one typed array on the reader.

Variable-width `stringRef` fields are `uint32` offsets into the string block.

### String block

Null-terminated UTF-8, deduplicated by the compiler, 4-byte aligned start. A
missing translation is NOT an empty string — it is a
`stringRef` pointing at the canonical key, and the reader decides how loudly
to say so.

### Index block (optional, flags bit 0)

`uint32` row ids in ascending order, one per record. Row ids are the §6 ID
space. Readers doing key lookups binary-search this block; readers doing
sequential scans skip it.

## 4. In-memory reader shape (what the code will hold)

```ts
interface DbcTable<TField extends FieldName> {
  readonly tableId: TableId;
  readonly schemaVersion: number;
  readonly rowCount: number;
  /** SoA column access: the common case, tick-cheap. */
  column(name: TField): TypedArrayView | StringRefs;
  /** Keyed row access via the index block. */
  row(id: RowId): DbcRowView | null;
}
```

- **Server:** loads every table at boot, **synchronously, before accepting
  connections**. A missing, hash-mismatched, or wrong-`formatVersion` file is
  a refuse-to-start (`throw` in the boot path), not a fallback to TS tables —
  a fallback would be the black-hole classifier in data form: the artifact
  becomes decoration and the duplicated TS tables quietly return to being the
  real source of truth.
- **Client:** loads through the asset pipeline (the packed-GLB streaming work
  gives the precedent for budgeted fetches) into the same reader type. The
  client copy is a *preview*; the server's copy decides.
- No mutation surface: tables are `readonly` after load. Balancing changes go
  through the compiler, never through a live process.

## 5. Versioning — the two-version contract

Two independent version numbers, because they answer two different questions:

- **`formatVersion` (uint16, header):** the byte layout. Bumped on a change a
  reader must *mechanically* handle (new field section, SoA reordering). A
  reader pins the versions it accepts and rejects the rest — same stance as
  `CHUNK_TOPIC_VERSION` on the wire.
- **`schemaVersion` (uint32, header):** the content shape of THIS table.
  Bumped when a column's meaning changes (e.g. `plus_tiers.armor` re-scoped).
  The reader does not care what it means, only that it matches the compiled
  artifact's declared columns — and the drift check is the content hash.

Upgrade path: additive columns never bump `schemaVersion` (the field-schema
section carries them); a meaning change bumps it and ships a compiler rule
that migrates the SOURCE (CSV/JSON), not the binary. The binary is always a
pure function of source + compiler version.

**Refusal rule:** on any version mismatch the reader throws with the table
name, the found version, and the accepted range. No log-and-continue — that
is how a stale table becomes invisible authority.

## 6. ID space

- **`tableId` (uint16):** assigned in a single registry (one owner — the
  table catalogue lives next to the compiler, not in each reader), so a new
  table cannot silently collide.
- **Row id (uint32):** stable, compiler-assigned, never derived from row
  order. Renumbering a row id is a schema-affecting change (save data may
  reference it) and requires a migration note.
- **Field ids (uint16):** stable per table. Renumbering a field id breaks
  only readers of that table — allowed, but it bumps `formatVersion`.
- **Names:** tables `snake_case` (`plus_tiers`, `loot_treasure_classes`);
  the magic is `'DBCE'` and a per-game salt byte lives in the header pad so a
  foreign DBC file fails the magic check, not a field parse.

## 7. The initial table list — grounded in what exists today

Each entry names the TS table it replaces, and the reason it is duplicated
today. The list is capped at what the tree actually contains — extension
candidates (quests, waypoints) are noted, not promised.

| tableId | table | replaces (source of the duplication) | why binary beats the drift test |
|---|---|---|---|
| 1 | `abilities` | `server/src/rules/AbilityRules.ts` (cast/cost/delivery/status profiles/condition tags) | security-relevant; the docblock's own duplicate-copy story |
| 2 | `status_effects` | `MOVEMENT_STATUS_DURATIONS_MS` + `PlayerStatusMovementModifier` (client GAS vs server copy) | modifiers the tick reads per affected player |
| 3 | `weapons` | `server/src/rules/WeaponRules.ts` | server-authoritative damage/cadence |
| 4 | `skills_xp` | `server/src/gameplay/ServerSkillProgression.ts` | progression curve, client-visible |
| 5 | `plus_tiers` | `server/src/gameplay/PlusTierSteps.ts` (+ the `FrontierSmithRoll` duplication the docblock names) | numeric bands, hand-copied today |
| 6 | `tome_enhancements` | `server/src/gameplay/TomeEnhancement.ts` | roll tables |
| 7 | `loot_treasure_classes` | `server/src/gameplay/D2TreasureClassLoot.ts` | nested loot tables, integer weights |
| 8 | `smith_rolls` | `server/src/gameplay/FrontierSmithRoll.ts` | the plus-band duplication case |
| 9 | `soulstones` | `server/src/gameplay/FrontierSoulstone.ts` | crafting economy |
| 10 | `items` | `server/src/data/itemCatalog.ts` (+ `CommerceCatalog` alignment) | the largest table; string-heavy |
| 11 | `attributes` | attribute-spend table (client GAS attribute definitions, server `AttributeSpend` validation) | point-buy rules are cast-authorisation |

Extension candidates (deliberately NOT in v1): `quests`
(`FrontierQuestRuntime`), `waypoints` (`FrontierWaypoint`), `time_of_day`
(`TimeOfDaySystem`). They have no duplicated-copy pain yet; adding them would
be speculative structure.

## 8. Compiler and build pipeline

- **Source:** `tools/dbc/*.csv|json` (one directory per table), reviewed as
  text like any other change.
- **Compiler:** one deterministic pass (Node, no wall-clock inputs beyond
  `buildEpochMs`, which is excluded from the content hash). Output:
  `server/assets/dbc/<table>.dbce` + `client/src/assets/dbc/<table>.dbce`
  copied from the same artifact at build time.
- **Verification step in the pipeline:** after compile, the compiler
  *re-reads* its own artifact through the reader and compares against the
  source — the compiler is validated by its consumer, not by its intent.
- The existing drift tests become the migration harness: during the
  transition they compare the TS table against the binary read (§9 Phase 1)
  instead of against a hand copy.

## 9. Migration path — four phases, each independently shippable

- **Phase 0 (today, no code):** this document. TS tables + drift tests remain
  the truth.
- **Phase 1 — shadow read:** compile `plus_tiers` and `abilities` first (the
  two named duplication cases). Both readers exist; the TS tables stay the
  source of truth; a test asserts the binary's contents equal the TS table.
  Shipping this phase costs the compiler + reader + one table and buys the
  first real artifact.
- **Phase 2 — flip the ownership:** server reads the binary as authority;
  the TS tables are deleted, not kept "as documentation" (a kept second copy
  is the duplicate-mapping bug with a docblock). Drift tests retire.
- **Phase 3 — the rest of the list:** remaining tables in §7 order, largest
  string-heavy one (`items`) last.
- **Phase 4 (optional, later):** designer workflow — CSV linting, review
  tooling. Not required for the drift problem to be solved.

Rollback: each phase is a pure data/reader change on one side; reverting to
the TS table is a revert of that phase's commit, since Phase 1 keeps the TS
table green.

## 10. Deliberately NOT decided here

- **Hot reload** of tables in a live process — excluded by the `readonly`
  after load decision; revisit only with an explicit re-load path.
- **Localization** — the string block is UTF-8 single-locale; multi-locale
  would be one artifact per locale, not a locale table.
- **Write-back** — none. The format is read-only by construction; runtime
  state (inventory, progression) stays in the existing stores.
- **Server asset placement** — `server/assets/dbc/` is the working name;
  `DataPaths.ts` owns the final location.
