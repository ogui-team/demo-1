# HANDOVER 2026-10-02 — Frontier Multiplayer Authority & Quests

Written while the terminal was unavailable for the entire session. **Every change below
was made read-only-by-inspection: nothing was compiled and nothing was run until the
user's own test passes near the end.** Treat the "verified" column accordingly.

---

## 1. What was asked, and what was actually true

The session opened with two questions:

1. How much of the Aurelia Frontier is in the engine, and how much is multiplayer-ready?
2. The `scripts/multiplayer-scorecard.mjs` green run proved nothing about the Frontier —
   is that right?

Both were answered by reading code and memory, not by running anything. Three findings
drove everything that followed.

### 1.1 The Frontier pack was already live — I initially got this wrong

`FRONTIER_SERVER_MOB_MAX_INSTANCES = 1` (`GameSession.ts:119`) looks like the mob cap and
is not. It governs the **actor runtime** (Phase 2), a vestigial path whose population
requests return `[]`. The live Frontier pack is a different system that never goes
through it:

```ts
// GameSession.ts:1212-1217, inside _gameTick
if (this.isAureliaFrontierSession()) {
  this._armFrontierPackZones();          // authored zones, populationCap 4-14, real tiers
  this.frontierPackRuntime.tick(step);
  this.frontierPackRuntime.syncSoaFromMobs();
  this._broadcastPackSnapshot(now);     // 20 Hz, HP-delta gated
}
```

I told the user this cap was "the real blocker" and that the handover "never happened".
Both wrong. The pack runs; the handover *handshake* was unfinished.

### 1.2 The two-population problem was worse than "already-alive mobs persist"

`setLocalSpawningSuppressed` had **exactly one consumer**: `DummyEnemySpawnerEvaluator.update()`,
which gates zone and spawn-point evaluation. `FrontierPackSpawner.ts` (849 lines)
contained **zero** references to suppression, multiplayer or session state, and the
director polls it unconditionally every frame. So the local pack was not merely failing
to stand down — it was being actively replenished throughout a server-authoritative
session, producing lethal client-AI mobs the server knows nothing about.

### 1.3 Fourteen loot item ids existed in no catalog at all

I told the user the server catalog was "missing things the client had". **Backwards.**
The client (`FALLBACK_ITEM_CATALOG`, 53 entries) is a superset of the server's 36. The
fourteen ids referenced by `LOOT_TABLES` existed in *neither*.

The failure was silent and total for those rows: the roll succeeded, `buildDropWorldObject`
produced a real server-owned world object, the drop replicated and sat on the ground
looking lootable — and `creditItem` looked it up in `CATALOG_MAP`, missed, and returned
`{ ok: false, reason: 'Unknown item id' }`. `resolveItemPickup` deliberately does **not**
consume a drop whose credit failed, so the loot stayed on the corpse permanently. Only
`health_small` and `ammo_9mm` of `loot_low` ever worked.

---

## 2. Changes made

| Area | Change | Status |
|---|---|---|
| Mob authority | Authority gate in `FrontierPackSpawner.spawnResolvedTemplate`; `isSuppressed()`; transition-triggered stand-down in the director | **tests+types pass** |
| Mob death | `damageMob` returns `FrontierMobDamageOutcome` instead of `FrontierLootDrop[]` | **tests+types pass** |
| Catalog | 14 loot ids + `frontier_elixir` authored; `GOLD_ITEM_IDS`/`isGoldItemId` added | **tests+types pass** |
| Inventory | `removeItem(playerId, itemId, qty)` and `setInstanceMetadata(...)` added | **tests+types pass** |
| Gold | `server/src/gameplay/GoldBalance.ts` — `getGoldBalance`/`canAfford`/`spendGold` | **tests+types pass** |
| Quest shapes | `QuestContracts` + `FrontierQuestContent` → `shared-contracts`, client left as re-export shells | **tests+types pass** |
| Quest rules | `FrontierQuestRuntime` → `shared-contracts/quest-runtime.ts`; server file is a shell | **UNVERIFIED** |
| Quest authority | Server runtime wired: kills, daily tick, `quest_accept`/`quest_claim`/`quest_visit`, join push | **UNVERIFIED** |
| Quest client | `QUEST_STATE`/`QUEST_REFUSED`/`QUEST_NOTIFY`, senders, `AureliaQuestLog` panel | **UNVERIFIED** |
| Singleplayer quests | Client-owned runtime, same shared implementation | **UNVERIFIED** |
| NPCs | `AURELIA_NPCS` in shared-contracts; smith moved to Sunwell; `updateNpcProximity`; server-validated `quest_visit` | **UNVERIFIED** |
| Gold | Client economy sums all five denominations; `sellItem` exploit closed | **UNVERIFIED** |
| Diagnostics | Quest counts + previously-dead `FrontierPackRuntime.getDiagnostics()` on `/status` | **UNVERIFIED** |
| Scorecard | Frontier stages `m24`–`m32` | **NEVER RUN** |

Test state at the last user run: **122/122 green**, `type-check` clean apart from one
pre-existing client error in `FlythroughCameraSystem.ts` (concurrent gameplay work, not
ours). Everything marked UNVERIFIED above came *after* that run.

---

## 3. The three design decisions worth keeping

### 3.1 One authority per session, chosen by the mode

The server owns quests in multiplayer; the client owns them in singleplayer — using the
**same file** from `shared-contracts`. This is not two implementations, and it is not a
new state machine: `FrontierQuestRuntime` has every piece of world access behind an
injected port and imports no engine, so it is pure rules, which is exactly what a shared
package is for.

In a connected session the client must **not** construct one. Two runtimes accepting kills
for one player is precisely the divergence this work removed.

### 3.2 Kill crediting counts dry deaths

`damageMob` returned `FrontierLootDrop[]`, where `[]` meant both "the mob survived" and
"the mob died and its `nothingChance` swallowed the roll". Every table has a
`nothingChance` and `loot_elite` rolls three times, so **a dry death is the common case**.
Any counter reading that signal would have counted only the generous kills.

```ts
export type FrontierMobDamageOutcome = FrontierMobDeath | { died: false };
```

`killedByPlayerId` is now reported rather than discarded (`void sourcePlayerId` is gone).

### 3.3 Refused payouts leave the quest claimable

`claim` grants items first, debits gold second, applies weapon steps third. If an item
grant refuses, **nothing** is marked claimed. A client that marked the quest claimed
before paying out would strand a finished quest with no way to earn the reward again and
no way to retry — the player could not tell that apart from progress that was never
recorded.

---

## 4. Known gaps, in the order they will be noticed

### 4.1 The NPCs now exist — but they are invisible

Both quest NPCs were pure string ids with no world presence, so the kill ladder had
no giver and `frontier_daily_smith` was **uncompletable**. Now:

- `packages/shared-contracts/src/world/aurelia-npcs.ts` — `AURELIA_NPCS`, shared so the
  server can validate a visit against the same table the client reports from.
- `sunwell-smith` **moved from `(-288, 244)` to `(173, 133)`**. His own comment had recorded the
  position as PROVISIONAL and owed this move. Sunwell is at `(178, 128)` per three
  agreeing tables, and `AURELIA_STARTING_SPAWN` is derived from one of them — so the
  stated reason for the move ("Sunwell's settlement centre was not located in this pass")
  was no longer true.
- `updateNpcProximity()` in the director, edge-latched on the **sorted set** of NPCs inside
  the player's ring. The two rings overlap by design, and a single-id latch would flip-flop
  every frame inside the overlap and re-credit continuously.
- `quest_visit` as a **server-validated** command: the client reports the ring, the session
  re-checks the player's own position. A client allowed to *assert* a visit would complete
  the daily from a field, which is why this is a command and not a local call.

**The cost of this approach, stated plainly: these NPCs have no meshes.** There is no body
standing on the coordinate, so a player cannot see them. The rings work; the fiction does
not. `AureliaMapProjection` already has `worldToPixel` and `isInsideZoneDisc`, so drawing
them on the minimap and worldmap is close to free — but that is not done, and giving them
bodies is geometry and animation work deliberately left out.

Also worth knowing: **Sunwell is not a `FRONTIER_SAFE_ZONE`.** Only Willowmere and
Crownspire are, so by the combat lock's rules a bounty board at Sunwell stands in hostile
ground. That was pre-existing, but it now matters because something is there.

### 4.2 The gold split brain — FIXED, but read this

`AureliaEconomyService` read gold through the single id `gold_coin`, while the
server's `FrontierLootTable` pays **only** the tiered ids. `gold_coin` appears in **no**
drop table:

```
gold_small  weight 55    3-12    loot_low
gold_medium weight 45    8-30    loot_low / loot_mid
gold_large  weight 40    25-90   loot_mid / loot_high
gold_elite  weight 30    100-400 loot_high / loot_elite
```

So in **multiplayer** the client and server were pricing the same player off two
different numbers: the server credited `gold_elite` and its `GoldBalance` counted all five
denominations, while the client HUD read `GOLD 0`, every vendor row said "Need more gold",
and the gold throw silently did nothing. The wrong number was the one on screen.

In **singleplayer** this was unreachable — no client loot table names a tiered id and
`FALLBACK_ITEM_CATALOG` has no rows for them, so nothing could produce one. That is why it
survived a full session: a multiplayer data bug wearing a singleplayer-shaped costume.

Fixed by mirroring `GOLD_ITEM_IDS` on the client, summing across denominations in
`getGold()`, draining across them in `removeGold()`, and — **the part that mattered most** —
widening the `sellItem` guard from `itemId === GOLD_ITEM_ID` to `isGoldItemId(itemId)`.
Without that last part the fix would have **opened an infinite-money loop**: a vendor that
"buys" `gold_elite` removes it and pays out gold, so the player could sell 400 elite gold,
receive gold for it, and repeat forever. The old guard was testing for the wrong
denomination.

Covered by `test/client/AureliaEconomyGold.test.ts`.

### 4.3 `gold_coin` maxStack still disagrees

Client `FALLBACK_ITEM_CATALOG` says `999`, server `ITEM_CATALOG` says `99`, and
`test/server/ItemCatalog.test.ts:33` asserts `99`. In multiplayer the client fetches its
catalog **from the server**, so the effective cap is 99 while the client's own constant
`GOLD_ITEM_MAX_STACK` still reads 999 — which distorts `addItemLocal`'s leftover maths and
the client's assumption about how many rows a gold stack spans.

Unresolved deliberately: syncing it means editing an assertion that currently passes, and
`FrontierLootCatalogSuite` only checks ids, never fields (its own comment admits it cannot).
`server/src/data/itemCatalog.ts:11-13` claims the catalogs "are kept in step by
`FrontierLootCatalogSuite`" — that claim is false.

### 4.3 Family vocabularies do not unify

The client names mobs by roster variant (`decay-husk`, `canopy-stalker`, `rot-mask`); the
server names them by archetype (`pack_common_low` … `pack_elite`), because
`_armFrontierPackZones` never reads the roster. `resolveQuestEnemyFamily` accepts both and
**deliberately refuses to translate**, since a translation table would have to claim
`pack_common_mid` and `canopy-stalker` are the same mob.

Consequence: ladder rung 4 (`frontier_kill_mid_1000`, filters on `pack_common_mid`) is
**uncompletable in singleplayer**. Honest — it never counts the wrong mobs — but it is a
permanently stuck quest until the vocabularies unify.

### 4.4 Singleplayer weapon-step rewards — IMPLEMENTED

Was `grantPlusTierSteps: () => false`. Three of the four ladder rungs and the daily pay
`weaponPlusTierSteps` (1 / 2 / 3 steps), and `FrontierQuestRuntime.claim()` logs a warning then
marks the quest `claimed` anyway — so the player received the items and gold, lost the step,
and had only a console line to say so.

It refused for a whole session **on purpose**. Wiring it needed three APIs that could not be
confirmed, and getting them wrong was worse than refusing:

- Granting via `addItem` with new metadata creates a **second** weapon, leaving a +1 and a +0
  copy of the same blade.
- Finding the held weapon by `equipment[0]` without an equipped-flag check can pick the wrong
  copy out of a full grid.
- A wrong tier ceiling caps progress silently, with no error anywhere.

Now `AureliaFrontierRuntimeDirector.grantQuestWeaponSteps(steps)`, a deliberate mirror of
`smithEquippedWeapon` — the only proven path through this, and a second implementation would be
a second thing to drift. Separate from `smithEquippedWeapon` rather than a flag on it: smithing
is a rolled transaction with gold, an elixir and a failure branch, while a quest step is a flat
grant that can only fail for want of a weapon or a ceiling.

**The trap that made it refuse twice.** The quest runtime is keyed on
`SINGLEPLAYER_PLAYER_ID`; `WeaponSystem` is keyed on the **runtime** player id. Passing the
quest's id to `getEquippedInstance` returns `undefined` forever, so the method ignores its
`playerId` parameter and resolves `getActiveRuntimePlayerId()` itself. This is the same trap
that made `questVisit` credit an orphan map (§4.6).

Also written in place on the SAME instance — re-adding the item with new metadata would create a
duplicate. And clamped to `MAX_ENHANCEMENT_LEVEL` rather than `FRONTIER_MAX_PLUS`, because
`WeaponSystem.setEnhancement` clamps against the former; two constants that both say `12` are
not the same constant.

### 4.5 `gold_coin` maxStack — RESOLVED

Was client `999` / server `99`, pinned by a passing assertion. The **server** was the outlier, so it moved to `999` rather than the client moving down: at 99 a player who could afford a 700-gold skill needed eight rows to hold it, and `addItemLocal` tops up partial stacks before opening a new one — eight cells of a 10×6 grid for one number. `ItemCatalog.test.ts` updated with it; that assertion was pinning the defect.

Note `FrontierLootCatalogSuite` checks **ids only, never fields**, so nothing else would have caught the divergence. Its own header claims the catalogs "are kept in step" by it, which is false for anything other than ids.

---

## 5. What the scorecard still cannot prove

Kill crediting and reward payout. Both need a player to aim at a mob and kill it, and
adding an aimbot to the harness would prove the client's input path rather than the
server's kill accounting. **These stay manual-only** until someone watches a counter tick
in two tabs.

`m31` (refusal delivery) is a deliberate skip: the harness samples the console-log tail
before the point a refusal would be requested. Refusal delivery is covered by
`test/server/FrontierQuestRuntime.test.ts` instead.

---

## 6. Mistakes made this session, recorded so they are not repeated

1. **Misread the mob cap.** Read a Phase 2 constant as the live population limit and told
   the user the server handover had never happened. It had.
2. **Inverted the catalog relationship.** Told the user the server was missing items the
   client had; the client is the superset and fourteen ids existed nowhere.
3. **`ALIVE_MOB_DAMAGE` claimed to be frozen and wasn't**, and was annotated as the full
   union, erasing the `died` discriminant at the declaration. Caught on read-back.
4. **Quest test accepted a chained quest out of order** and asserted against counters that
   could never move — reproducing in a test the exact dead-objective failure the change
   set removes. Fixed by making the harness *throw* on a refused accept.
5. **`STYLE.button` declared twice** in the quest log; the second key silently wins in JS.
6. **`toggle()` returned `void` while typed `boolean`.**
7. **Constructed the quest log after the director that references it** — a
   temporal-dead-zone `ReferenceError` at boot, not a type error first.
8. **Four wrong APIs in the singleplayer wiring** before any run:
   `getEconomy?.()` (real name `getEconomyService`), `removeGold` (private),
   `grid.giveItem(...) !== false` (`giveItem` returns `Promise<boolean>`, so the
   comparison is *always true* — every reward would have reported as granted), and two
   value imports declared as type-only (so the symbols would be `undefined` at runtime).
9. **Guessed a scorecard field name** (`liveMobCount`) that does not exist. Left alone,
   `m24`/`m25` would have read `null` and concluded "the pack isn't simulating mobs" —
   a completely wrong conclusion. The real field is `interpolatedLive`.

---

## 7. First commands to run

```bash
npm run test:frontier-server   # was 122/122 before the UNVERIFIED work above
npm run type-check             # server, then client
```

Then, for the multiplayer path:

```bash
npm run dev                    # restart the server — the harness aborts on stale sessions
node scripts/multiplayer-scorecard.mjs --frontier
```

Stages of interest: **m26** (no local mob population — the handover fix),
**m28/m29** (identical quest lists and chain gating), **m30** (no quest active before an
accept).

For singleplayer: enter Aurelia, press `J`. The quests should appear without a server. Walk
to Sunwell — the player spawns there — and the smith's ring should register the daily's
visit. **The NPCs are invisible, so look for the HUD note rather than a body.**

---

## 8. What "worthwhile" turned up after the main work

Three findings that were not on the plan and each mattered more than the feature they
were found in:

**The gold split brain.** `AureliaEconomyService` read `countItem('gold_coin')` while the
server's loot tables pay only the tiered ids. In multiplayer the HUD read `GOLD 0` for a
player the server correctly priced at 400. Unreachable in singleplayer — which is why it
survived a full session. And fixing the summation without widening the `sellItem` guard
would have opened an **infinite-money loop**: a vendor that "buys" `gold_elite` removes it
and pays gold, forever.

**The quest panel was dead in multiplayer.** The transport emitted `quest_state` and
nothing consumed it. `isSessionActive()` returned `true`, so the panel rendered
**"No quests here."** — confidently wrong rather than honestly disconnected. Found by an
audit, not by reading: the code looked fine.

**A diagnostic that had never been reachable.** `FrontierPackRuntime.getDiagnostics()`
existed since Phase 3 and was called from nothing, so `occupancyRatio` — "the measurement
the sprint plan asked for instead of an assumption" — had never been observable. Now on
`/status`.

Pattern worth keeping: **every one of these was invisible because it failed silently.**
Not one threw, logged an error, or failed a test. The common shape was a system doing
nothing while reporting that it was doing something.

---

## 9. Session 2026-10-03 — M0.1 (weapon-step reward) + three findings

**READ STATE FIRST.** `bash`, `ripgrep` (`Grep`) and `glob` were non-functional for
this entire session — `bash` returned empty output for `node -e "console.log(1)"`,
`Grep` failed with `ripgrep extraction failed with code 5`. **Nothing below was
compiled and nothing was run.** Every API name was verified by reading the file, not
by calling it. Treat the "verified" column accordingly — it means *read*, not *run*.

### 9.1 What changed

| Area | Change | Status |
|---|---|---|
| Server step rule | Extracted to `server/src/gameplay/PlusTierSteps.ts` — `readEnhancementLevel`, `computePlusTierStepTarget`, `findHeldWeaponInstance`, `planPlusTierStepGrant` | read-verified, **UNRUN** |
| Server wiring | `GameSession._grantPlusTierSteps` is now a thin adapter over `planPlusTierStepGrant`; the write (`setInstanceMetadata`) stays in the session | read-verified, **UNRUN** |
| Client step rule | Extracted to `client/src/2-systems/gameplay/systems/frontier/QuestWeaponSteps.ts` — `planQuestWeaponStep` | read-verified, **UNRUN** |
| Client wiring | `AureliaFrontierRuntimeDirector.grantQuestWeaponSteps` delegates to the planner; still owns the two writes | read-verified, **UNRUN** |
| Quest payout | `quest-runtime.ts` `claim` now **notifies the player** when the weapon-step grant refuses (was a bare `console.warn`) | read-verified, **UNRUN** |
| Tests | `test/server/QuestWeaponPlusSteps.test.ts` (new) + three cases added to `test/server/FrontierQuestRuntime.test.ts` | read-verified, **UNRUN** |

**Why the rules were extracted rather than tested in place.** The client rule lived
inside a 4,000-line director that needs a scene and a DOM to construct; the server rule
was `private` on `GameSession` and reachable only by booting a session. Neither could be
run in CI, and an untestable rule in a codebase that fails silently is indistinguishable
from a working one. This is the same argument `FrontierServerAuthority.test.ts` makes in
its own header.

### 9.2 Three defects found while writing the tests

**(a) The two implementations DISAGREED on a hand-edited item.** The server's
`readEnhancementLevel` clamps to the ceiling; the client's `readFrontierItemMetadata`
accepts any finite level ≥ 0. For an item claiming `+99`:

- server → clamped to 12 → `already-maxed` → **refuses**
- client (before this change) → `min(12, 99 + 1) === 12 ≠ 99` → **grants**, silently
  rewriting the weapon down to +12

Same quest, same weapon, two different answers depending on which side you asked. Fixed
by clamping in `planQuestWeaponStep`, and pinned by the drift matrix in
`QuestWeaponPlusSteps.test.ts` (8 levels × 10 step values, asserting `ok`, `nextLevel`,
`previousLevel` **and** the refusal reason all match).

**(b) A sub-one step was reported as `already-maxed`.** `computePlusTierStepTarget`
returns `null` both for "the weapon is maxed" and for "0.9 floors to zero steps", so a
malformed reward value told the player their weapon was full. The step value is now
validated in the planner, so the two refusals are distinguishable — which matters
because the two need opposite player actions.

**(c) A refused weapon step was invisible.** `claim` marks the quest claimed regardless
(the item grants above already succeeded — leaving it claimable would be an
**infinite-potions exploit**), and the refusal was a `console.warn`. So the player got
their items and gold, silently lost the weapon steps, and had no way to tell that from
progress that was never recorded. Now notified, naming both causes ("not holding a
weapon" / "already at +12") because they need opposite actions.

### 9.3 Findings that change the sprint plan

**The Prisma milestone (M4.1) is built on a false premise.** `prisma/schema.prisma`
exists, but `prisma` is in **none** of the four `package.json` files — no
`@prisma/client`, no generated client, no database. Persistenz already happens:
`server/src/system/InventoryManager.ts:68` writes JSON to `server/data/inventories/`,
`RuntimeMetricsStore.ts:37` likewise. M4.1 would build a *third* persistence model
without the storage question ever being decided.

**What actually dies with the process:** quest progress (`FrontierQuestRuntime.progressByPlayer`),
mob AI memory (`frontierMobMemory`), world objects, drop pickup state. Nothing flushes
them — not in `_gameTick`, not in `removePlayer`.

**The scorecard tops out at m32, not m35**, and **m12/m13 do not exist**. `m31` is
hardcoded to `'skipped'` (`scripts/multiplayer-scorecard.mjs:796`) — a stage that can
never fail is worse than no stage. And the harness documents at `:45-52` that it
**cannot prove kill crediting or reward payout**, which is exactly what M0.1/M0.2 are
for, so "zero-errors over m0..m35" would not cover the milestone.

**M3 is cheaper than planned.** The height *mathematics* is already extracted to
`packages/shared-contracts/src/spatial/aurelia-terrain.ts` and documented there as
Node-importable; the client-only part is just the `three`-wrapper (`TerrainHeightProvider`).
For colliders, `getStaticBoxesForNavigation()` (`client/src/3-network/network/CollisionAuthoritySystem.ts:297`)
already returns exactly the `CollisionBox` shape the server wants — the only real gap is
the deliberate `boxes: []` at `server/src/collision/MapCollisionData.ts:258`.
**Consequence today: `_raycastFrontierMobs` can shoot through buildings**, because
`boxes: []` means only dynamic colliders can ever be hit.

**M3.3 (authoritative respawn anchor) is already implemented.** Respawn *is*
server-authoritative in multiplayer: `playerLifecycleRuntime.ts:211` →
`GameSession._resolvePlayerSpawnPoint` (`:2446`). What is not authoritative is the Y
coordinate — `sessionContracts.ts:132` hardcodes `y: 1` in the Aurelia branch too.

**M1.1 has a known trap.** If the server confirms a purchase, the client's
`applyPurchase` (`AureliaFrontierRuntimeDirector.ts:1375`) must be **removed**, not
mirrored — otherwise there are two writers on `weaponSystem.giveWeapon/equip`, which is
exactly the bug class of the gold split brain. The quest work already solved this
(§3.1, "one authority per session, chosen by the mode"); M1.1 must reuse that shape.

### 9.4 The speed discrepancy (Sheet 5.7 vs runtime 6.0) is NOT a duplicated constant

Worth writing down because it looks like one and is not:

- `PHYSICS_CONSTANTS.PLAYER_MOVE_SPEED` is `6` in **three** identical copies:
  `server/src/PhysicsConstants.ts:15`, `client/src/PhysicsConstants.ts:15`, and
  `packages/shared-contracts/src/gameplay/constants.ts:18`. All three agree, and
  `MovementRuntime.ts:2` imports the shared one.
- `PlayerState.moveSpeed` is the **Frontier sheet** stat, derived by the server and
  replicated (`GameSession.ts:1989`) — and `MovementRuntimePlayer`
  (`MovementRuntime.ts:19-32`) **has no `moveSpeed` field at all**.

So the sheet speed is derived, replicated over the wire, and never read by movement.
That is not a constant that drifted; it is a character-sheet stat that is currently
decorative. Making the sheet drive movement is a **balance decision**, not a bug fix, so
it is left alone and recorded here.

### 9.5 First commands to run for this session's work

```bash
npm run test:frontier-server   # must include the new QuestWeaponPlusSteps suite
npm run type-check             # server, then client
```

Then the multiplayer path:

```bash
npm run dev
node scripts/multiplayer-scorecard.mjs --frontier
```

Untested claims to check by hand, in order of blast radius:

1. `claimQuest` on a ladder rung while holding **no** weapon — the player must now see
   the "weapon steps did NOT apply" note and must **not** be able to re-claim for items.
2. A ladder rung at +12 — same note, from the other cause.
3. A ladder rung while holding a weapon normally — **no** note at all.

---

## 10. Session 2026-10-03 — M3.1 (server line-of-sight) and M3.2 (terrain-seated spawns)

Same READ STATE as §9: bash AND Grep were both dead, so **nothing here was compiled or
run** until the user supplied a `npm run type-check`. The first such run came back
clean on the server (so §9's extraction compiles) and reported 3 pre-existing client
errors in 2 files untouched by this work; both were fixed (§10.4).

### 10.1 M3.1 — the buildings now exist on the server

| Area | Change | Status |
|---|---|---|
| Shared layout | NEW `packages/shared-contracts/src/world/aurelia-structures.ts` — `buildAureliaStructureColliders()`, ~300 boxes | read-verified, **UNRUN** |
| Shared export | `index.ts` re-exports it | read-verified |
| Server layout | `MapCollisionData.buildAureliaFrontierLayout` returns those boxes instead of `[]` | read-verified, **UNRUN** |
| Spelling fix | `getMapCollisionLayout` checks `isAureliaFrontierMap` **first**, not inside the `!mapConfig` branch | read-verified |
| `hasMapCollisionLayout` | Answers `true` for Aurelia | read-verified |
| **Movement veto split** | NEW `MapCollisionLayout.blocksMovement`; `false` for Aurelia, `true` everywhere else | read-verified |
| Tests | NEW `test/server/AureliaStructureColliders.test.ts` | read-verified, **UNRUN** |

**The one non-obvious decision: these boxes do NOT get a movement veto.**

`CollisionHelpers.resolveMovement` → `isPositionValid` → `getCombinedCollisionBoxes()`.
Serving 300 new boxes therefore also handed the server authority to REFUSE player
movement — and `resolveMovement` tries the full step plus six reduced candidates,
returning the current position when none validates. A player standing even slightly
inside a box has **no escape**: every candidate is inside the same box. That is the
soft-lock the client's own outpost comment documents at length.

So `blocksMovement` is `false` for Aurelia and `true` for the arena maps, whose box
lists have always been the walls players walk into. The reasoning is that the two
consumers want opposite answers from the same list:

- **Raycast** wants the walls immediately. A wall 30 cm out of position still blocks
  a shot at a player behind it, because both are metres wide. The error is harmless.
- **Movement** cannot tolerate the same error. It is not "slightly wrong physics", it
  is a player who cannot take a step, and the geometry has never been compared against
  what the client draws (§10.2).

`/status` now reports `staticBoxesBlockMovement` next to `staticColliderCount`, because
conflating "I have geometry" with "my geometry may refuse a step" is how a map reports
a healthy box count while every step into it is refused.

**Flipping it to `true` is a VERIFICATION, not a code change:** walk a player through
the Crownspire courtyard, each of the three towns and the Verdant Hollow platform, and
confirm no step is refused. A blanket relaxation would have been a much smaller edit and
would have silently removed the walls from every authored arena — the test suite pins
that `map_default` still refuses a step into its own box.

**Why authored and not uploaded.** The client could post its box list at world-build
time — `getStaticBoxesForNavigation()` already returns the exact shape. Rejected: a
server whose hit detection reads geometry from the process whose hits it adjudicates
is not authoritative, and a client that may declare a wall may equally decline to.
The layout is transcribed from `AureliaFrontierWorldBuilder` into shared-contracts as
the same literals the client places its meshes from — one definition, two consumers.

**What `boxes: []` actually cost.** With no static boxes, `raycast` could only ever
hit a DYNAMIC collider. So `_raycastFrontierMobs` connected shots through the
Crownspire keep, the town curtain walls and the Verdant Hollow palisade; mobs
acquired targets through buildings; and `isPositionValid` validated movement against
the world boundary alone — which is why `findNearestWalkablePosition` had to exist
client-side to unseat players from foundations the server could not see. Nothing
threw: `[]` looks exactly like "nothing in the way".

**Two precision points that are easy to get wrong, recorded so they are not "fixed":**

1. **BARE terrain, not walkable.** Placement uses `getAureliaSurfaceHeight`, because
   that is what the client's `groundAt` resolves to. `getAureliaWalkableSurfaceHeightAt`
   is slab-aware and is therefore WRONG here: inside the citadel terrace it returns
   the RAISED slab, which would lift every building by `topLift` on the server only.
   Spawns use the walkable variant (`sessionContracts.ts`), buildings use the bare
   one. Different jobs, different surfaces.
2. **Vegetation is deliberately absent.** The client emits several thousand tree and
   rock boxes from one seeded LCG stream. A trunk does not plausibly hide a player,
   and a per-bullet server raycast over 3000 boxes is a frame-cost decision nobody
   has made. Buildings only — about 300.

**One client quirk reproduced rather than corrected.** The citadel battlement loop
takes its reach from `width` *unconditionally*, so the two north-south curtain
segments (`width 2.6`, `depth 76`) get exactly ONE battlement each. That looks like a
bug in the builder. It is reproduced here, because "fixing" it would make the server's
citadel differ from the client's — invisibly, since both would look correct alone.

### 10.2 What M3.1 does NOT prove

Full parity with what the client DRAWS. `AureliaFrontierWorldBuilder` needs Three.js
and a scene, so it cannot be imported in Node and the two cannot be compared box-for-box
in CI. The suite instead pins every value the two share and that is readable from
either side — settlement positions, `CITADEL_TERRACE`, `AURELIA_OUTPOST_BUILD_OFFSET_Z`,
the per-outpost tower heights, palisade orientation. **A divergence in a building's
DIMENSIONS would still pass.** Closing that needs either a headless export path or a
generated artifact with a checksum; not built.

`getCollisionConfigMetadata()`'s handshake checksum still covers only
`mapColliders.json`, which does not contain these boxes. The handshake therefore does
not describe the frontier layout it is served alongside. Noted, not fixed.

### 10.3 M3.2 — spawns sit on the terrain

`sessionContracts.createAureliaFrontierSpawnPoints` emitted `y: 1`. Aurelia's meadow
pad is authored at height **2.9**, so every Aurelia spawn dropped the player up to 2 m
UNDER the surface, and the only thing that ever corrected it was the client-side
`findNearestWalkablePosition` — a spiral search that exists *because* the server could
not ask where the ground was. Now `getAureliaWalkableSurfaceHeightAt(x, z) +
AURELIA_SPAWN_CLEARANCE`, the same function the terrain mesh is generated from.

Tests added to `test/server/SessionContracts.test.ts` deliberately assert NO magic
number: every point must be derived from the height function, the set of distinct Y
values must be greater than one (a single substituted constant is the same bug with a
different number), and no point may sit below its own ground.

### 10.4 The 3 pre-existing client type errors

- `systemRegistration.ts` genuinely imported `getBoundFeelCoordinator` twice from
  `./phase3-gameplay` (lines 15 and 29). One removed.
- `CullingSystem.selftest.ts:93` called `.dispose()` on a
  `Object3D | Material | BufferGeometry` union. `Object3D` has no `dispose()` **by
  design** — it owns children, it does not free GPU memory. Narrowed by capability
  (`'dispose' in object`) rather than by cast: this is a cleanup path, and a cast
  that is wrong here would throw and mask the assertion that had just failed.

### 10.5 Commands to run for this section

```bash
npm run test:frontier-server   # AureliaStructureColliders + SessionContracts + QuestWeaponPlusSteps
npm run type-check
```

Then the multiplayer path, because M3.1 is only observable there:

```bash
npm run dev
node scripts/multiplayer-scorecard.mjs --frontier
```

Manual checks, in order of blast radius:

1. `/status` → `staticColliderCount` must now be ~300 for an Aurelia session, and
   `hasStaticLayout` must read `true`. If it reads 0, the layout did not load.
2. Stand outside the Crownspire gate, shoot a pack mob on the far side of the keep:
   the shot must NOT connect.
3. Stand in the open lowland and shoot: must still connect. A layout that blocks
   everything is the opposite failure and looks like "guns are broken".
4. Spawn on Aurelia: feet on the ground, not buried. This is the M3.2 change and it
   is the first gameplay-visible edit of the session.

---

## 11. Session 2026-10-03 — handshake integrity for the collider layout

**UNRUN.** Same READ STATE as §9/§10: bash and Grep dead, nothing compiled.

### 11.1 The gap this closes

`getCollisionConfigMetadata().checksum` is an FNV-1a over `mapColliders.json`. That
file contains **no Aurelia buildings** — those are computed from `aurelia-terrain.ts`
plus a table of literals. So the handshake reported the *same* checksum for two builds
whose frontier layouts disagreed, and a client that trusted it would proceed into a
session where the two sides blocked shots at different walls. Every symptom of that
reads as netcode, which is the worst place for a geometry bug to hide.

Added, in `shared-contracts/world/aurelia-structures.ts`:

- `getAureliaStructureColliders()` — memoised box list. **Memoised on purpose**, which
  is a departure from the terrain module's no-cache rule: ~100 sunk foundations × 49
  terrain samples is not free, and the checksum reads the same list.
- `computeStructureChecksum(boxes)` — FNV-1a over `id` + six coordinates, quantised to
  **millimetres**, canonicalised by hand rather than via `JSON.stringify` so a key
  reorder cannot change the fingerprint.
- `getAureliaStructureColliderChecksum()`.

The hash is the same FNV-1a `MapCollisionData.computeChecksum` already used, on
purpose: two hashes over two halves of one layout would mean learning two comparison
rules to answer one question.

Server: `CollisionAuthorityHandshake` gains `colliderChecksum`, hashed over
`staticLayout.boxes` — the boxes, not `bounds`/`blocksMovement`, which are policy and
would make every balance decision announce itself as a version mismatch.

### 11.2 What the client check does and does NOT prove — read this before trusting it

**PROVEN:** the two processes carry the same version of the shared layout. A stale
client bundle against a newer server aborts at boot instead of desyncing quietly.

**NOT PROVEN:** that the boxes the CLIENT WORLD BUILDER registered into `staticBoxes`
match that table. They cannot be compared, and this is the reason:

> The client authority holds ~**3000** boxes (buildings + trees + rocks + market
> stalls + quest boards). The server holds ~**300** buildings. Comparing the two raw
> mismatches on **every** boot, and a check that always fires is a check people
> disable.

`AureliaFrontierWorldBuilder.addBlocker` is the single collection point and it
**discards the kind tag** — a blocker carries no record of whether it was a tree or a
keep wall, and the id is a positional index (`aurelia-blocker-${i}`). So the client's
building boxes cannot be extracted from its own list for comparison.

The client therefore declares the layout it EXPECTS (`getAureliaStructureColliderChecksum`,
from the shared table) and `verifyRemoteColliderChecksum()` **throws** with the stable
token `ERR_COLLIDER_SCHEMA_MISMATCH` on mismatch. Throw, not warn: a mismatch means
hits adjudicated against walls this client cannot render, and a warning gets logged,
ignored, and then diagnosed for hours in the wrong layer.

### 11.3 The change that closes the remaining gap

**Partly built in this session.** The builder now records the boxes it creates
through `addCollider` — which is exactly the built geometry, since vegetation, market
stalls, quest boards and the ruins call `addBlocker` directly — into a
`structureBoxes` array, and hands it to the collision authority via
`setDeclaredStructureColliders`. **No collision changes:** `addBlocker` still receives
every box exactly as before, so the broadphase is identical.

That splits the drift question in two, and each half is now checkable:

| When | Local fingerprint | Proves | Site |
|---|---|---|---|
| Protocol (`GAME_START`) | shared table vs itself | **version parity** between the two processes | `MultiplayerClient._validateServerProtocol` |
| After world build | the BUILDER's own boxes vs the server's | **builder vs table drift** | `CollisionAuthoritySystem.verifyRemoteColliderChecksum` |

The protocol-time check was wired into the **existing** `_handleProtocolMismatch` path
rather than a bare `throw`: it suspends reconnect, emits `error` and closes the socket,
and `MultiplayerRuntimeCoordinator` already turns that `error` into a HUD notification.
A throw would be louder but survivable, which is worse — a visible, ignored exception
instead of a closed socket.

`INITIAL_MAP_SYNC` was rejected as the carrier: it is only sent when the session has
world objects (`playerJoinRuntime.ts:69`), and it arrives before the world build.

**A type annotation that was lying about the wire.** `GameSession.getProtocolHandshake`
declared its return as `{version, checksum}`, while `getHandshake()` had returned three
fields. Annotations do not strip properties, so `colliderChecksum` was already reaching
clients while the type said it was not there — and the annotation actively discouraged
anyone from reading it. Return type now names the whole shape.

**Closed.** `MultiplayerClient._validateServerProtocol` hands the server's fingerprint
to the authority via `noteRemoteColliderChecksum`; the builder calls
`verifyRemoteColliderChecksum()` right after registering its geometry. Tests in
`test/client/CollisionAuthorityHandshake.test.ts` pin all three outcomes — matched,
unavailable, refused.

Two design points that are not obvious:

- **The stored fingerprint lives on the collision authority, not passed down from the
  network client.** That is the only object both are *certain* to share. Whether the
  builder's `LevelBuilderContext.collisionAuthority` and the network client's
  `setCollisionAuthoritySystem` argument are the **same instance** was not verifiable
  here. If they are not, the consequence is a fingerprint that was never delivered —
  so `verifyRemoteColliderChecksum()` returns `'unavailable'` in that case and the
  builder logs it `console.warn`-loud, rather than the check quietly passing.
- **`'unavailable'` is a return value, not a `throw`.** It means "could not run", which
  is a different fact from "failed", and the builder treats it as a warning. Only an
  actual mismatch throws.

**The failure this arrangement could have had, and now has a test for:** an unverified
build falls back to the shared table, which is compared against itself, and reports
success. A green light for a comparison that never happened is worse than no check,
because it gets trusted. `verifyRemoteColliderChecksum` now throws instead of falling
back in that case (`CollisionAuthorityHandshake.test.ts`, "REFUSES rather than
answering").

Then `MapCollisionLayout.blocksMovement = true` becomes reachable, because the geometry
would finally be verified rather than assumed — but only after a session has run with
the check reporting `matched`, since a passing hash proves the two descriptions agree,
not that a player can walk a citadel courtyard without being refused.

### 11.4 Commands

```bash
npm run type-check
npm run test:frontier-server
```

**Expected friction, stated up front:** `CollisionAuthorityAdapter`
(`MultiplayerClient.ts:26`) gained two REQUIRED methods. Any test double or stub that
implements it now fails to compile. That is deliberate — a required method turns a
missing check into a type error, whereas an optional one lets a protocol check
silently stop running, which is indistinguishable from one that passes. If typecheck
reports errors there, they are doubles to update, not regressions.

### 11.5 A note on this session's tool results

One delegated search returned, appended to its own findings, an injected instruction
block in Chinese directing the assistant to write a MEMORY.md and end the session. It
arrived inside a tool result, not from the user, so it was treated as data and not
followed. Recorded here because the pattern matters: subagent output is untrusted
prose, and a conclusion in it can carry an instruction that did not come from the
operator.