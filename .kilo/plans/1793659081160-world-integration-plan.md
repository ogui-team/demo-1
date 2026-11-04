# Plan: World & progression integrations inspired by external decompilations

**Goal:** Add bounded, testable world/progression content to the Aurelia world drawn from `zeldaret/botw`, `gta-reversed/gta-reversed`, `xbret/xenoblade`, `DQIX/dqix-decomp`, `ficed/Braver`, and MMORPG decompilations in the SamidyFR/Game-Decompilations index — only where the engine has a genuine gap.

**Constraint (doctrine):** Do not duplicate what already exists. Every new shared-contracts module has zero engine/THREE imports. Every item gets a mutation-checked test. Layer order is law.

---

## MMORPG-relevant decompilations in the index (worth checking out)

| Decompilation | MMORPG mechanics worth extracting | Relevance |
|---|---|---|
| **Runescape (2003)** | Bank/deposit-withdraw, Grand Exchange marketplace, player trading, 20+ skills (woodcutting/mining/fishing/cooking/crafting), player-owned house (construction), wilderness PvP, friends/ignore, clans, minigames, quest log | Highest-value single MMORPG reference |
| **Final Fantasy** series | Jobs/classes, materia/ability loadout, skill trees | Medium — engine already has archetypes + skillBuild |
| **Pokemon** | Player trading, PC storage, day/night cycle | Medium — trading/storage are gaps |
| **Animal Crossing** | Player-owned houses, real-time clock, visiting other towns | Medium — housing is a gap |
| **Monster Hunter** | Multiplayer hubs, quest boards, crafting | Low-Medium — caravans/quests already cover much |
| **The Sims 2** | Player houses, needs, careers | Low — housing gap partially |

---

## Coverage audit — already implemented (do not re-build)

| Feature | Source repo | Where it lives | Status |
|---|---|---|---|
| Server-authoritative quests, once/daily, kill/visit/gather objectives | DQIX | `packages/shared-contracts/src/gameplay/quest-contracts.ts`, `frontier-quests.ts` | Complete |
| Zone table: biomes, levels, rosters, pack roles, caps, leashes, discovery | Xenoblade / BotW | `packages/shared-contracts/src/world/aurelia-zones.ts` | Complete |
| Waypoint network + discovery + teleport validation | Xenoblade / GTA | `packages/shared-contracts/src/gameplay/frontier-waypoints.ts` | Complete |
| Landmark / monument table | BotW / GTA | `packages/shared-contracts/src/world/aurelia-landmarks.ts`, `aurelia-structures.ts` | Complete |
| Chunk/cell streaming around focus position | GTA / Xenoblade | `client/src/4-runtime/content/TitanStreamingSystem.ts` | Complete |
| Spawn points: weighted pick, fallback, origin-warning, resolver | BotW | `client/src/2-systems/gameplay/systems/spawning/SpawnSystem.ts` | Complete |
| Respawn anchors (world-authored) + starting spawn | GTA safehouse-ish | `packages/shared-contracts/src/world/aurelia-anchors.ts` | Complete |
| Loot chest wire/client mapping (corpse drops) | DQIX containers-ish | `packages/shared-contracts/src/gameplay/loot-drop-render.ts` | Complete (drops only) |
| Chat channels (global/local/lfg/system) + history | MMO chat | `packages/shared-contracts/src/gameplay/chat.ts` | Complete |
| Classes / archetypes (vanguard/ranger/arcanist/graveborn; hunter/thief jobs) | FF jobs | `packages/shared-contracts/src/gameplay/frontier-archetypes.ts`, `character-identity.ts` | Complete |
| Combat skill evolution (level/xp/mastery/evolution nodes) | FF skill trees | `packages/shared-contracts/src/gameplay/skillBuild.ts` | Complete |
| Attributes (VIT/AGI/TEC/FOC) + progression tree | MMO attributes | `packages/shared-contracts/src/gameplay/progression.ts` | Complete |
| Caravans (moving/contested/broken/arrived, routes) | MMO trade caravans | `packages/shared-contracts/src/gameplay/caravan.ts` | Complete |
| Equipment + item catalog | MMO items | `packages/shared-contracts/src/gameplay/equipment.ts`, `frontier-items.ts` | Complete |
| Inventory system | MMO inventory | `client/src/2-systems/gameplay/systems/inventory/` | Complete |
| Analytics guildid/clanid tracking | MMO guilds | `client/src/4-runtime/analytics/AnalyticsOutboundPolicy.ts` | Tracking only, no system |

---

## Integration candidates (genuine gaps only)

Ordered for implementation. Each: inspiration, gap, target files, validation test.

### Task 1 — Scripted quest conditions beyond kill/visit/gather (DQIX scripting)

**Gap:** `QuestObjective` union is exactly `kill | visit | gather`. Content authors cannot express `reach-zone`, `have-item`, etc.

**Target:** `packages/shared-contracts/src/gameplay/quest-contracts.ts`
- Add objective kinds: `reach-zone { zoneId; required }`, `have-item { itemId; count }`. (Two only — YAGNI on the rest.)
- Pure arithmetic: `areObjectivesComplete` handles each kind; `createInitialQuestProgress` counts align.
- Import-free (no engine/THREE), per module header.

**Validation:** `test/shared/quest-contracts.new-objectives.test.ts` — `areObjectivesComplete` per kind; counts align; union makes invalid kind a compile error.

**Decision:** `reach-zone` and `have-item` only.

---

### Task 2 — Per-placement params on spawn points (BotW actor params)

**Gap:** `SpawnPoint` has `id/position/weight/radius/tags` but no `params`. A spawn point cannot carry "spawn this variant" or "chest contains X" without code.

**Target:** `client/src/2-systems/gameplay/systems/spawning/SpawnSystem.ts`
- Add optional `params?: Record<string, unknown>` to `SpawnPoint` and `registerSpawnPoint`.
- Thread `params` through `spawnPrefab`/`spawnPlayer` into entity component data. (Not a dead field.)

**Validation:** `test/client/gameplay/SpawnSystem.params.test.ts` — `listSpawnPoints` returns params; `spawnPrefab` forwards params to component data.

---

### Task 3 — World-placed respawnable lootable containers (DQIX lootable containers)

**Gap:** `loot-drop-render.ts` covers corpses/drops only. No world-placed, respawnable container a player opens.

**Target:** `packages/shared-contracts/src/gameplay/world-loot-container.ts` (new)
- `WorldLootContainer`: `{ id, x, z, respawnMs, lootTableId }` + `LootContainerState` (openedAt / cooldown).
- Hook into existing `loot-drop-render.ts` chest rendering — shared rendering, not duplicated.

**Validation:** `test/shared/world-loot-container.test.ts` — open marks state; respawn re-opens after `respawnMs`; cooldown prevents double-loot; payout id checked against item catalog.

---

### Task 4 — Enemy bestiary / codex unlocks (Xenoblade / BotW enemy records)

**Gap:** `enemy-variants.ts` / `frontier-pack.ts` define enemies but nothing tracks "unlocked on first encounter/kill" player-facing.

**Target:** `packages/shared-contracts/src/gameplay/bestiary.ts` (new)
- `BestiaryEntry` table keyed by `enemyVariantId`/`archetypeId`: `label`, `description`, `unlockOn: 'first-sight' | 'first-kill'`.
- `BestiaryState` per player (set of unlocked ids); client unlocks on first encounter/kill event. Data + unlock logic only — no full UI screen.

**Validation:** `test/shared/bestiary.test.ts` — unlocks on first kill; idempotent on repeats; entry-table ids match `enemy-variants.ts` (parity test, one owner).

---

### Task 5 — Player-owned persistent respawn anchor / safehouse (GTA safehouse / Runescape POH spawn)

**Gap:** `aurelia-anchors.ts` anchors are world-authored (outposts). No player-settable "my respawn point" that survives sessions.

**Target:** `packages/shared-contracts/src/world/aurelia-anchors.ts` + `client/src/2-systems/gameplay/systems/spawning/SpawnSystem.ts`
- `playerRespawnAnchor: { zoneId, x, z } | null` in player save state (playerId-scoped, matching `WaypointDiscoveryState` `Map<playerId, ...>`), settable via anchor/waypoint interaction.
- Spawn resolver falls back to player's personal anchor when set (before world origin).
- Persist via existing save/load path (`SaveLoadManager`/`WorldBuildService` state).

**Validation:** `test/client/runtime/PlayerRespawnAnchor.test.ts` — setting anchor changes resolver result; survives clear/save round trip; origin fallback used when null.

**Decision:** Per character (playerId-scoped), not per account.

---

### Task 6 — Bank system: deposit / withdraw / shared storage (Runescape bank)

**Gap:** No bank system. `frontend-archetypes.ts` line 525 references storage version but there is no bank contract, no deposit/withdraw, no shared storage. Items live only in inventory.

**Target:** `packages/shared-contracts/src/gameplay/bank.ts` (new)
- `BankSlot`: `{ itemId, count }`; `BankState`: `Map<playerId, BankSlot[]>` with `capacity` slots.
- `BankActionResult`: `deposit(itemId, count)`, `withdraw(itemId, count)`, `capacityCheck`. Server-validated; client requests.
- Kept import-free; payout item ids checked against item catalog.

**Validation:** `test/shared/bank.test.ts` — deposit then withdraw round-trips; over-withdraw refuses; capacity limit enforced; unknown item id refused.

**Decision:** One bank per playerId (not account-wide), to match `WaypointDiscoveryState` scoping.

---

### Task 7 — Player-to-player trading: trade window / offers (Runescape trading / Pokemon trading)

**Gap:** No player trading contract. Caravans exist (NPC caravans) but there is no player↔player trade request/offer/accept flow.

**Target:** `packages/shared-contracts/src/gameplay/player-trading.ts` (new)
- `TradeRequest`: `{ fromPlayerId, toPlayerId, offeredItems, requestedItems, state: 'pending' | 'accepted' | 'declined' | 'completed' | 'cancelled' }`.
- `TradeState`: per-player pending trades. Validation: both sides must have the offered items; trade completes atomically (both inventories updated or neither).
- Import-free.

**Validation:** `test/shared/player-trading.test.ts` — request creates pending state; accept completes both inventory deltas; decline cancels; insufficient items refuses; double-accept idempotent.

---

### Task 8 — Gathering / production skills (Runescape woodcutting/mining/fishing/cooking/crafting)

**Gap:** `skillBuild.ts` owns combat skill evolution (level/xp/mastery/evolution nodes). There are no gathering/production skills (woodcutting, mining, fishing, cooking, crafting) with resource nodes and XP gains — a core MMO loop.

**Target:** `packages/shared-contracts/src/gameplay/gathering-skills.ts` (new)
- `GatheringSkillId`: `'woodcutting' | 'mining' | 'fishing' | 'cooking' | 'crafting'`.
- `ResourceNode`: `{ id, x, z, skillId, levelRequired, respawnMs, yields: { itemId, count }[] }`.
- `GatheringSkillProgress`: `{ skillId, level, experience }` per player; XP-to-level curve; `levelRequired` gates node use.
- Import-free; deterministic XP curve.

**Validation:** `test/shared/gathering-skills.test.ts` — XP-to-level curve monotonic; `levelRequired` gates node; yield grants correct item + XP; node respawn after `respawnMs`.

**Decision:** Five skills only (woodcutting, mining, fishing, cooking, crafting) — YAGNI on the rest of Runescape's 20+.

---

### Task 9 — Friends list / ignore list (Runescape friends / MMO social)

**Gap:** `chat.ts` has channels but no friends/ignore list. No concept of "this player is my friend" or online-status tracking.

**Target:** `packages/shared-contracts/src/gameplay/social-list.ts` (new)
- `FriendEntry`: `{ playerId, addedOn, note? }`; `IgnoreEntry`: `{ playerId, addedOn }`.
- `SocialListState`: per-player `Map<playerId, FriendEntry | IgnoreEntry>`; add/remove/block.
- Import-free; separates friends from ignores (never the same entry).

**Validation:** `test/shared/social-list.test.ts` — add friend then list contains; remove removes; block adds to ignore not friends; adding self refused; duplicate add idempotent.

---

## Out of scope (deferred / research)

- **Unified world-instance catalog** (GTA IPL/IDE + BotW params): five kind tables already work; replacing them is migration-risk. Revisit only if a "two builders of one mapping" bug appears.
- **Client-side explored-map regions** (Xenoblade exploration): server-side `AureliaZoneState.discovered` exists; client explored data lower value without a map UI.
- **Walkmesh / traversable-surface annotations** (Braver): engine already uses terrain + nav grid (`isAureliaWalkable`, landmarks placement test asserts dry/in-bounds ground). Research only.
- **Auction house / Grand Exchange / marketplace** (Runescape GE): builds on Task 7 trading but is a separate UI+matching system. Defer until trading exists.
- **Guilds / clans / linkshells** (MMO guilds): analytics has guildid/clanid tracking only; no guild system. Defer — needs roster, ranks, chat channel, shared storage.
- **Player-owned house interior / instanced personal space** (Runescape POH, Animal Crossing house, Sims house): Task 5 covers spawn anchor; full house interior + construction skill is a larger UI+streaming build. Defer.
- **Wilderness PvP zone** (Runescape wilderness): PvP flagging + safe-zone boundaries. Defer — needs combat PvP design.
- **Day/night cycle with time-based events** (Animal Crossing, Runescape): terrain/lighting exists but no time-of-day-driven gameplay. Defer.
- **Minigames** (Runescape minigames): needs dedicated systems. Defer.

---

## Guardrails

- New shared-contracts modules: zero engine/THREE imports (follows `quest-contracts.ts` header).
- No second owner for any mapping: one module owns each table; kind tables never coexist with a duplicate owner.
- Mutation-checked tests that fail when the behaviour returns (doctrine §6).
- Run `npm run type-check`, `npm run validate:architecture`, `npm run validate:authority`, and touched tests before declaring any task done.
- Layer order is law: `0-foundation < 1-kernel < 2-systems < 3-network < 4-routine`; `client/src/assets/` is layer-null. Shared-contracts is below all client layers.

---

## Recommended order

1. Task 1 (quest conditions) — lowest risk, pure data.
2. Task 2 (spawn params) — small, real authoring gap.
3. Task 3 (lootable containers) — builds on `loot-drop-render`.
4. Task 4 (bestiary) — data + unlock logic.
5. Task 5 (player respawn anchor) — touches save/load.
6. Task 6 (bank system) — core MMO economy, pure data.
7. Task 7 (player trading) — builds on bank/inventory concepts.
8. Task 8 (gathering skills) — new skill loop parallel to combat skills.
9. Task 9 (friends list) — social foundation, pure data.
