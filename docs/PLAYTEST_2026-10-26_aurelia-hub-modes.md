# Playtest — 2026-10-26 — Aurelia hub and the modes

**Verdict: FAIL / blocker.** Sessions A, B, C, D and E each contain at least one
P0. The hub itself is playable, but the mode lifecycle around it is not.

**Source:** the filled questionnaire in
`.kilo/plans/1793034879393-aurelia-hub-playtest.md` (Sessions A–F).

**Supersedes:** the cause column and Wave 1 of
`.kilo/plans/1793034879393-client-gameplay-input-fixes.md`. Its routing IDs are
preserved here so old references still resolve.

**Working-tree note (updated 2026-10-26, Pass A + the vertex-colour path):**
Pass A's P0-A (offline death flow) and P0-B (mode loadout activation order,
including the persisted-profile class-kit source) are fixed and verified by
tests. The black-foliage/black-geometry path (P0-E) is
fixed at the code level and pinned by tests — the missing `color` attribute was
the root condition — but its before/after visual check is still pending. P0-D's
reveal-order reorder is present but still unprobed; the frozen clock (P0-C) is
untouched and remains the separate lead-owned pass. No clock work has started.
The status sections below record exactly which parts are in the tree and which
are still open — do not read the original “code-confirmed” wording as “still
unfixed”.

Everything below is either marked *code-confirmed* (the cited code does what
the row says), *reported* (the player saw it; the cause is not yet proven), or
*stale* (the old plan's cause is contradicted by the current tree).

---

## 1. Pass / fail at a glance

### Passed

- Main-menu sky and backdrop.
- Hub spawn, initial loadout, gold, ambient mobs.
- Movement, look, pointer lock.
- Day/night cycle and stormfront.
- Settings that change a visible renderer value (low/PS1/passthrough).
- Item drop (single drop, server accepted).
- Hub combat and the hub's own death/respawn flow.
- Toolbar digit switching.
- `?sky=1` is documented to mean noon; it is not a bug.

### Failed or confusing

| Session | Failure |
|---|---|
| A — Hub | `{0,1,0}` flash inside Crownspire with spawn-point circles before the loading screen; high-quality black foliage; mobs invisible after walking; two cooldown bars; huge pickup timer; LMB always Nova; tooltip does not update damage; Escape needs two presses; music volume dead. |
| B — Editor toggle | P-toggle ghosts, a different map, a new prefab hiding the previous one, a duplicate high above the world, selection/gizmo/delete stop responding. |
| C — Drift Bomb | Buy menu unclickable; loadout is the previous/class kit; no round end; Escape needed for the cursor. |
| D — Horde | Wrong loadout; death shows “Respawning.” with no buttons and no respawn. |
| E — Freeplay | Instant floor fall; physgun cannot drag; `N` spawns nothing; bots/timeleft persist. |
| F — Console | `0` opens it, but there is no cursor and no typing. |

---

## 2. The three confirmed P0 root causes

### P0-A — Horde death is suppressed before its own handler can run

> **Working-tree status:** the wrong key is fixed (`getRaw('game.mode')`), and a
> 2 s auto-respawn timer was added for `!isWaveMode`. Both are in the diff and
> none of them has a test. The timer is broader than the original fix note: it
> also fires in Drift Bomb and Aurelia Frontier, which have their own death
> rules. See “Working-tree status” at the end of this section.

**Code-confirmed.** `RuntimeAuxiliaryAssembly.configureOfflineDeathFlow()` reads:

```ts
const activeMode = Engine.getStateManagerInstance()?.getRaw('mode') ?? null;
const isWaveMode = activeMode === 'horde' || activeMode === null;
this.hitFeedbackBridge.setDeathActionsSuppressed(!isWaveMode);
```

`getRaw('mode')` is the **runtime mode** (`'play' | 'editor'`), not the **game
mode**. Once gameplay starts it is `'play'`, so `isWaveMode` is always false in
Horde, and the overlay is put in “auto-respawn” mode. `HitFeedback.showDeathScreen()`
then takes the `else` branch (`HitFeedback.ts:258–268`), writes
`"Respawning."`, sets `pointerEvents = 'none'` because there are no actions,
and schedules a **2.5 s fade** (`:278–286`). The “Respawn wave 1 / Main menu”
buttons are never attached, and the overlay disappears while the player is
still dead. The same wrong key also makes `fallbackKiller` choose
`'THE HORDE'` in every game mode, because `activeMode` is never
`'aurelia_frontier'`.

The handler that *would* work already exists:

```ts
// RuntimeAuxiliaryAssembly.handleOfflineRespawnWaveOneRequest()
if (this.stateManager.getRaw('game.mode') === 'horde') {
  this.hordeSystem.restartFromWaveOne();
}
...
this.engineGameModes.notifyPlayerDeath(runtimePlayerId, 'THE HORDE');
```

It reads the correct key, and `HordeGameMode.onPlayerDeath()` already calls
`ctx.spawnPlayer(playerId)` (`HordeGameMode.ts:26–29`). The button is suppressed
before that handler can be reached. This is the doctrine's “correct answer to a
question nobody asked” shape: the respawn path is complete, the UI that reaches
it is gated on the wrong state.

**Why the player sees it:** death sets `localPlayerDead = true`, stops input,
unbinds the controller, then shows an overlay with no controls. `HordeGameMode`
never receives `onPlayerDeath`, so the entity stays at 0 HP and the mobs keep
attacking it.

**Fix direction (small, client-gameplay):**

1. Read `getRaw('game.mode')` in `handleOfflineLocalPlayerDeath()`, not
   `getRaw('mode')`. **Done in the working tree.**
2. Derive `isWaveMode` from the game-mode id (`horde`), and use the same id for
   the fallback killer label (`THE FRONTIER` vs `THE HORDE`). **Done;**
   `fallbackKiller` now reads `game.mode`.
3. Keep the existing `notifyPlayerDeath` path as the actual respawn. Do not
   rewrite `HordeGameMode`. **Unchanged.**
4. Scope the auto-respawn timer to freeplay. **Done, and tested:** only
   `activeMode === 'freeplay'` schedules it. Drift Bomb is notified immediately
   for round elimination; Horde owns the button; the Frontier director owns its
   700 ms revive.

**Pass A status (verified 2026-10-26):**

```ts
// RuntimeAuxiliaryAssembly.ts
const activeMode = this.stateManager.getRaw('game.mode') ?? null;
const isWaveMode = activeMode === 'horde' || activeMode === null;
this.hitFeedbackBridge.setDeathActionsSuppressed(!isWaveMode);
...
if (activeMode === 'drift_bomb') {
  this.engineGameModes.notifyPlayerDeath(runtimePlayerId, event.killedBy ?? fallbackKiller);
}
const autoRespawnsOffline = activeMode === 'freeplay';
if (autoRespawnsOffline) {
  this.offlineRespawnTimeoutId = window.setTimeout(() => {
    this.offlineRespawnTimeoutId = null;
    this.handleOfflineRespawnWaveOneRequest();
  }, 2000);
}
```

- **Injected state manager, not the global:** the handler reads
  `this.stateManager`, the object it was constructed with. The respawn helper
  already did; the death handler previously used
  `Engine.getStateManagerInstance()`. That second access path made the test
  depend on cross-file module mocking (the combined suite flaked until the
  global read was removed), and it is the same two-source shape as the loadout
  bug.
- **Horde:** the two respawn actions are shown, no timer is scheduled, and the
  click path still calls `restartFromWaveOne()` + `notifyPlayerDeath()`.
- **Freeplay:** the 2 s timer fires exactly once, clears `localPlayerDead`,
  hides the overlay, starts input, and lets `FreeplayMode.onPlayerDeath()` spawn.
- **Drift Bomb:** the mode is notified **immediately** so it can eliminate the
  player for the round; no timer, and input stays stopped. The previous
  `!isWaveMode` timer both delayed the elimination and then undid it after 2 s.
- **Aurelia Frontier:** no timer; `AureliaFrontierRuntimeDirector` still owns
  the 700 ms revive and its own `notifyPlayerDeath` call.

**Guard:** `test/client/engine/runtime/RuntimeAuxiliaryAssembly.test.ts` drives
the real `handleOfflineLocalPlayerDeath` through the constructor's
`healthSystem.onDeath` subscription. Four cases: Horde buttons/no timer,
freeplay exactly one 2 s respawn, Drift immediate elimination/no timer, and
Frontier no auxiliary respawn. The state mock exposes **both** `game.mode` and
`mode`, with `mode = 'play'`. Mutation checks: restoring `getRaw('mode')` fails
the Horde case (it reads `'play'`, suppresses the buttons, and schedules a
timer); widening the timer back to `!isWaveMode` fails the Drift and Frontier
cases (timer count 1).

---

### P0-B — Mode loadout was seeded before the mode it describes was active

> **Pass A status:** fixed and verified. Horde and Drift now activate the mode
> before reading the loadout, so `getSpawnLoadout()` resolves through the mode
> that is about to run. The test mock tracks the active mode; moving either
> activation back after the seed fails the Horde/Drift case with the exact wrong
> kit (`['weapon_1']`).
>
> **Follow-up fixed 2026-10-26:** the full class kit no longer comes from
> `selectedArchetypeId` when a persisted sheet exists. `getSpawnLoadoutItems`
> reads the same `loadFrontierCharacterProfile()` source as
> `applyProfileToSpawnLoadout`; the gate selection is only the no-sheet fallback.
> A returning player never opens the gate, so the old path gave an Arcanist the
> Vanguard's shortsword and fireball tome while the resolver armed the Arcanist's
> staff. Guard:
> `createGameLaunchCoordinator.test.ts` sets a persisted Arcanist and asserts the
> seeded kit is `weapon_spiritSwarmStaff`/`weapon_shotgun`/`tome_frost_nova`.
> Mutation check: restoring `selectedArchetypeId` as the source fails that case
> with the Vanguard kit.

**The bug (historical).** The Horde and Drift launches seeded the inventory
before activating the mode:

| Launch | Inventory seed | Mode activation (before Pass A) |
|---|---|---|
| Horde | `GameLaunchCoordinator.ts:1655` | `:1666` |
| Drift Bomb | `GameLaunchCoordinator.ts:1741` | `:1744` |
| Aurelia Frontier | `:1025` | `:1024` (correct) |
| Aurelia Hub | `:1323` | `:1322` (correct) |
| Freeplay | `:1547` | `:1546` (correct) |

Both accessors read `GameModeSystem.getSpawnLoadout()`, which reads
`this.active?.getSpawnLoadout(...)`. Before activation, `active` is the
**previous** mode or `null`:

```ts
// GameLaunchCoordinator.ts (before Pass A)
await this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));
...
this.config.activateGameMode('horde');       // eleven lines too late
this.config.activateGameMode('drift_bomb');  // three lines too late
```

With no previous mode, `getSpawnLoadout` fell back to
`DEFAULT_SPAWN_LOADOUT = ['pistol']`, so a fresh Horde got **pistol only** — not
`debug_fireball`/`shotgun`/`pistol`. After a Frontier session, Horde read
Frontier's `getSpawnLoadout` (base pistol/shotgun/shortsword plus the resolved
class auto-equip), and Drift read the same — still not its own kit.

**The call-site split is sound, and it is not the same rule as
`archetypeAwareModes`:**

- `getSpawnLoadoutWeapons` = the mode's weapons only (Horde, Drift).
- `getSpawnLoadoutItems` = the mode's weapons **plus** the full class kit for the
  persisted sheet (`FRONTIER_ARCHETYPES[profile.archetypeId].startItems`) on
  freeplay, Frontier and Hub. The gate's `selectedArchetypeId` is only the
  no-sheet fallback.

Horde and Drift deliberately do not receive the full Frontier kit; Drift's buy
menu owns its item list, and Horde has its own kit. Freeplay keeps the full kit
because the playtest fix that added it was about the freeplay spawn. That is a
consumer decision, not a mode-wide "archetype-aware" flag.

**Pass A changes:**

1. Horde: `activateGameMode('horde')` moved **before**
   `initOfflineInventoryGrid`, still after `ensurePlayerRuntimeState` and before
   the spawn sync. `HordeGameMode.onInit()` spawns the players it can see, so its
   position relative to `syncOrPossessLocalPlayer` is unchanged.
2. Drift: `Engine.setEngineState('driftBomb.mapId', selectedMapId)` and
   `activateGameMode('drift_bomb')` moved **before** the seed, after
   `syncOrPossessLocalPlayer`. The map id must precede activation because
   `onInit` broadcasts `load_driftbomb_map` and the handler reads it immediately.
3. The accessors stay split: Horde/Drift keep `getSpawnLoadoutWeapons`;
   freeplay/Frontier/Hub keep `getSpawnLoadoutItems`.
4. The test mock is mode-aware: `setGameMode` updates `currentMode`,
   `getSpawnLoadout` returns `SPAWN_WEAPONS_BY_MODE[currentMode]`, and the
   `initOffline` mock records `modeWhenSeeded` at the instant of the seed.

**Why the observed kits matched (historical):**

- Horde, fresh launch: `active = null` → base `['pistol']`, plus Vanguard
  `['shortsword', 'pistol', 'tome_fireball']` →
  `pistol`, `shortsword`, `tome_fireball`. The playtest reported
  “pistol, frontier sword, fireball tome”. This is the exact fallback set, which
  is why the Horde case is the proof of the activation-order bug.
- Drift Bomb: the observed `spirit staff`, `shotgun`, `frost nova` is exactly
  the Arcanist `startItems` list. That list was appended unconditionally before
  the call-site split; Drift now gets only its own weapons.
- Horde's own `debug_fireball`, `shotgun`, `pistol` (`HordeGameMode.ts:35–46`)
  never got read because the mode was not active yet.

**Guard:** `createGameLaunchCoordinator.test.ts` now pins, per mode:

- Freeplay: `EXPECTED_SPAWN_LOADOUT` (mode kit + Vanguard kit) and
  `modeWhenSeeded === 'freeplay'`.
- Horde: `['debug_fireball', 'weapon_shotgun', 'weapon_pistol']` and
  `modeWhenSeeded === 'horde'`; no `tome_fireball`.
- Drift Bomb: `['weapon_pistol']` and `modeWhenSeeded === 'drift_bomb'`; no
  `tome_fireball` / `tome_frost_nova`.

Mutation check: moving the Horde activation back after the seed fails the Horde
case with `['weapon_1']`; moving the Drift activation + map id back fails the
Drift case with `['weapon_1']`. Both were run and observed.

**Remaining follow-up (not a blocker):** `getSpawnLoadoutItems` reads
`selectedArchetypeId` (the character gate) while the resolver in
`bootstrapClientRuntime.ts:768` reads `loadFrontierCharacterProfile()` (the
persisted profile). If they disagree, the weapons (from the profile) and the
full kit (from `selectedArchetypeId`) describe two different classes. The clean
fix is an optional `items?: string[]` on `SpawnLoadout` filled by the same
resolver that fills `weapons`; until then this is the same duplicate-mapping
shape, not the reported loadout bug.

---

### P0-C — The live clock is frozen at zero, and global `Date.now` is frozen with it

**Code-confirmed.** `bootstrapClientRuntime.ts:4300–4308`:

```ts
const deterministicTime = new DeterministicTimeImpl(undefined);
...
injectDeterminismShim({ time: deterministicTime, random, timer });
```

`new DeterministicTimeImpl(undefined)` has no `gameLoop` and no anchor, so
`now()` is `anchorMs + tickIndex * 16` = `0` forever. The one-argument call
matches `isEngineProxy`, so it takes the **legacy** path
(`deterministic-utils.ts:557–560`), which also patches
`globalThis.Date.now` and `globalThis.Math.random`
(`:608–615`). The log line says “deterministic”, but the live client is not
running a replay: it has a stopped simulation clock and a stopped wall clock.

`TickManager.ts:29–36` already documents this exact failure, and
`AnimationClock.ts:37–46` documents the second trap: there is a real
`TickManager` inside `GameLoop` and a module singleton `tickManager` that
**nothing advances**. `GameLoop.getSimulationTime()` / `getSimulationTick()`
are the real simulation clock.

**Confirmed consequences** (each is a direct read of the frozen value):

| Consumer | Code | Symptom |
|---|---|---|
| `PickupSystem` | `availableAt - this._now()` where `availableAt` is a server epoch | Offline fallback is still frozen (`1234919s`-class prompt). **Separate defect fixed 2026-10-26:** the live bootstrap injects `NetworkSyncSystem.getSynchronizedTimeMs()`, so a server stamp is compared with the measured server offset, not the local wall clock. See the validation below. |
| `DummyEnemySpawnerEvaluator` | cadence/retry guards compare `engineTime.now()` (`:446`, `:466`, `:513–514`) | cooldowns and retry windows never advance; spawner cadence is wrong. |
| `DriftBombMode` | `(Engine.time.now() - roundStartTime) / 1000 > 5` (`:246`) | `round_end` never advances to the next round. |
| `DamageNumberUISystem` | `createdAt: Engine.time.now()` (`:86`), expiry compares to now (`:104`, `:133`) | every number has `createdAt = 0`; nothing expires. |
| `PlayController` | `reconciliationActiveUntil = Engine.time.now() + 150` (`:518`, `:528`) | once a correction happens, the window never closes; input handling can stay in the reconciliation branch. |
| `MenuIdentitySystem` | preview rotation `Engine.time.now() * 0.0008` (`:543`) | preview pose is static; “preview missing until re-click” may share this, unverified. |
| `AureliaAttributeAllocator` | `createdAtMs: engineTime.now()` (`:339`) | saved characters get `createdAtMs = 0`; the docblock at `FrontierContracts.ts:1382` claims this is epoch millis. |
| `EntityManager` | `createdAt: Engine.time.now()` (`:239`, `:277`, `:540`) | entity age/debug timestamps are all 0. |
| `ClientItemDropCoordinator` | request id `drop_${itemId}_${Engine.time.now()}` (`:62`), `createdAt` (`:80`) | every drop of the same item gets the **same request id**; the `pendingDrops` entry is overwritten and the earlier timeout can reject the newer promise. This is likely part of the “item drop” oddities. |
| Global `Date.now` consumers | network/UI/log timestamps | all see epoch 0. Server wall-clock comparisons are meaningless. |

**What is not affected:** `HordeSystem.nextWaveTimer` is dt-decremented, so wave
pacing itself is not clock-dependent. The Horde death bug is P0-A, not this.
`PlayerModelSystem` already uses `performance.now()` for remote-avatar
interpolation because this exact shim froze every avatar; that note is
`PlayerModelSystem.ts:90–97` and should be read before touching the clock.

**Fix direction (separate, lead-owned; do not pair with P0-A/P0-B):**

1. Stop installing the **legacy** shim in the live client. Do not patch global
   `Date.now`/`Math.random`.
2. Back `Engine.time.now()` with the real `GameLoop` simulation clock:
   a `DeterministicTimeImpl` whose `gameLoop.currentTick` is a getter over
   `getSimulationTick()`, anchored once to `Date.now()` if human-readable
   timestamps are wanted.
3. Install the proxy explicitly (a small `setEngineProxy(proxy)` API in
   `shared-contracts`), rather than going through the ambient host patch.
4. Split the consumers: simulation cooldowns use simulation time; server
   `availableAt` epoch deadlines use a server-relative remaining time or the
   measured offset. The pickup path now uses
   `NetworkSyncSystem.getSynchronizedTimeMs()` (see below); the other consumers
   still need the split. Do not make one hybrid number answer both questions.
   Request IDs (`ClientItemDropCoordinator`) should use a monotonic counter, not
   a clock at all.
5. Add regressions for pickup, spawner cadence, Drift round end, damage-number
   expiry, the reconciliation window, and two drops of the same item keeping
   distinct request IDs. Mutation check: restoring
   `new DeterministicTimeImpl(undefined)` + legacy shim fails them.

**Blast radius:** large. `Engine.time.now()` has many readers across layers;
`Math.random` is used for procedural scatter, and making it non-deterministic
in live is a deliberate change. That is why this is a separate pass with its own
design review, not a drive-by fix in the loadout pass.

---

## 3. What is not yet root-caused

### P0-D — `aurelia_hub` `{0,1,0}` flash and the loading-screen order

**Reported, cause not proven.** The old triage pointed at an async
`buildMatchLevel` placeholder. That is **stale for the hub**: `startAureliaHub`
awaits `buildPersistentHub` and only spawns after the world is set
(`GameLaunchCoordinator.ts:1300–1333`). There is no placeholder world on that
path.

There was a concrete **reveal-order asymmetry**, and the working tree has
already moved the hub's hide to match the frontier path:

| Path | Player synced | Overlay hidden |
|---|---|---|
| `startAureliaFrontier` | `:1036` | `:1039` (after) |
| `startAureliaHub` (before) | `:1333` | `:1312` (before) |
| `startAureliaHub` (current diff) | `:1333` | `:1333` (after) |

Before the change, `hideLoadingScreenAfterDelay()` at `:1312` ran **before**
`ensurePlayerRuntimeState` (`:1316`), the mode activation (`:1322`), the
inventory seed (`:1323`), and `syncOrPossessLocalPlayer` (`:1333`). If the
overlay's fade was shorter than those awaits, the player saw the previous
world/editor remnants, the hub's spawn-point circles, and a local entity still
at the default `{0,1,0}`. That is a complete explanation of the flash and does
not require a placeholder world. The current diff moves the call to after
`syncOrPossessLocalPlayer`, so the gap is closed.

**Still unverified:** the flash was reported, not captured. The same path is a
candidate for the editor P-toggle ghosts and the “different map” report. The
acceptance evidence must be a scene probe at overlay-hide time: world group id,
local player position, loading-overlay opacity, and the presence of spawn
gizmos. If the flash persists after the reorder, the next suspect is the
level-group teardown, not spawn.

### Editor P-toggle cluster (B1.2–B2.3)

Ghosts, a different map, a new prefab hiding the previous one, a duplicate high
above the world, and selection/gizmo/delete stopping all point at the same
owner: the play/editor transition is not tearing down the previous level group,
the editor selection helpers, and the placement session in one pass. This is a
shared teardown/ownership bug until proven otherwise. Do not patch individual
symptoms. The `clearActiveLevelHelper` disposal work already fixed the label
texture leak; this cluster needs a live scene-graph diff, not more dispose
guesses.

### Freeplay cluster (E1.2/E1.4, N, bots/timeleft)

- Instant floor fall: spawn/ground resolution, not the clock.
- Physgun not draggable: likely the same `GameLaunchCoordinator` ordering /
  mode-policy path that gates `PHYSGUN_ENABLED_MODES`; reproduce with the
  physics-gun holder lock log.
- `N` spawns nothing: a keybinding/action id or a spawner that is not ticked;
  the keybinding audit from 2026-10-14 is the place to start.
- Bots/timeleft persist: mode teardown, same cluster as the editor toggle.

### Drift Bomb buy-menu input (C1.4)

The loadout half is P0-B. The **unclickable** half is separate: the buy menu is
a DOM overlay, and the play controller/pointer-lock path can still be consuming
pointer events. `PlayController.reconciliationActiveUntil` never expiring is a
plausible clock-assisted contributor (P0-C), but it is not proven. Reproduce
with the pointer-lock state and the event target of a click; do not “fix” it by
disabling pointer lock globally.

### High-quality black foliage (K2/A3.2)

The old “local-space AO on instanced trees” hypothesis is **partially stale**:
`VertexAO.applyVertexAOToGroup()` now skips `THREE.InstancedMesh`
(`VertexAO.ts:122`). But the skip is incomplete for **shared** unit geometries:

- `AureliaFrontierWorldBuilder` creates four shared unit geometries
  (`unitBoxGeometry`, `unitCylinderGeometry`, `unitConeGeometry`,
  `unitRockGeometry` at `:334–337`).
- `unitRockGeometry` is used **only** by instanced calls (`addRock` for island
  stones, rampart rocks, bushes and scatter rocks; `:2183`, `:2210`, `:2276`,
  `:2353`). `unitCylinderGeometry` is used **only** by instanced tree trunks
  (`:1495`, `:2407`). Both are skipped by the group AO pass, so neither ever
  receives the white `color` attribute that `applyVertexAO` lazily creates
  (`VertexAO.ts:54–66`).
- The materials built by the world's `material()` helper set
  `vertexColors: true` (`:284–285`). A `vertexColors: true` material on a
  geometry with no `color` attribute reads the generic vertex attribute
  `(0,0,0,1)` — black. That makes instanced **rocks, bushes and tree trunks**
  black, not just “dark foliage”.
- `unitConeGeometry` and `unitBoxGeometry` **are** also used by non-instanced
  meshes (landmark caps and planks, `:1575`, `:1590`, `:1613`, `:1632`,
  `:1645`), so those two geometries do get an AO-baked `color` attribute. Their
  instanced copies (tree canopies, crates) inherit the unit-space gradient —
  dark, but not the clean black of the rock/cylinder batches. That is why the
  report is “black foliage and rocks” rather than “everything black”.

**Code fix (2026-10-26).** The missing attribute is the root condition, so the
fix is a neutral fill, not an AO bake and not “remove `vertexColors`” (shared
materials are used by non-instanced consumers). `VertexAO.ts` now owns two
helpers:

- `ensureVertexColorAttribute(geometry)` creates a white `color` attribute when
  the geometry has none and leaves an existing one untouched. `applyVertexAO`
  now calls it instead of carrying its own copy of the same creation.
- `ensureVertexColorsForGroup(root)` traverses every `Mesh` **including**
  `InstancedMesh`, and gives each geometry drawn by a `vertexColors: true`
  material the neutral attribute if it has none. It bakes nothing: the shared
  unit primitive is used at every instance scale, so a local-space ground
  gradient would be the wrong shade for a 0.4 m trunk and a 10 m rampart rock.

`buildAureliaFrontierWorld` calls `ensureVertexColorsForGroup(root)` once, after
the instanced batches are built and before the root is added to the scene. That
covers the instanced-only rock/cylinder geometries **and** the raw landmark
meshes, which were also missing the attribute (the group AO call was removed
earlier, so the old “cone/box get baked by the landmark path” assumption was
stale).

Guards:

- `test/client/engine/render/AureliaFoliageDensity.test.ts` builds the real
  world and asserts every geometry drawn with `vertexColors: true` has a
  `color` attribute, and that every instanced batch's attribute is neutral
  (min ≥ 0.99). Before the fix the first assertion failed with the full list of
  black geometries; after the fix both pass.
- `test/client/engine/render/VertexAO.test.ts` pins the helper contract: it
  creates the attribute, preserves an existing baked one, includes instanced
  meshes, and skips materials without `vertexColors`.

The before/after visual check is still pending; this is a code-level proof of
the draw-time condition, not a screenshot. The black signboard/merchant is
likely the same family but a different owner (prefab path / late-added mesh
outside the world root); audit before folding it into this fix.

### Fog stale until weather reselect

The fog colour is updated by a weather path and a second owner probably writes
it on scene setup. This is not explained by the frozen clock. Find the second
writer; do not add a “force fog update” timer.

### Remaining P1s

| # | Finding | Owner | Confidence |
|---|---|---|---|
| P1-1 | LMB always casts Nova instead of the active slot's primary | client-gameplay | reported |
| P1-2 | Pickup prompt `1234919s`; E blocked by push/lag | client-gameplay + netcode | clock code-confirmed; netcode not |
| P1-3 | Music volume dead; game music drone; startup burst | audio | reported |
| P1-4 | Two cooldown bars per slot; black weapon slot | client-ui-ux | reported |
| P1-5 | Tooltip `+12` does not update damage; no hover overlay | client-ui-ux | reported |
| P1-6 | Escape needs two presses | client-ui-ux | reported |
| P1-7 | High-quality black foliage; bright cards | client-render | vertex-colour path code-fixed and tested; visual check and black signboard/merchant still open |
| P1-8 | Mobs invisible after walking; healthbars misaligned | client-render | reported; culling-space suspect |
| P1-9 | Fog stale until weather reselect | client-render | reported |
| P1-10 | Gold HUD always visible | client-ui-ux | reported |
| P1-11 | Mobs slide/float; new animated mobs absent | client-render | reported |
| P1-12 | New seed-generated trees only in editor | client-render | reported |
| P1-13 | F9 sky islands lack tops/lighting; track camera | client-render | reported |
| P1-14 | Unkillable red cube pushes the player | client-gameplay + netcode | reported |
| P1-15 | Shotgun equip removes the gold bag | client-gameplay | reported |
| P1-16 | Startup audio loud burst | audio | reported |

Known gaps (not regressions): console opens with `0` but has no cursor/typing;
character preview missing until re-click; `?sky=1` means noon.

---

## 4. Plan corrections

| Old plan | Correction |
|---|---|
| `1793034879393-horde-respawn-fix.md` targets `HordeGameMode.onPlayerDeath` | `HordeGameMode.onPlayerDeath` already respawns. The bug was the `getRaw('mode')` suppression in `RuntimeAuxiliaryAssembly`; the handler was unreachable. Fixed and tested in Pass A: the key, the freeplay-only timer, and the Horde/Drift/Frontier cases. |
| `1793034879393-client-gameplay-input-fixes.md` says the hub flash is the async `buildMatchLevel` placeholder | `startAureliaHub` awaits `buildPersistentHub`; no placeholder on that path. Repro the reveal/teardown order before touching spawn. |
| The same plan says `gameModeContextSetup.ts` owns the Horde loadout leak | The inventory seeder is `GameLaunchCoordinator` (`getSpawnLoadoutWeapons` for Horde/Drift, `getSpawnLoadoutItems` for freeplay/Frontier/Hub); `gameModeContextSetup` is the spawner. The leak was the seed running before `activateGameMode`, fixed in Pass A. |
| The same plan says black foliage is the unconditional `applyVertexAOToGroup(root)` | The group helper now skips `InstancedMesh`. The remaining black path is shared unit geometry with no `color` attribute (`unitRockGeometry` for rocks/bushes, `unitCylinderGeometry` for trunks) under a `vertexColors: true` material. |
| `1793034879393-render-origin-invisible-mobs.md` step 4 is stale | The old resolve-step no longer matches the current culling registration; re-derive the culling-space check before editing. |

---

## 5. Recommended focused fix pass

### Pass A — mode lifecycle (completed 2026-10-26)

Both defects are fixed in the tree and pinned by tests:

- **P0-A:** the offline death handler reads `game.mode`; Horde keeps its buttons
  and schedules no timer; freeplay schedules exactly one 2 s timer; Drift Bomb
  is notified immediately for round elimination and schedules none; Frontier
  leaves the revive to its director.
- **P0-B:** Horde and Drift activate the mode before seeding the inventory, so
  `getSpawnLoadout` resolves through the mode that is about to run. Horde gets
  `debug_fireball`/`shotgun`/`pistol`, Drift gets its weapons-only list, freeplay
  keeps the class kit, and the test fails if either activation moves back after
  the seed.

The Pass A follow-up is now closed: the full class kit reads the persisted
profile, the same source as the resolver (see P0-B). Stop here and re-run
Sessions C and D; do not start the clock work in this worktree.

### Pass B — live determinism boundary (lead-owned, separate)

The clock design in P0-C. Do not start it in the same worktree as Pass A: it
touches `packages/shared-contracts`, `bootstrapClientRuntime`, and many
consumers. It needs its own design review and mutation-checked consumer tests.

### Pass C — reproduce before patching

The hub flash, editor P-toggle cluster, freeplay cluster, Drift buy-menu input,
and fog second owner are **not** ready for code. They need a live
scene/pointer/console probe first. Reproduce cold boot vs after-editor, capture
the scene group and player transform at overlay-hide time, and only then route.

Black foliage was the exception: the draw-time condition was provable without a
live probe. The vertex-colour invariant is now fixed and tested; the
before/after visual check and the separate black signboard/merchant remain.

**Do not start:** the 19-file SCC inversion, the wholesale port refactor, or the
`validate:test-types` re-baseline.

---

## 6. Validation for Pass A

Run 2026-10-26, all green:

```
npm run type-check
npm run validate:architecture
npm run validate:authority
npx vitest run --config test/vitest.config.ts \
  test/client/engine/runtime/bootstrap/createGameLaunchCoordinator.test.ts \
  test/client/engine/runtime/RuntimeAuxiliaryAssembly.test.ts
```

Results:

- `npm run type-check` — server and client clean.
- `npm run validate:architecture` — layers 0, leakage 1,148 / 1,149 (one file
  improved), template literals, doctrine and zero-allocation clean.
- `npm run validate:authority` — OK.
- The two Vitest files — **19 passed** (10 loadout, 9 auxiliary assembly).

Mutation checks were run and observed, not assumed:

| Defect restored | Test result |
|---|---|
| `getRaw('mode')` instead of `getRaw('game.mode')` | Horde death case fails: `'play'` suppresses the buttons and schedules a timer. |
| freeplay-only timer widened back to `!isWaveMode` | Drift and Frontier cases fail with timer count 1. |
| Horde activation moved back after the seed | Horde case fails, seeded kit is `['weapon_1']`. |
| Drift map id + activation moved back after the seed | Drift case fails, seeded kit is `['weapon_1']`. |

The fixed tests are not “green because the mock is constant”: the mode mock
mutates through `setGameMode`, and `initOffline` records the mode at seed time.

### Black-foliage vertex-colour fix (same tree, separate code path)

Run 2026-10-26, all green after the fix:

```
npx vitest run --config test/vitest.config.ts \
  test/client/engine/render/VertexAO.test.ts \
  test/client/engine/render/AureliaFoliageDensity.test.ts
npm run type-check
npm run validate:architecture
```

Results:

- The two Vitest files — **12 passed** (5 VertexAO, 7 foliage/density).
- `npm run type-check` — server and client clean.
- `npm run validate:architecture` — layers 0, leakage 1,148 / 1,149, template
  literals, doctrine and zero-allocation clean.

Mutation check, observed rather than assumed: before
`ensureVertexColorsForGroup(root)` was added, the real-world test failed with
the full list of geometries drawn by `vertexColors: true` materials with no
`color` attribute (instanced rocks/bushes/trunks, landmark boxes/caps, waypoint
cylinders, vendor props, and others). After the one call was added, the same
test passes. The helper suite also pins that an existing AO-baked attribute is
not overwritten, so the neutral fill cannot quietly flatten a model's colours.

### Class-kit source follow-up (Pass A, closed)

Run 2026-10-26:

```
npx vitest run --config test/vitest.config.ts \
  test/client/engine/runtime/bootstrap/createGameLaunchCoordinator.test.ts
```

Result: **11 passed**. The new case sets a persisted Arcanist while the gate
fallback remains Vanguard and asserts the seeded kit is
`weapon_spiritSwarmStaff`/`weapon_shotgun`/`tome_frost_nova`. Mutation check:
restoring `selectedArchetypeId` as the source failed that case with the Vanguard
kit (`weapon_shortsword`/`weapon_pistol`/`tome_fireball`).

### Pickup cooldown clock (separate defect, closed)

`PickupSystem` now takes an injectable `now` provider. The live interaction
stack passes
`Engine.getNetworkSyncSystem()?.getSynchronizedTimeMs() ?? Engine.time.now()`,
so a server-stamped `availableAt` is compared with server-adjusted time when a
network sync exists; offline it keeps the deterministic engine shim.

Run 2026-10-26:

```
npx vitest run --config test/vitest.config.ts \
  test/client/gameplay/PickupCooldown.test.ts \
  test/client/gameplay/InteractionWiring.guard.test.ts
```

Result: **29 passed** (13 pickup, 16 wiring). The new skew case leaves the
engine clock at 0 and the server clock at `NOW`, asserts a 2500 ms cooldown,
then advances only the server clock and asserts 0. Mutation check: restoring
`engineTime.now()` failed with `1700000002500` vs `2500`. The wiring guard pins
the bootstrap's synchronized-clock expression, so the seam cannot be dropped
silently.

Then re-run Sessions C and D from
`.kilo/plans/1793034879393-aurelia-hub-playtest.md` and record the result in
this document. A type-check alone is not evidence; the death-flow cases and the
exact-kit assertions are the evidence.

Pre-commit: the tree is shared. `SpawnFanfare.ts`,
`GameLaunchCoordinator.ts` and `server/data/characters.json` may be another
agent's in-flight work; `AvatarBuilder.ts` is agent-owned. Inspect every dirty
file, stage only this fix's four files, never `git add -A`.
