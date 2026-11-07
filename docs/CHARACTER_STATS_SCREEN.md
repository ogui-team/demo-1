# Character Stats Screen (D2-style) — Plan

Status: in progress. Owner: this session. Scope: character sheet in-game (C key),
server-authoritative in-game attribute spending, stamina pool, attack rating,
per-element resistances. Target world: `aurelia_hub` (and every other mode for free —
the stats are mode-agnostic).

## What already exists (do not duplicate)

- **Primaries.** `FrontierAttributeAllocation` (STR/DEX/VIT/ENE point totals) in
  `packages/shared-contracts/src/gameplay/frontier-archetypes.ts`. Server stores point
  totals only; `resolveAuthoritativeCharacter` derives stats (`deriveFrontierStats`) on
  every read.
- **Sheet → gameplay plumbing.** `AureliaCharacterProfileBinding.applyProfileToSpawnLoadout`
  (rewrites `SpawnLoadout` through `GameModeSystem.setSpawnLoadoutResolver`) and
  `applyFrontierPrimaryAttributes` (seeds the four primaries into the GAS
  `AttributeContainer` after spawn).
- **Skill points.** Server `character-store.spendSkillPoint` + route in
  `server/src/auth/oauth-routes.ts` — the exact shape the attribute spend route mirrors.
- **UI patterns.** `SkillPanel` (T key, fixed overlay, `z-index: 9200`, document-level
  keydown, server-authoritative POST then re-render) is the template for the panel.
  Gold Georgia theme from `AureliaAttributeAllocator`.
- **Keybinding store.** `client/src/0-foundation/foundation/KeybindingStore.ts`,
  interface-group actions (`inventory` = I, `skill_tree` = T). A new `character` action (C)
  belongs here — an action absent from the store is invisible to rebind/touch bar.

## What does not exist yet, and how it is introduced

### 1. In-game attribute spending (display + allocate)

**Budget rule is STATELESS** — the load-bearing design choice:

```
attributeBudgetForLevel(level) = FRONTIER_ATTRIBUTE_POINTS + ATTRIBUTE_POINTS_PER_LEVEL * (level - 1)   // 15 + 5·(L−1)
attributePointsUnspent(record) = attributeBudgetForLevel(record.level) − totalAllocation(record.allocation)
```

- No new persisted field anywhere. Unspent points are a pure function of
  (allocation, level), both already in `CharacterRecord`. Nothing to serialize, migrate
  or drift.
- A level-up grows the budget implicitly; `awardXp` needs no change.
- A spend is `allocation[stat] += 1`, validated server-side by
  `CharacterStore.spendAttributePoint` (mirrors `spendSkillPoint`: id-shape assert,
  ownership (ownerUserId) check, `playedAt` irrelevant — spending IS playing),
  refuses only on unknown stat or budget exhausted, and returns a distinct refusal
  reason so the client can report it (per the §3 refusal-visibility rule).
- Join path safety: a spent character has a *stale browser sheet* in localStorage, but
  `createOrFetch` already refuses sheet updates for `playedAt !== null` characters
  (`locked: true`) — the lock that froze creation edits is exactly what stops a stale
  sheet from rolling back a spend. No new defence needed.
- Cap enforcement: `resolveAuthoritativeCharacter` gains an OPTIONAL attribute budget
  (default `FRONTIER_ATTRIBUTE_POINTS`, i.e. exactly today's behaviour). Server call
  sites on level-scaled paths pass `attributeBudgetForLevel(level)`. The default keeps
  the creation screen and every existing caller byte-identical.

### 2. Attack rating

Derived, client-side, pure function in the stats module:

```
deriveAttackRating(dexterity, weapon) = (weapon?.accuracy ?? 50) + 5 * dexterity
```

`accuracy` does not exist on weapons yet — the `?? 50` branch is the weapon-agnostic
base and is what ships now. When a weapon gains an `accuracy` field (shared-contracts,
separate change), the formula picks it up with no call-site change.

### 3. Stamina (drains while sprinting)

```
deriveMaxStamina(vitality) = 20 + 4 * vitality
SPRINT_STAMINA_DRAIN_PER_SEC = 6     // empty pool ≙ ~3–5 s of spring for typical vit
SPRINT_STAMINA_REGEN_PER_SEC = 10    // regen always beats drain by ~1.5x, must stand to rebuild meaningfully
```

- Pure runtime class `StaminaRuntime` (stats module): `update(dt, { sprinting, moving })`
  clamps to `[0, max]`, regens when not sprinting-moving.
- **The gate lives at intent-source, not at physics.** The sprint flag flows from input
  through `LocalPlayerAuthorityCoordinator` into the server command (`command.input.sprint`
  at line ~387) AND into local prediction. Gating the flag there means prediction and
  server command stay identical — a client-only physics gate would desync and read as
  correction spam (the reconciliation sawtooth from doctrine §1).
- When stamina hits 0, sprint is blocked until regened above a small floor (prevents
  on/off oscillation at exactly 0).
- Server does not track stamina; the authority consequence ships lazily inside the
  already-authoritative movement intents.

### 4. Per-element resistances

`AttributeKey` union + `AttributeSnapshot` + `DEFAULT_ATTRIBUTES` gain
`FireResistance / LightningResistance / IceResistance / PoisonResistance` (default 0).
Display-only for now (nothing consults them in the damage pipeline yet — the sheet is
honest about being ahead of the combat code). The flat `Resistance` stays and reads as
"Resist All".

### 5. The panel — `client/src/4-runtime/ui/CharacterStatsPanel.ts`

- Fixed overlay like `SkillPanel`, toggled by `C` (action id `character`,
  default `KeyC`), Georgia/gold theme. Closes on C again and on Escape.
- Columns after the D2 sheet:
  - Header: name, level, XP current/threshold, archetype label.
  - Primaries: STR / DEX / VIT / ENE with total, budget line "Unspent points: n",
    steppers enabled only when `unspent > 0` — POST to the new route, authoritative
    response re-renders; optimistic apply is NOT allowed (the drop-item lesson: a
    revert branch must have nothing to restore from).
  - Life / Mana / Stamina: current/max, stamina bar from `StaminaRuntime`.
  - Attack: weapon name, damage = weapon damage × GAS `DamageMultiplier` (× attack
    speed rate), Attack Rating, `CritChance`, `CritDamage`.
  - Defense: Armor, Resist All, Fire/Lightning/Ice/Poison.
- Live refresh: on open + tracked 1 s interval while open; disposed on close.
- Reads the server allocation (roster/snapshot), never localStorage, once played —
  the browser sheet is stale the moment a spend hits the server.

## Wiring map

| Change | File | Layer-safe? |
|---|---|---|
| Budget + spend maths | `packages/shared-contracts/src/gameplay/frontier-archetypes.ts` | lead-only — additive optional param, flagged to user |
| Spend method | `server/src/auth/character-store.ts` | safe |
| Spend route | `server/src/auth/oauth-routes.ts` | safe |
| GAS attribute keys | `client/src/2-systems/gameplay/systems/gas/CombatTypes.ts` | safe |
| Stats maths + StaminaRuntime | `client/src/2-systems/gameplay/systems/progression/CharacterStats.ts` (new) | safe |
| Sprint intent gate | `client/src/2-systems/gameplay/game/LocalPlayerAuthorityCoordinator.ts` | safe |
| Primary seeding (stamina + resistances) | `client/src/4-runtime/runtime/coordinators/AureliaCharacterProfileBinding.ts` | safe |
| Panel | `client/src/4-runtime/ui/CharacterStatsPanel.ts` (new) | safe |
| Keybinding action `character` | `client/src/0-foundation/foundation/KeybindingStore.ts` | safe |
| Construction + dispose wiring | `client/src/4-runtime/runtime/bootstrap/phase5-ui.ts` | **lead-only** — minimal diff, user is lead in this session |

## Tests (each mutation-checked per §6)

- `test/shared/AttributeBudget.test.ts` — budget/unspent maths, spend-positive cases,
  budget-exhausted refusal, stale-sheet lock (spend survives a sheet re-post).
- `test/server/AttributeSpend.test.ts` — store-level spend validation incl. level
  scaling and level-up growth; route-level refusal codes.
- `test/client/gameplay/CharacterStats.test.ts` — attack rating, max stamina, drain
  and regen, the sprint-floor no-oscillation case.
- `test/client/ui/CharacterStatsPanel.test.ts` — DOM: renders server truth, spend
  button disabled at 0 unspent, POST refusal shown, interval disposed on close.
- `test/client/StaminaIntentGate.test.ts` — the intent flag is gated, not the physics
  read; regen restores gating.

## Non-goals (this pass)

- No combat consumption of element resistances (display-only, stated in docblock).
- No weapon `accuracy` field (the metric reads the `?? 50` base).
- No remote-player sheets (local player only).
- No skill-tree changes.
