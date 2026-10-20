# Production-Readiness Wave — Recovery, Team, Execution

**Target:** one Hetzner box · shippable game first · repo `C:\Projekte\demo` (v0.3.2)
**Shape:** 2 teams × (8 workers + 2 leads) = 20 agents, per `AGENTS.md` §9 and `docs/WORKTREE_MULTI_AGENT_WORKFLOW.md`
**Milestone-gated:** M0 → M1 → M2 → M3 → M4. A milestone's gate must be green before the next starts.

---

## 0. What the audit found

**The architecture is strong.** The 2026-05-20 genesis commit already had the things that are painful to retrofit: enforced layer ordering, a single-owner snapshot codec, client prediction with server reconciliation, lag compensation that rewinds geometry, an audio bus with voice budgets, an LRU cache with real GPU dispose, a floating-origin space discipline, and `AGENTS.md` itself.

**What is missing is production *categories*, one catastrophic merge accident, and the fact that the repo cannot install its own dependencies.**

| # | Finding | Severity |
|---|---|---|
| 0.0 | **THE PLAYER CANNOT WALK — even in singleplayer.** The live boot path (`EngineBootstrapCore.ts:479`) registers **no `onUpdate` callback**, so `EngineController.update(dt)` is never called, so the aux system that applies local movement is never ticked. `onUpdate` and `updateGlobalSunlight` are **imported at `:40`/`:42` and used nowhere** — the fossil of a deleted block. Two further breaks compound it: `entityManager` and `playController` are registered with the controller **only on the never-called path**, so the entity→mesh bridge and the camera-rotation write never run either. The codebase already *documents* the dormancy and works around it (`DummyEnemyVisualSync.ts:10-17`). The lost commit `6eeb5d28` is the fix. | **Critical (player-facing)** |
| 0.1 | `package-lock.json` is out of sync with `server/package.json` (`compression` missing). **`npm ci` fails** — and it is CI's *first* step, so **no check after Install has ever run on a push**: no type-check, no validators, no ~480-file test suite, no JIT scorecard. | **Critical** |
| 0.2 | Commit `961f9e4e` ("revert: restore files deleted by merge-all-agent-branches commit") changed **209 files, +2,144 / −37,193 lines**. It removed the entire `server/src/auth/**` stack (16 files), most of `server/src/**`, the whole `client/src/assets/audio/` pack, and ~40 test files. `main` now runs a 189-line stub server with no auth, no origin check, no rate limit, no world persistence, no SIGTERM handler. | **Critical** |
| 0.3 | **12 test suites on `main` import deleted modules** and cannot be collected: `AuthTokenExpiry`, `AdminGuard`, `ServerIndexHelpers`, `FrontierShutdown`, `FrontierWorldPersistence`, `JoinHandshakeFromClientModule`, `LateJoinSpawn`, `MultiplayerRoundTrip`, `PingReportedRtt`, `TwoPlayerMovementInvariant`, `OAuthCallbackGuards`, `PlayerIdAuthority`. | **Critical** |
| 0.4 | `server/src/snapshot/SnapshotBroadcast.ts:410-418` — an **ungated `console.log` inside the per-player × per-entity loop**, 60×/s/player. `server/src/session/DiagnosticsHelper.ts:6-25` documents the incident this already caused (16 GB log in 2 days, box down). Its sibling at `GameSession.ts:2586` **is** gated; this one was not. | **Critical** |
| 0.5 | The live server **runs as root** (`deploy/game-server.service:12-13`), the Hetzner root password is in a chat transcript (`docs/SESSION_HANDOFF_2026-10-10.md:217`), and the box is port-scanned hard enough that ufw logs ate the disk. | **Critical** |
| 0.6 | `deploy/game-server.service` has **no `RestartSec=`** → systemd's 100 ms default means 5 restarts in ~500 ms and `StartLimitBurst=5` then blocks the unit. `server/src/system/DataPaths.ts:101-111` throws **at module load** when the data dir is inside a build output. A boot-time crash therefore leaves the server **permanently down**, with only "start request repeated too quickly" in the journal. | **Critical** |
| 0.7 | The **deploy recipe is prose in a handoff doc** (`docs/SESSION_HANDOFF_2026-10-10.md:220`). CI builds no artifact and has no deploy job. `render.yaml` is an **unused alternative blueprint** — and it builds `dist-bundle/server.js` while starting `dist/server/src/index.js`, a different artifact the build never produces. | High |
| 0.8 | `MAX_SESSIONS_PER_PROCESS = 32` × `MAX_FRONTIER_PACK_ACTORS = 512` × 60 Hz, with **`PERSISTENT_WORLD_IDLE_UNLOAD_MS` documented as "NOT WIRED — no production consumer"**. An abandoned frontier sims ~512 mobs at 60 Hz forever — worst case ≈ **983,000 mob simulations/second**. | High |
| 0.9 | The server tick is 60 Hz because it was "Increased from 20 Hz to 60 Hz to match client frame rate (fixes rubberbanding)" (`GameSession.ts:358`). **The premise is false**: the client already interpolates remote players (`ReplicationSystem.ts:33-36`, `NetworkSyncSystemBindings.ts:176-177`). | High |
| 0.10 | The **doctrine gate has no automated execution path.** `scanAgentDoctrine()` (`scripts/validate-agent-doctrine.mjs:644`) runs only from `main()`; the validator test exercises the *rules* on synthetic strings, never the real tree. CI omits the script; `validate:hardening` omits it; `npm test` runs only `validate:hardening`. | High |
| 0.11 | Coverage thresholds declare **95%** on all four metrics (`test/vitest.config.ts:24-27`); the true measured value is **35.66% / 27.31%**. `npm test` never passes `--coverage`, so the threshold is never evaluated. `packages/shared-contracts` is excluded from the `include` list entirely. | High |
| 0.12 | `test/**` is in **no tsconfig** (~480 files, zero static checking) — `test/vitest.config.ts:116-118` says so itself. | High |
| 1.1 | **No animation system.** Zero `AnimationMixer`/`AnimationClip`/`SkinnedMesh`/`morphTargetInfluences` in `client/src`. A loaded GLB's clips are **discarded** (`GltfModelCache.ts:501` keeps only `.scene`; `createPlaceholderGLTF` hardcodes `animations: []`). | **Critical (feature)** |
| 1.2 | **Physics is never ticked.** `PhysicsSystem.update()` has one call site — `WorldBuildService.ts:300`, inside `commitRuntimePhysics`, called only on **exit** play mode. `RapierPhysicsKernel.step()` takes **no** timestep. Rapier collision groups are never set, so the engine's `COLLISION_MATRIX` is both unenforced *and* skipped (`:617`). | **Critical (feature)** |
| 1.3 | **No error boundary.** `client/src/bootloader.ts:149-160` reports and returns. An uncaught mid-match error leaves a zombie session: no pause, no save, no player-facing message, no recovery. | High |
| 1.4 | **Crash/telemetry endpoints don't exist server-side.** The client POSTs `/api/diagnostics/crash`; there is no such route → 404 → the `.catch()` never fires → `persistCrashDump` (the localStorage fallback written for exactly this) **never runs**. | High |
| 1.5 | **No localisation.** No string table, no locale switching, no RTL. Every player-facing string is a hardcoded English literal. | High |
| 1.6 | **Accessibility stops at the DOM.** `prefers-reduced-motion` is CSS-only (`OGUITheme.ts:496-506`); the 3D camera trauma-shake / FOV impulse never consults it. No colourblind mode, no UI scale, no captions. | High |
| 1.7 | **`ResourceManager` is fully implemented and never called** (`ResourceManager.ts:43`; constructed at `EngineBootstrapCore.ts:304`, zero call sites). `AssetCache` has a contract, no backend, no users; the only cache-busting is a literal `'?v=1'` (`GltfModelCache.ts:58`) that never changes, so a re-authored `.glb` at the same URL is **not** picked up. No load budgets. No GPU byte budget — every bound is a *count*. | High |
| 1.8 | **No adaptive quality.** Zero matches for `dynamicResolution`/`adaptiveQuality`/`qualityLevel`. The internal resolution scale is a fixed constant (`PS1RenderingPipeline.ts:149`). `PerformanceBudgets.ts` contains exactly **one** number; draw calls are counted, displayed, never enforced. | Medium |
| 1.9 | **Observability is built and unreachable.** 10+ `getDiagnostics()` collectors exist; no `/metrics`, no structured logging, no tick watchdog. `SnapshotBroadcast.ts:570-600` tracks snapshot byte sizes and **no controller ever uses them**. `AnalyticsService` (271 lines) is fully implemented and **permanently disabled** (`_enabled = false` at :87). | Medium |

**One-sentence summary:** the engine you designed is *better* than most shipped games at architecture, simulation and netcode — and right now the player cannot walk, the repo cannot install its own dependencies, the test suite cannot run, and the server is a stub running as root on a box nobody has ever played on.

---

## 1. Decisions locked in

1. **The server deletion was an accident** → restore from history, then harden for one box.
2. **Shippable game first** → the engine SDK track is deferred.
3. **Capacity caps configurable, then measured** → do not guess the numbers.
4. **Fresh box, rebuilt properly** → the current box is disposable (no players, no data worth keeping).
5. **Recovery scope: everything recoverable** → base-40 server stack + audio pack + 8 named commits + 9 unique client files + 5 stash payloads + the missing test case.
6. **Deletion policy: tag → audit → manifest → delete.**
7. **Team: 20 agents**, 2 teams × (8 workers + 2 leads). Leads run M0–M2; workers run M3.
8. **~10 engine-specific agent roles** in `.kilo/agents/`, replacing the generic React specialist.
9. **The walking bug is M0.0 — before everything else.** It is the smallest diff with the largest visible payoff, and no client-side measurement in the wave is valid until the tick runs.

---

## 2. Version-control safety (read first, applies to every agent)

The merge-all accident and the "swallowed by a git pop" losses share one cause: 30+ branches, a shared stash, and AGENTS.md §9's "a branch lives 1–3 days" rule ignored for months.

- **Never `git stash`.** Stash lives in the common `.git` and is shared across every worktree — a `git stash pop` in one worktree applies another worktree's stash. This repo already has 6 stashes, and `git stash pop` is literally what swallowed work before. If you must move stashed content, use **`git stash show -p` → a patch file → `git apply`**, and never `pop`.
- **Never `git reset --hard`, `git checkout -- .`, `git clean -f`.**
- **Branch before touching `server/`.** M0–M2 happen on `recovery/2026-10-19`; M3 workers each get their own `feature/<team>-<slug>`.
- **Stage by explicit path.** `git add server/src/auth server/src/socket ...` — never `git add -A`. The tree is dirty with unrelated in-flight work.
- **If something disappears, `git reflog` first.** Nothing here needs `git gc`; the objects are there.
- **One commit per step**, with the verification command in the message body. A bad step is then a one-line `git revert`.
- **Tag before delete.** A branch can be deleted and its commits still live on — but a **stash entry cannot** unless you branch it first.

---

## 3. Milestone 0 — RECOVERY (leads only, 4 agents)

> Everything in M0 touches lead-only files (`server/src/index.ts`, `EngineBootstrapCore.ts`, `ClientWorldRuntimeCoordinator.ts`, `packages/shared-contracts/**`). Workers do not start yet.
>
> **M0.0 first:** the player cannot walk. It is a 17-line restore plus two registrations, it is verifiable in one browser session, and it is the only way the rest of the wave's measurements become meaningful.

### The safe-recovery rule — the most important rule in this plan

Three mechanisms, chosen per file:

| Case | Mechanism | Command |
|---|---|---|
| `main` does **not** have the file | **Additive restore.** No conflict is possible. | `git checkout <source> -- <path>` |
| `main` **has** the file but an older/reverted version | **Apply the diff, never the file.** Overwriting a newer `main` file wholesale is how the last merge destroyed work. | `git diff main <source> -- <path> > p.patch` then `git apply --3way p.patch` |
| A named fix commit | **Cherry-pick.** The diff semantics are already correct. | `git cherry-pick <sha>` |

**Never merge a branch tree into `main`.** `integration/playtest` is missing 152 files / 27,041 lines that `main` owns; `archive/wip-pre-refactor-2026` is 363,688 lines *behind* `main`. Recover file-by-file and hunk-by-hunk.

### M0.0 · The walking bug — restore the tick driver *(do this first)*

> **Symptom:** the player cannot walk, even in singleplayer. This is the highest-value change in the entire wave: the smallest diff, the most visible payoff, and it unblocks every measurement the rest of the plan depends on.

**Root cause — one break, in the frame driver.** The live boot path registers **no `onUpdate` callback**, so `EngineController.update(dt)` is never called, so the auxiliary system that applies local movement is never ticked.

The chain, end to end:

| # | Link | Where |
|---|---|---|
| 1 | The game loop runs and calls every `onUpdate` subscriber | `GameLoop.ts:167-170` (inside `startGameLoop`, `:120`), started live via `EngineRuntimeApi.ts:626` ← `Engine.ts:65` ← `bootstrapClientRuntime.ts:4206` |
| 2 | **The live boot path registers no `onUpdate`** — only `onRender` | `EngineBootstrapCore.ts:479-501`. `onUpdate` and `updateGlobalSunlight` are **imported at `:40` and `:42` and used nowhere in the file** — the fossil of the deleted block |
| 3 | `engineController.update(dt)` is called from **exactly one** place: an `onUpdate` block inside `bootstrapEngine()` | `EngineBootstrapper.ts:1337-1341` |
| 4 | `bootstrapEngine()`'s only caller is `Engine.init()` — **which has no call site** | `Engine.ts:29` |
| 5 | ⇒ `EngineController.update(dt)` never runs ⇒ the aux system map is never iterated | `EngineController.ts:438-441` |
| 6 | ⇒ the `multiplayerInput` aux system never ticks | `RuntimeAuxiliaryAssembly.ts:405` → `MultiplayerRuntimeCoordinator.updateInput(dt)` |
| 7 | ⇒ the offline branch never runs ⇒ `stepLocalInput` never applies movement ⇒ **the entity never moves** | `MultiplayerRuntimeCoordinator.ts:462-546` (`:490` reads input, `:518` applies, `:544` syncs camera) → `NetworkPlayerInput.ts:66-120` → `entity.setPosition` |

**The input path is fine and the entity is fine — do not go looking there:**
- The DOM listener is attached to `window` (`InputManager.ts:42-45, 92-105`); `InputManager.enable()` runs live (`bootstrapInputStack.ts:133`).
- `PlayController` **is** registered as a routed handler (`bootstrapInputStack.ts:110-115`); `InputRouter.ts:488-504` routes to it.
- Key state is written on the DOM event (`PlayController.ts:967-968`) — it does not need `update()` to exist.
- The local player entity is created (`LocalPlayerAuthorityCoordinator.ts:293-303`) and bound (`SessionLifecycleCoordinator.ts:188, 217` → `PlayController.bind` → `isPlayActive = true`).

**Two further breaks the driver alone does NOT fix.** Restoring only the `onUpdate` block makes the *entity* move; the *mesh* still will not, and the camera still will not turn.

| Break | What is missing | Consequence |
|---|---|---|
| **B2 — the mesh bridge** | `entityManager` is registered with the `EngineController` **only on the dead path** (`EngineBootstrapper.ts:768-779`). The live path registers `editorController` (`bootstrapInputStack.ts:106-108`), `gameplayRuntime` + aux (`RuntimeAuxiliaryAssembly.ts:321`), `scoreboard` + aux (`bootstrapClientRuntime.ts:4000`) and `mainMenu` (`RuntimeOverlayCoordinator.ts:614`) — **never `entityManager`, `networkManager`, `renderingPipeline` or `playController`.** | `EntityManager.update(dt)` never fires `onEntityUpdated` ⇒ `EntityRenderer.updateMeshForEntity` never runs ⇒ **the avatar mesh stays at its spawn pose while the entity moves underneath it.** `EntityRenderer.update()` explicitly *skips* regular meshes (`:2488-2491`) on the stated premise that *"regular meshes are updated via entity lifecycle"* — a mechanism that never runs. |
| **B3 — the controller** | `playController` is never registered with the controller either (same dead-path-only registration). | `PlayController.update(dt)` never runs ⇒ the accumulated look rotation is never written to the camera (`PlayController.ts:896-898`), trauma never decays, the cursor state never re-syncs, the virtual-touch look never applies, and `gameBus.emit('playerMovementInputCaptured', …)` (`:863`) never fires. **Walking is not blocked by this** — the offline path reads `getMovementInput()` directly (`:490`) — but the camera will not follow the mouse. |

**The codebase already knows.** `client/src/2-systems/gameplay/systems/spawning/DummyEnemyVisualSync.ts:10-17`:
> *"`EntityManager.update()` is never driven by the runtime loop, so the `onEntityUpdated` → `updateMeshForEntity` bridge that normally propagates an ECS transform onto the Three.js mesh never fires. `setTransform()` alone therefore left the mesh frozen at its spawn pose while combat and health used the live kernel position."*

That is a **deliberate workaround for this exact dormancy** — and it is why the bug survived so long: the engine works *around* the missing tick instead of noticing it is missing.

**The fix — three parts, one commit**

1. **Restore the driver** — this is lost commit `6eeb5d28` (+17 lines, `EngineBootstrapCore.ts`). Add next to the surviving `onRender` at `:501`:
   ```ts
   const updateUnsub = onUpdate((dt: number) => {
     const activeCamera = getCamera() ?? camera;
     updateGlobalSunlight(activeCamera.position);
     engineController.update(dt);
   });
   cleanupCallbacks.push(updateUnsub);
   ```
   Both symbols are already imported (`:40`, `:42`) and `engineController` / `camera` / `getCamera` are in scope (`:134`, `:291`).
2. **Register the systems the dead path registered** — `playController` and `entityManager` at minimum, so `EngineController.update()` has something to tick and the mesh bridge fires.
3. **Retire the workaround, or prove it is now redundant.** `DummyEnemyVisualSync`'s direct mesh write and the newly-live bridge may both write the same transform. Check for a double-write, then either remove the workaround or re-state its docblock as what it now is.

**The perf risk, stated plainly.** Registering `entityManager` wakes **nine** `onEntityUpdated` consumers that have been dormant: `EntityRenderer:409` (`updateMeshForEntity` per entity per frame), `LightingSystem:92` (`ensureLight` per entity per frame), `CollisionVisualizer:60` (**`rebuildEntity`** per entity per frame — the expensive one), `ObjectBehaviorRuntimeSystem:123`, `BlockoutTriggerRuntimeSystem:49`, `SelectionSystem:171`, `GizmoSystem:303`, `ComponentInspector:66`, `HierarchyPanel:157`. With `MAX_FRONTIER_PACK_ACTORS = 512` that is a per-frame cost never paid before.

⇒ **Measure frame time before and after.** AGENTS.md §6 applies: *"a change is done when a test or a live measurement proves it."* Capture `Engine.getGameLoopStats()` (or the `?bench=1` overlay) in the frontier before and after. If frame time regresses, do **not** register `entityManager` wholesale — register a narrower path (sync only the local player's mesh from `EntityRenderer`) and record in the docblock why the bridge is still not the owner. **Do not leave the entity moving under a frozen mesh.**

**Live diagnostics — cheapest first, one browser session.** These probes already exist in the tree and separate the causes:

| Probe | Location | Meaning |
|---|---|---|
| `[PlayController.handleKeyDown] key=w, …` | `PlayController.ts:908-910` (logs every W/A/S/D) | **Present** ⇒ the DOM→router→controller path is alive ⇒ the break is downstream (the tick). **Absent** ⇒ the break is in the input path. |
| `[PC-UPDATE] update called, enabled=…, keys=…` | `PlayController.ts:731` | **Absent** ⇒ `PlayController.update()` never runs (expected today — it is not registered). |
| `[stepLocalInput] CALLED. playerId=… f=… b=… l=… r=…` | `NetworkSyncSystemBindings.ts:355` | **Absent** ⇒ the aux system is not ticked ⇒ confirms the missing driver. **Present** ⇒ movement is applied and the break is in the mesh/camera sync. |
| `Engine.getGameLoopStats().lastUpdateMs` | `GameLoop.ts:249-260` | `0` with a non-zero `frameIndex` ⇒ no `onUpdate` subscriber is doing work. |
| `[EngineController.update] state=…, runtimeMode=…` | `EngineController.ts:384` | **Absent** ⇒ the controller is never ticked, full stop. |

**The regression guard — nothing currently pins this.** Grep for `engineController.update` in `test/` returns nothing. Follow the established boot-path-guard pattern in `test/client/gameplay/InteractionWiring.guard.test.ts` — source scans **plus** an assertion that the scanned region actually matched, so the scan cannot silently pass on a renamed variable:

1. `EngineBootstrapCore.ts` must contain an `onUpdate(` registration that calls `engineController.update(` **and** `updateGlobalSunlight(` — assert the region matched, not merely that a regex fired.
2. The **live** path must register `playController` **and** `entityManager` with `engineController.registerSystems({ … })` — and the guard must assert the registration is in `EngineBootstrapCore.ts` / `bootstrapInputStack.ts`, **not** in `EngineBootstrapper.ts`. A scan that matches the dead path would pass against the bug.
3. A behavioural test: boot the live path, press `W`, assert the local player entity's position changed. (The `InteractionChain.live.test.ts` shape.)

**Mutation-check it.** Reintroduce the bug (remove the `onUpdate` block) and confirm the guard fails. A guard that cannot fail is worse than no guard.

**Note for the rest of the plan:** until this lands, **every client-side measurement in the wave is invalid** — A7's adaptive quality, the frame-rate ceiling work, B4's client-side numbers and B5's interpolation proof all assume a running tick. M0.0 therefore precedes them all.

---

### M0.1 · Lockfile (blocks the automated gate)

`server/package.json:17` declares `"compression": "^1.8.0"`, but `package-lock.json:7545-7561` lists only `@shared/contracts`, `express`, `ws` for the `server` workspace, and `package-lock.json:3155-3157` marks `node_modules/compression` `"dev": true`. The lock also still says version `0.3.1` in five places while all four `package.json` files say `0.3.2`.

**Confirm first:** `npm ci` from a clean `node_modules` must fail with `Missing: compression@1.8.1 from lock file`. If it does *not* fail, **stop and re-diagnose** — the whole wave ordering assumes it does.

**Fix:** `npm install` at the repo root. Commit `package-lock.json` **alone**; read the diff and confirm it contains only the `compression` entry leaving `dev: true` and the version fields. **Verify:** `npm ci` succeeds from a clean `node_modules`.

### M0.2 · Tag every recovery source — BEFORE touching anything

```
git tag archive/recovered-server-stack   2193809e   # base-40 server + audio pack + server index.ts
git tag archive/recovered-playtest       f16b0f0e   # the 8 named fix commits
git tag archive/recovered-editor-panel   348743d1   # PrefabGeneratorPanel + 5 prop prefabs
git tag archive/recovered-unique-client  022fdb19   # 3 client files unique to one branch
git tag archive/recovered-tools          6d40dc51   # TitanBenchmarkOverlay, FeatureMenuUI, TransformSystemDemo
git tag archive/recovered-camera-test    6a7a62f3   # the missing PlayController regression case
git tag archive/pre-refactor-quarantine  f57703e2   # keep the quarantine reachable too
```

**And the stashes — this is the one that is easy to lose:**

```
git branch archive/stash-0-env-visuals     'stash@{0}'
git branch archive/stash-1-lobby1          'stash@{1}'
git branch archive/stash-2-netphysics-wip  'stash@{2}'
git branch archive/stash-3-dummy-enemy     'stash@{3}'
git branch archive/stash-4-worldbuilder    'stash@{4}'
git branch archive/stash-5-loot-tests      'stash@{5}'
```

A stash entry lives only in `refs/stash`. **Dropping it without branching it first destroys it permanently.**

### M0.3 · Restore the server stack (40 files + `server/src/index.ts`)

Source: `2193809e` (already in `main`'s history — no branch needed). All 40 are **additive** on `main`:

```
server/src/auth/admin-guard.ts                 server/src/auth/session-store.ts
server/src/auth/inventory-session-guard.ts     server/src/auth/types.ts
server/src/auth/jwt.ts                         server/src/auth/user-identity-store.ts
server/src/auth/oauth-routes.ts                server/src/auth/websocket-identity.ts
server/src/auth/player-id.ts                   server/src/auth/repositories/BaseRepository.ts
server/src/auth/player-profile-store.ts        server/src/auth/repositories/PlayerProfileRepository.ts
server/src/auth/request-auth.ts                server/src/auth/repositories/SessionRepository.ts
server/src/auth/session-middleware.ts          server/src/auth/repositories/UserIdentityRepository.ts
server/src/core/GameState.ts                   server/src/news/NewsFeedStore.ts
server/src/socket/SocketOptimizer.ts           server/src/system/LobbyManager.ts
server/src/system/RoomCapacity.ts              server/src/system/RuntimeMetricsStore.ts
server/src/world/FrontierWorldPersistence.ts   server/src/__tests__/DeterministicIdHash.test.ts
server/src/diagnostics/*  (5 files)
server/src/gameplay/FrontierSmithRoll.ts       server/src/gameplay/FrontierSoulstone.ts
```

**`server/src/index.ts`:** `main` has 189 lines; `2193809e` has 1,850. This is **not** a pure addition — take it as a **diff against `main`** so the newer `main` behaviour is not lost, or take `integration/playtest`'s 1,661-line version if the diff conflicts badly. `createRoomProtocol` (:269) and `validateClientProtocol` (:360) live inside this file and come with it.

**Also from `2193809e`:** `server/data/news.json` (40), `server/.env.example` (38), `server/PATCHLOG.md` (258).

**Keep `main`'s versions of everything else** — `main` is **newer** and carries **17,980 lines** of post-deletion work the branches do not have:

- `server/src/core/GameSession.ts` — already has `getProtocolHandshake` (:3411), `hasConnectedAccount` (:953), `getSessionPlayerIdForSocket` (:963), `notifyOthersPlayerLeft` (:3348), `isPersistentWorld` (:3522), `getNetworkDiagnostics` (:3425), `exportFrontierPackState` (:3533), `importFrontierPackState` (:3547), `addBots` (:883), `setPlayerPing` (:1349), `handleDevCommand` (:1241).
- `server/src/session/**` (15), `server/src/actor/**` (9), `server/src/gameplay/**` (14, incl. main-only `ChatSystem.ts`, `TomeEnhancement.ts`, `audio/ServerAudioEngine.ts`), `server/src/collision/**`, `server/src/snapshot/**`, `server/src/movement/**`, `server/src/rules/**`, `server/src/data/itemCatalog.ts` (has `evict` at :837), `server/src/utils/`, `server/src/world/WorldObject*.ts`, `server/src/PhysicsConstants.ts`.
- `server/src/sessionContracts.ts` — already carries `LobbyRoom.persistent` (:89), `.botCount` (:92), `.stagedWorldObjects` (:91), `.spawnPoints` (:90), `LobbyPlayerState.accountId` (:49). The contracts side is already compatible with the restored `LobbyManager`.

**Then:** `npm --prefix server run type-check`. Expect a short reconcile loop; the touch points are `LobbyManager.joinRoom`'s 9-argument signature and `LobbyManager`'s import of `./RoomCapacity`. **The compiler and the 12 restored suites are the arbiter** — not a hand-written diff.

### M0.4 · Restore the audio pack (19 files)

`client/src/assets/audio/` is **absent from `main` and from every branch tip** — it exists only inside the reverted merge commit `2193809e`. Ten WAVs (~460 KB), `aurelia-beats.ts`, `engine-beats.ts`, `index.ts`.

**Action:** `git checkout 2193809e -- client/src/assets/audio`. Then verify the audio system's consumers resolve — the client audio code is present and *newer* on `main` than on any branch, so check `AudioEngine.ts` / `GameAudioManager.ts` against the restored `index.ts` before assuming the export names match.

**This is the one piece of content a branch-based recovery would have missed entirely.**

### M0.5 · Cherry-pick the 8 named fix commits

| Commit | Source | What it restores |
|---|---|---|
| `6eeb5d28` | `integration/playtest` | **RESTORE THE ENGINE TICK DRIVER** on the live `bootstrapCoreEngine` path (+17 lines, `EngineBootstrapCore.ts`). The `onUpdate` block that drives `engineController.update()` and `updateGlobalSunlight()` existed only in the never-called `bootstrapEngine` path, so **culling, pathfinding, network sync, HUD and the sun-follow were never ticked on the live route.** **Already applied in M0.0 — this is the walking fix.** Cherry-picking it again would duplicate the block; skip it here. |
| `41476945` | `integration/playtest` | Two integration bugs found in the live playtest (`ClientWorldRuntimeCoordinator.ts` +25, `RuntimeOverlayCoordinator.ts` +31, `GameSession.ts` +17). |
| `f7a63565` | `integration/playtest` | Remove the driverless dither-occlusion pass (a hook with no driver is pure cost), prune the dead `isUnmodifiedKey` import, guard `HierarchyPanel`'s async export, rewrite the two guards that scanned for the deleted `CrunchyModern` branch as **negative guards on its removal**. |
| `1f230a0f` | `integration/playtest` | Knife drawn as a blade not a pistol (silhouette class + builder + feel profile), mount console honest about refused summons, sky dome re-attaches after scene-root swap. |
| `9a67fa8b` | `integration/playtest` | Merge reconciliation: sky deps API, mount console API, bootstrap declaration order, `HierarchyPanel` import + async handler. |
| `f16b0f0e` | `integration/playtest` | Live-playtest feedback round 1 — `FlythroughCameraSystem.ts` (+134), **`FlythroughControlBar.ts` (+201, new)**, `FlythroughOverlay.ts`, `FlythroughShots.ts`, `FreeCamera.ts`, `MainMenuRenderer.ts` (+63), `SettingsPanel.ts` (+17), `EngineGlobals.ts` (+53), `server/data/news.json` (+70), +2 test files. |
| `348743d1` | `origin/sprint/console-hygiene` | **`PrefabGeneratorPanel.ts` (499, new)** + 5 prop prefabs (`prop_brazier_hellfire`, `prop_ceremonial_gong`, `prop_lava_cauldron`, `prop_moss_pillar`, `prop_obelisk_obsidian`) + `client/src/assets/prefabs/index.ts` registration (+14) + 2 bootstrap files. **Real payload is 713 lines** — the 6,899-line stat was CRLF churn in two bootstrap files. |
| `6a7a62f3` | `a-b3-editor` | The **missing regression test case** in `test/client/engine/foundation/PlayController.test.ts` — *"applies the accumulated look rotation to the camera every frame"*. The file exists on `main`; the case does not. Highest-value item in that branch. |

**Note on `75778845`** (b3 editor day/night toolbar): already on `main` as `c6da03f1`, byte-identical. **Nothing to recover.** Note also that `6a7a62f3` and `main`'s `68912bd0` are **two different implementations of the same camera fix** (branch: `rotation.order='YXZ'`, writes x/y/**z**, calls `updateMatrixWorld()`; main: `this.getViewRotation()`, writes x/y only). Take the **test case**, not the implementation — then read both and keep whichever the test proves.

### M0.6 · Recover the 9 unique client files

From `origin/sprint/console-hygiene` (M0.5) and:

| Source | Files |
|---|---|
| `022fdb19` (`agents/hi-i-was-instructed-to-test-the-agents`) | `client/src/4-runtime/ui/AureliaCharacterCreationScreen.ts` (722) · `client/src/4-runtime/ui/MainMenuInfoPanel.ts` (113) · `client/src/2-systems/gameplay/systems/inventory/InventoryDropManager.ts` (227) — **unique to this branch, on no other** |
| `6d40dc51` (`backup/pre-final-merge`) | `client/src/2-systems/gameplay/systems/debug/TitanBenchmarkOverlay.ts` (466) · `client/src/4-runtime/editor/FeatureMenuUI.ts` (399) · `client/src/4-runtime/editor/TransformSystemDemo.ts` (451) · `client/src/4-runtime/editor/commands/EditorEntityCommands.ts` (14) + `EditorEntityCommandsIndex.ts` (1) |
| `2193809e` | `test/experiments/*` (4 files, 1,024) |

### M0.7 · Recover the 5 stash payloads (never `stash pop`)

For each of `stash@{0}` … `stash@{5}`: `git stash show -p 'stash@{N}' > /tmp/stash-N.patch`, apply it to a throwaway branch, `git diff main <throwaway> -- <paths>`, and keep **only what `main` lacks**. Branch each stash first (M0.2).

| Stash | Payload | Assessment |
|---|---|---|
| `stash@{0}` "wip: uncommitted env visual changes pre-merge" | `CompositeLooks.ts` (+39) · `FoliageCards3D.ts` (+14) · `AureliaEnvironmentController.ts` (+25) · **`AureliaFrontierWorldBuilder.ts` (+172)** · `ClientWorldRuntimeCoordinatorLevelBuilders.ts` (+68) | **Real work — keep.** 256 insertions of env visuals. Base is `cd897623`, older than `main`, so diff against `main` carefully. |
| `stash@{1}` "pre-existing lobby_1.json WIP" | `server/data/worlds/lobby_1.json` only | **Discard.** A runtime world-save state; `server/data/worlds/lobby_*.json` is gitignored on `main`. |
| `stash@{2}` "my in-progress changes on netphysics" | 22 files. Real: `client/src/1-kernel/core/types.ts` (+158) · `frontier-quests.ts` (+689) · `frontier-archetypes.ts` (+9) · `packages/shared-contracts/src/gameplay/{index,progression}.ts` (+17) · `news-feed.ts` (+18) · `world/aurelia-npcs.ts` (+17) · **`server/src/data/itemCatalog.ts` (+151)** · **`server/src/gameplay/GameplayTypes.ts` (+78)** · **`server/src/index.ts` (+11)** · **`server/src/rules/AbilityRules.ts` (+258)** · **`server/src/session/playerValidationRuntime.ts` (+14)** · `server/data/characters.json` (+52) · `AureliaFrontierWorldBuilder.ts` (+15) · `EngineBootstrapper.ts` (+5) | **Real work — keep the listed files.** `DataRegistry.ts` (7,095) and `phase5-ui.ts` (801) are churn — verify before taking. `packages/shared-contracts/**` is **lead-only**; this one is applied by a lead, so that is satisfied. |
| `stash@{3}` "temp-dummyenemy-newer" | `DummyEnemySystem.ts` (+239/−333) | Diff against `main` and take only what `main` lacks. |
| `stash@{4}` "WIP on main: 721f03d … enhance coverage" | `AureliaFrontierWorldBuilder.ts` (+213/−90) | **Real work — keep.** 303 lines on the world builder. |
| `stash@{5}` "WIP on main: 01538aa … frontier loot" | `DummyEnemyVariants.ts` (+15/−149) | Mostly deletions — likely already landed. Diff and keep only the delta. |

### M0.8 · The never-recover list

- `client/src/2-systems/render/CrunchyModernPipeline.ts` (261) and `PS1Renderer.ts` (31) — **deliberately** deleted; `main` uses `PS1RenderingPipeline.ts`.
- The **~70 junk root files** on the sprint/remote branches (`the`, `will`, `{}`, `{`, `d`, `prisma`, `sandbox-test`, `game-server-deploy*.tar.gz`, `adds`, `builds`, `can`, `does`, `flies`, `has`, `never`, `opens`, `paints`, `runs`, `syncs`, `throws`, `uses`, …) — shell-redirect accidents.
- `archive/wip-pre-refactor-2026` (`f57703e2`) — a pre-refactor snapshot, 363,688 lines *behind* `main`.
- The **older** auth revision on `022fdb19` (`jwt.ts` 98 vs 195, `oauth-routes.ts` 522 vs 701, `request-auth.ts` 180 vs 296, `session-store.ts` 78 vs 229, `user-identity-store.ts` 114 vs 268, `LobbyManager.ts` 420 vs 700) — take only that branch's **3 client files**; use `2193809e` for the server.
- `client/src/4-runtime/gameplay/modes/DriftBombBuyMenu.ts` (368) from `6d40dc51` — `main` has the same feature at `client/src/2-systems/gameplay/modes/DriftBombBuyMenu.ts` (430). Duplicate, not a gap.

### M0.9 · Write the recovery manifest

`docs/RECOVERY_2026-10-19.md`: every file recovered, its source commit, and **every file deliberately not recovered and why**. This is the check-then-delete receipt and the next agent's map.

### M0 gate

**The player walks** (M0.0) · `npm ci` green · `npm run type-check` green · **the 12 previously uncollectable suites now collect and pass** · `npm run build` green · `client/src/assets/audio/` present and its consumers resolve · the manifest is written.

---

## 4. Milestone 1 — CLEANUP (leads only)

Order matters: **manifest → tags → worktrees → branches → stashes → prune.**

1. **Verify every tag resolves** (`git tag -l` + `git show --stat <tag>`). A tag pointing at a bad commit is worse than no tag.
2. **Audit all 21 worktrees** for uncommitted work: `git status --short` in each. The four newest were clean when checked; the rest must be verified, not assumed. **Anything uncommitted is a commit to its branch before the worktree is removed** — that is the whole lesson of the last session.
3. **Remove the worktrees:** `git worktree remove <path>` (after `git worktree prune` for stale entries).
4. **Delete the branches** — only after `git merge-base --is-ancestor <branch> main` confirms the content landed, **or** the branch is covered by an `archive/*` tag. Delete the 22 content-identical base-40 branches as a group (recovering from all of them would be 22× duplicate work).
5. **Drop the 6 stashes** — **only now**, after each has a branch under `archive/stash-*`.
6. **Prune:** `git worktree prune` + `git branch --merged main` cleanup.
7. **Verify:** `git branch -a` shows only `main`, the `archive/*` tags, and the new wave branches.

**Rule:** `archive/*` tags stay until the wave is finished and the manifest is published. Deleting the branches is not deleting the content — but only because the tags exist.

---

## 5. Milestone 2 — Make the gate real, and place the team (leads + 2 CI workers)

Without this, the wave has no ritual and the next merge-all repeats 2026-10-17.

### M2.1 · The gates

- Add `node scripts/validate-agent-doctrine.mjs` **and** `node scripts/validate-authority-enforcement.mjs` to `validate:hardening` (`package.json:38`) so `npm test` and CI share **one** definition of "the checks" (`ci.yml:3-6` says this explicitly — *"adding a parallel definition of 'the checks' in two places is how the two drift apart within a month"* — and that is exactly what happened). Add both as CI steps.
  **Verify:** plant a known doctrine violation in a scratch file; `npm test` must fail. Remove it.
- Set `test/vitest.config.ts:24-27` to the **true measured** values (35.66 / 27.31 / 36.21 / 37.04), with a comment that 95% was never evaluated and the new number is a **floor that may only rise**. Add `--coverage` to the CI test step. Add `packages/shared-contracts/src/**/*.ts` to `coverage.include`.
- Add `test/tsconfig.json` (extends the client config, `noEmit`, includes `test/**` + the aliases `test/vitest.config.ts` already defines) and a `type-check:test` script in CI.
- Add `scripts/validate-no-silent-deletion.mjs`: diff against the previous `main` commit, fail on any **deletion** of a tracked source file unless it is listed in `scripts/deletion-allowlist.json` with a one-line reason. Cheap, and it makes "I deleted a whole subsystem" a visible act.
- **Decide `render.yaml`:** it is an unused alternative blueprint and it is *wrong* (builds `dist-bundle/`, starts `dist/`). **Recommendation: delete it** and keep one deploy path — a second, wrong deploy definition in the repo is the same drift failure as the CI checks. (Reversible; your call.)

### M2.2 · Write the ~10 engine-specific agent roles

`.kilo/agents/` currently holds one generic React/CSS specialist, which does not apply to this engine. AGENTS.md §8: *"If it is a whole subsystem's worth of traps, add or update the matching role in `.kilo/agents/`."*

Create, each carrying the doctrine's named traps for its subsystem (so an agent does not rediscover them):

`server-authority` · `netcode` · `client-render` · `client-gameplay` · `client-ui-ux` · `editor-tools` · `audio` · `build-release` · `qc-lead` · `content`

Frontmatter shape (match the existing file's `mode` / `description` / `options.id` / `permission` keys). Delete `frontend-specialist.md`.

Each role's body should carry the §3 shapes relevant to it — e.g. `client-render` gets *the later pass that undoes the builder*, *the sphere the renderer tested*, *the texture the material owned*; `netcode` gets *two builders of one mapping*, *the correct answer to a question nobody asked*; `qc-lead` gets *the test that can't fail*, *the accidental pass is indistinguishable from a fix until you mutate*.

### M2.3 · The file-ownership table — the contract

**Lead-only (from AGENTS.md §9, plus this wave's additions):**
`client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator*.ts` · `client/src/4-runtime/runtime/bootstrap/phase5-ui.ts` · `client/src/4-runtime/runtime/bootstrap/UICompositionCoordinator.ts` · `client/src/2-systems/assets/PrefabSystem.ts` · `client/src/2-systems/assets/PrefabVisualSource.ts` · **`packages/shared-contracts/**`** · `AGENTS.md` · `docs/AGENT_DOCTRINE.md` · `scripts/validate-agent-doctrine.mjs` · **`server/src/core/GameSession.ts`** · **`client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts`** · **`client/src/4-runtime/runtime/foundation/GameLoop.ts`**

**This wave's additions** (`GameSession.ts`, `EngineBootstrapCore.ts`, `GameLoop.ts`, `bootstrapInputStack.ts`) are called out because they are the files that most of the wave's tasks want to touch. Their owners are named in the task tables; everyone else files a one-line request. `EngineBootstrapCore.ts` and `bootstrapInputStack.ts` are **M0.0's** — the walking fix lands there first, so any worker touching them later merges on top of a fixed base.

### M2.4 · Create the wave's worktrees

`git worktree add .kilo/worktrees/<slug> -b feature/<team>-<slug> team-<x>/integration` for each of the 16 workers. One integration branch per team: `team-a/integration`, `team-b/integration`.

### M2 gate

CI green on a push · the doctrine gate **proven** to fail on a planted violation · `npm test` green · the 10 role files exist · the ownership table is published on the board.

---

## 6. Milestone 3 — WAVE 1: 16 workers, 2 teams

**Rule for every worker:** own your files, write a test that can fail, run `npm run type-check && npm run validate:architecture && npm run validate:doctrine` plus the touched vitest suites, commit WIP to your own branch (**never stash**), and hand off with the command + result as evidence. A clean type-check alone is not done (AGENTS.md §6).

### Team A — Client Experience (8 workers)

| # | Task | Owns (exclusive) | Notes |
|---|---|---|---|
| **A1** | **Fixed-step backbone + physics tick** *(spine — lands first)* | `client/src/4-runtime/runtime/foundation/GameLoop.ts` (lead-owned, assigned), `client/src/2-systems/gameplay/systems/physics/**`, `client/src/1-kernel/core/kernel/TickManager.ts`, `client/src/0-foundation/foundation/TripleBuffer.ts` | `GameLoop.ts:132-136` clamps dt to 0.1 s with no accumulator → the simulation is frame-rate dependent. `TickManager.ts:12` and `TripleBuffer.ts:105` already implement a correct fixed-step + alpha and are **unused**. Wire `PhysicsSystem.update` into the aux-system tick map with a fixed-step accumulator + interpolation; pass the timestep into `RapierPhysicsKernel.step()` (`:185-192`, currently takes none) and set `world.timestep`; set Rapier collision groups from `COLLISION_MATRIX` (`PhysicsSystem.ts:52-61`) or delete the matrix; remove or implement `(physicsSystem as any).wakeUp(entityId)` (`PlayerPossessionService.ts:318`). **The hand-rolled capsule solver stays the single gameplay authority** — it has server parity; Rapier does not. |
| **A2** | **Animation system** *(after A1 — clip time depends on the sim clock)* | `client/src/2-systems/gameplay/systems/animation/**` (new), `client/src/2-systems/assets/GltfModelCache.ts`, `client/src/2-systems/assets/AssetRegistry.ts` | `AnimationComponent` `{clip, speed, loop, blendTime}` · `AnimationSystem` with one `THREE.AnimationMixer` per entity + cross-fade · loader keeps `gltf.animations` (`GltfModelCache.ts:501` discards them today; `createPlaceholderGLTF` hardcodes `animations: []`) · a state machine (state → clip + transition table) · clip events (a footstep marker drives the existing footstep audio) · **clip time from `Engine.time`, never `performance.now()`** — or replays diverge. The procedural path stays the default for entities with no authored clip. **Feature-flagged** until proven; the render path is the source of half the AGENTS.md §3 entries. |
| **A3** | **Error boundary + client crash reporting** | `client/src/bootloader.ts`, `client/src/4-runtime/runtime/foundation/ErrorBoundary.ts` (new), `client/src/4-runtime/ui/ErrorPanel.ts` (new) | Catch → **pause the sim** → save state → player-facing "Something went wrong" panel with *Retry* / *Return to menu* (reuse the boot-failure modal at `bootloader.ts:370-467`) → re-throw so the global handler still fires. The client must treat **any non-2xx** from `/api/diagnostics/crash` as a failure, so `persistCrashDump` actually runs. |
| **A4** | **Localisation** | `packages/shared-contracts/src/i18n/**` **(lead-only → lead-request)**, `client/src/4-runtime/ui/MainMenuRenderer.ts`, `client/src/4-runtime/ui/HUDSystem.ts` | `StringTable` + `t(key, params)` + `Locale` type. Scope the first slice to **main menu + settings + HUD** — not "all strings". Set `lang`/`dir` on the document root; support `dir="rtl"`. Add a lint (extend `scripts/validate-template-literals.mjs`) scoped to the extracted panels. `SettingsPanel.ts` is **A5's** file — A4 files a lead-request for its strings. |
| **A5** | **Accessibility beyond ARIA** | `client/src/4-runtime/ui/SettingsPanel.ts`, `client/src/4-runtime/ui/OGUITheme.ts`, `client/src/2-systems/gameplay/systems/rendering/FeelLayer.ts` | `prefers-reduced-motion` is CSS-only (`OGUITheme.ts:496-506`); the FeelLayer trauma-shake / FOV impulse never consults it → gate shake amplitude and FOV impulse, keep a non-motion colour cue. Colourblind palette reusing the existing silhouette/colour system. UI scale reusing the HUD's existing whole-HUD scale. Captions for `NPCConversationUI` voice lines. **Every toggle needs a reader in the same commit** — the five dead settings fields were correctly removed for exactly this reason. |
| **A6** | **Resource residency + load budgets** | `client/src/2-systems/gameplay/systems/assets/**`, `client/src/2-systems/gameplay/systems/rendering/EntityRenderer.ts` | Wire `ResourceManager` (`:43`; constructed at `EngineBootstrapCore.ts:304`, **zero call sites**) into the tick. Make `AssetCache` real — IndexedDB, content-addressed on `contentHash` (`:64`), and derive the cache-bust from the hash instead of the literal `'?v=1'` (`GltfModelCache.ts:58`). Load budget: ~6 concurrent fetches, per-request timeout, bounded retry, `AbortController`. Unify the two failure policies (`loadGLTF` swallows → placeholder that never retries `:229-243`; `loadTexture` rethrows `:292-295`) and surface "some content is missing" to the player. Report asset bytes to the loading screen (`AureliaLoadingScreen.ts:121` already reports real world-gen stages). A **GPU byte** budget, not a count. Fix the per-entity `CanvasTexture` leak (`EntityRenderer.ts:171,206` — 200 cycled entities leak 200 × 128² textures); cache by key like `EnemyHealthBars.ts:151` does. |
| **A7** | **Adaptive quality + real budgets** | `client/src/1-kernel/core/PerformanceBudgets.ts`, `client/src/2-systems/render/PS1RenderingPipeline.ts` | `PerformanceBudgets.ts` is the whole file: **one** number. Add draw-call, triangle, shadow-caster and material budgets and make a dev build **fail** on them, as the webpack bundle budget already does (`client/webpack.config.js:365-374`, `performance.hints: 'error'`). Drive the internal scale from a frame-time feedback loop between documented bounds — `PS1RenderingPipeline.ts:558` (`applyOverrides`) already rebuilds render targets only on change, so a measurement is not polluted by shader compilation. Expose the tier in settings **with a reader**. |
| **A8** | **Client observability + analytics** | `client/src/4-runtime/analytics/**`, `client/src/4-runtime/diagnostics/**` | `AnalyticsService` is 271 lines of real code that is **permanently disabled** (`_enabled = false` at :87) — all six production `track()` calls are no-ops, while the consent UX is already real (`bootloader.ts:66-99` renders a labelled opt-in checkbox). Flip the switch behind that consent, or delete the service. A fully-built subsystem switched off is the same shape as the dead settings fields. |

### Team B — Server & Box (8 workers)

| # | Task | Owns (exclusive) | Notes |
|---|---|---|---|
| **B1** | **Capacity config + handshake simulation profile** | `server/src/system/CapacityConfig.ts` (new), `server/src/system/RoomCapacity.ts`, **`packages/shared-contracts/src/network/**` → lead-request** | The numbers that decide whether the box survives: `MAX_SESSIONS_PER_PROCESS` (32), `MAX_FRONTIER_PACK_ACTORS` (512), the tick rate (60 Hz), `MAX_PLAYERS_PER_SESSION` (256), relevance radius, `WS_MAX_PAYLOAD_BYTES` (64 KB), `HTTP_JSON_LIMIT` (128 kb). Resolve them once from the environment at startup, log them at boot, serve them on `/status`. **One cap, one owner, transported — never duplicated:** `MAX_FRONTIER_PACK_ACTORS` lives in shared-contracts (client + server), so the client must not read an env var. The transport already exists: the client sends `protocol` in `HOST_GAME`/`PLAYER_JOIN` (`MultiplayerClient.ts:1696,1708`) and validates the server's answer in `_validateServerProtocol` (`:1291`); the wire type is `protocol?: Record<string, unknown>` (`events.ts:8,23`, `commands.ts:48,62`). Add a `simulation` block `{tickRateHz, maxPackActors, relevanceRadiusM, snapshotSchemaVersion}` and have the client read the tick rate from it instead of assuming 60. **This also replaces the 60/s `TICK_SYNC` broadcast** (`GameSession.ts:1526`) — the tick rate is constant for a session and belongs in the handshake. |
| **B2** | **Idle-unload sweep + session lifecycle** | `server/src/session/sessionLifecycle.ts` (new), `server/src/system/LobbyManager.ts` → `GameSession.ts` hookup is a **lead-request** | `PERSISTENT_WORLD_IDLE_UNLOAD_MS` (6 h) is documented in `RoomCapacity.ts` as **"NOT WIRED — read this first … an empty frontier's session ticks until the process recycles it"**, and `LobbyManager.pruneDisconnectedRooms` contains a comment claiming it bounded something it does not. Wire it where sessions are stopped (`GameSession.stop()`) — not in the lobby pruner, which answers "is this room empty" and would turn a two-line rule into a lifecycle policy. An empty frontier must not unload while a player is in it. Env-tunable. |
| **B3** | **Server instrumentation + `/metrics` + logging** | `server/src/index.ts`, `server/src/system/RuntimeMetricsStore.ts`, `server/src/session/DiagnosticsHelper.ts` | Publish the 10+ existing `getDiagnostics()` collectors plus **tick duration (p50/p95/max)**, mob count per session, players per session, snapshot bytes (`SnapshotBroadcast.ts:570-600` already tracks them and **no controller uses them**), RSS/heap and event-loop lag. Prometheus-text `/metrics`. Structured logging: one JSON line per event with `sessionId`/`playerId`/`tick` correlation, behind a log-level env var. A tick watchdog. **Gate the ungated 60 Hz log** (`SnapshotBroadcast.ts:410-418`) with `snapshotAuditEnabled()` exactly like its sibling at `GameSession.ts:2586` — this is the 16 GB disk incident. Add a **bandwidth controller** that acts on the byte numbers instead of only reporting them. |
| **B4** | **Load harness + measurement** | `scripts/load-harness/**` (new), `scripts/stress-test.mjs` | `scripts/stress-test.mjs` advertises three commands that do not exist (`client/package.json` `test:stress:5knpc`, `test:stress:multiplayer`, `test:stress:quick` all point at it). Replace it with a real headless driver that opens N WebSocket clients and reports CPU, RSS, tick duration, snapshot bytes and bandwidth. **This is the "then measure" half** — B1's caps get their final values from B4's numbers, written into `RoomCapacity.ts`'s docblock (which currently says *"Nothing here is measured yet"*). |
| **B5** | **Lag simulator repair → tick-rate change** | `client/src/3-network/network/LatencySimulator.ts`, `client/src/3-network/network/NetworkManager.ts` | `LatencySimulator` is dead and implements the wrong interface (`INetworkTransport`, while the client uses a raw `WebSocket`), so prediction and interpolation have **never** been exercised under lag in the real transport. Repair it (or write a real lag-injection proxy). Then: the premise for 60 Hz is false — the client already interpolates (`ReplicationSystem.ts:33-36`, `NetworkSyncSystemBindings.ts:176-177`). Prove remote players are smooth at 20 Hz with 150 ms of injected lag, then let **B1** apply the lower tick rate through the config (no `GameSession.ts` edit). A 20 Hz server tick is 2-3× cheaper — the single biggest saving on a €2 box. |
| **B6** | **systemd unit + deploy script + Caddy + backup** | `deploy/**`, `server/scripts/build.ts` | The unit runs as **root** today (`deploy/game-server.service:12-13`) and has **no `RestartSec=`** → 5 restarts in ~500 ms and `StartLimitBurst=5` blocks the unit; with `DataPaths.ts:101-111` throwing at module load, a boot-time crash leaves the server permanently dead. Add `RestartSec=5`, `User=`/`Group=`, `WorkingDirectory=`, `Environment=GAME_DATA_DIR=/var/lib/game-server` (the data root must live **outside** the release dir, or a deploy that rsyncs over `/opt/game-server` deletes the saves), `MemoryMax=`/`MemoryHigh=`, `NoNewPrivileges=true`, `PrivateTmp=true`, `ProtectHome=true`, `ProtectSystem=strict` + `ReadWritePaths=` (the current `ProtectSystem=off` is because of "NAMESPACE exit-code 226 on Hetzner" — exit 226 is about *namespace* features, and `ProtectSystem=strict` is not one; **verify on the box**). `StandardOutput=journal` with `SystemMaxUse=` bounded. Then `deploy/deploy.sh`: build → rsync → `systemctl restart` → poll `/health` → **verify the served bundle hash equals the built bundle hash** (the stale-Caddy-root bug cost three days). Also `server/scripts/build.ts:13-23` → add `minify: true`. |
| **B7** | **CI gates, coverage ratchet, test tsconfig, deletion guard** | `.github/workflows/ci.yml`, `test/vitest.config.ts`, `test/tsconfig.json` (new), `scripts/validate-no-silent-deletion.mjs` (new), `scripts/deletion-allowlist.json` (new), `package.json` | Implements M2.1. The doctrine gate has **no automated execution path** today (`scanAgentDoctrine()` runs only from `main()`). Coverage thresholds declare 95% while the truth is 35.66% and are never evaluated. `test/**` is in no tsconfig (~480 files, zero static checking). The deletion guard makes "I deleted a whole subsystem" a visible act. |
| **B8** | **Netcode gap backlog** | `client/src/3-network/**`, `server/src/session/playerInputRuntime.ts`, `server/src/snapshot/**` | The deferred netcode items, now that the server is real: **input redundancy** (one input per packet, latest-wins — a lost packet loses the jump's rising edge forever; `MultiplayerClient.ts:761-771`, `playerInputRuntime.ts:34-50`) · **entity AOI** (the `AoiBroadcaster` grid is rebuilt every tick at `GameSession.ts:2628` and **never queried** — `getRelevantEntities` has zero call sites — so the full O(players × entities) scan still runs at `SnapshotBroadcast.ts:247-303` while the grid is thrown away) · **bandwidth caps** inbound and outbound · **`NetworkSnapshotReconciler`** (dead, along with `DeterminismValidator`, `VisualDriftCompensation`, `SnapshotVisibilityDebugger`) so the server's `positionHash` is finally validated by a client. |

### Team-A dependency

**A1 must land and be green before A2 starts** — the animation clip time depends on the simulation clock A1 introduces. Everything else in Team A is independent.

### Shared-file protocol

`packages/shared-contracts/**` is **lead-only**. A4 (i18n table), B1 (handshake `simulation` block) and B8 (reconciler contract) each file a **one-line request**; the leads batch them in the merge pass. `SettingsPanel.ts` is A5's; A4's strings there go through the same route.

### M3 gate

Per `docs/WORKTREE_MULTI_AGENT_WORKFLOW.md` §6, per branch:
```
npm run type-check
npm run validate:architecture
npm run validate:authority
npm run validate:doctrine
npx vitest run --config test/vitest.config.ts <touched tests>
```
Then leads merge worker branches into their team integration branch one at a time, resolving conflicts, and write a team handover note. Cross-team sync → `integration/wave-1` → the full suite → fast-forward `main`.

---

## 7. Milestone 4 — The box

**User actions** (an agent cannot create a Hetzner account): provision a fresh box, add the SSH key, point `ogui.duckdns.org` at it, disable root-password login.

**Agent/lead actions:**
- `ufw logging off` (a scan burst filled the disk once) + **fail2ban**.
- Caddy with the root at **`/opt/game-server/client/dist`** — the handoff records three days of a stale build served from the wrong root (`docs/SESSION_HANDOFF_2026-10-10.md:182-196`).
- Install `deploy/game-server.service` with B6's hardening; `systemctl enable`.
- `GAME_DATA_DIR=/var/lib/game-server` with the layout the stores expect: `accounts/`, `characters/`, `inventories/`, `worlds/`, `sessions/`, `diagnostics/`, `runtime_metrics/`. Verify the churny files stay out of git (`.gitignore` already covers `server/data/auth-sessions.json`, `user-identities.json`, `inventories/*.json`, `worlds/lobby_*.json` — check the character store and diagnostics output too).
- **A backup that has been restored at least once.** The world snapshots and inventories are the only irreplaceable data. Nightly tar + an off-box copy, then a **restore test** — an untested backup is not a backup.
- **Rotate the Hetzner root password** (it is in a chat transcript).
- Run the load harness (B4) against the real box and write the measured capacity into `RoomCapacity.ts`'s docblock.

---

## 8. Deferred — listed, not planned in this wave

**Lifecycle.** ~158 global DOM listener registrations against **one** `TeardownRegistry` instance. `ResourceScope` is an empty shell — `playScope` is created, disposed, and never populated, so the "PURGE lingering prior play-session resources" comment at `EngineLifecycleManager.ts:56` describes nothing. `stopGameLoop()` leaves every update/render callback registered. *Keep the good parts:* `AureliaInstancedProps` chunking, the `space: 'world' | 'render'` declaration, the `GpuTimer` disjoint handling, the LRU-with-real-dispose.

**Tooling.** No ESLint, Prettier, `.editorconfig`, dead-code / circular-dependency / unused-export check. `docs/UNWIRED_PRIMITIVES.md` is a manual one-file manifest and misses at least six unwired modules: `SimulationRenderBridge` (the only fixed-step + alpha facility in the tree), `SimulationWorkerClient` / `WorkerRapierBackend`, `ResourceScope`, `PerformanceMonitor` (whose constructor starts an uncancellable rAF loop — a leak the moment it is imported), `RuntimePerformanceMode`'s unreachable `RELEASE` tier, `TripleBuffer`.

**Versioning.** No `ENGINE_VERSION` constant; eight hardcoded copies; the news feed ships `v0.3.1`; `scripts/build-sdk-release.mjs:42` publishes the SDK as `0.3.0`; `shared/PhysicsConstants.ts` is a stale **fourth** copy of the physics constants — missing `PLAYER_AIR_JUMPS_MAX` and `PLAYER_STANDING_HALF_HEIGHT` — imported by two tests that do not compare it against the others.

**Docs.** `ENGINE_OVERVIEW.md:3,15` points at `archive/root-md/`, which does not exist. `docs/INDEX.md:4,8,10` says v0.3.1 and "Production ready"; `:48` sends a new contributor to a 393-line sprint task list. `render.yaml:12` says `prisma/schema.prisma` exists (it does not). `test/coverage-report.md` claims 12 files / 62 tests against a real ~480. `README.md:26` claims 636 tests.

**Repo hygiene.** The root is littered with `.out` / `.log` scratch files and empty directories (`applies/`, `never/`, `resolves/`, `Phase3/`, `tsc/`). `test/server/__probe.test.ts` writes to a developer-specific absolute path and will fail on the `ubuntu-latest` runner. `test/shared/__scratch_probe.test.ts` is an `it()` with zero assertions. `test/coverage/TestSuiteCoverageSummary.test.ts:61-68` asserts against a hardcoded array declared in the test file, so it cannot fail.

**Horizontal scaling / Redis / session affinity.** A €2 box is one process; `RoomCapacity.ts` is explicit that the path to many players is sharding, not a bigger constant.

**The engine SDK packaging track** (semver, npm publish, examples, plugin API stability) — deferred in favour of the game.

**The "multiplayer boxed experience"** — the idea of shipping the game as a
*boxed* multiplayer experience: one self-contained server image plus the
client bundle, deployed as a unit, with the whole session (lobby, world,
mobs, progression) contained inside it. Listed here at the owner's request
so it is not lost between waves; it is **not** planned in this wave, and it
is deliberately NOT the same thing as Milestone 4's box — M4's box is the
infrastructure (Hetzner, systemd, Caddy) that this wave already builds, and
this is the *product* shape built on top of it: a single bounded session
rather than a persistent world, which is the shape the frontier's current
`RoomCapacity` / sharding notes keep describing as the path to many players.

The overlap is deliberate and worth stating plainly: the *tick protocol* and
the *60 Hz premise* work in M1 is what makes a boxed session cheap, because a
self-contained session does not need the 60/s `TICK_SYNC` to keep a handful
of clients in step. The order the plan already has is the right one — the
protocol first, the box second, the product shape third.


---

## 9. Risks

| Risk | Mitigation |
|---|---|
| **Registering `entityManager` wakes nine dormant `onEntityUpdated` consumers**, including `CollisionVisualizer.rebuildEntity` per entity per frame — a per-frame cost never paid before, against up to 512 frontier mobs | M0.0 requires a **before/after frame-time measurement** and states the fallback: if frame time regresses, register a narrower path (sync only the local player's mesh) and record in the docblock why the bridge is still not the owner. Do not leave the entity moving under a frozen mesh. |
| **The restored bridge and `DummyEnemyVisualSync`'s direct mesh write may both write the same transform** | M0.0 part 3 requires checking for a double-write and either removing the workaround or re-stating its docblock. A docblock that describes a dormancy that no longer exists is exactly the "field that lies" shape AGENTS.md §3 warns about. |
| The recovery touches the exact files a merge-all destroyed once | M0 uses three explicit mechanisms (additive restore / diff-apply / cherry-pick) and never a tree merge. One commit per step. M2.1's deletion guard makes a repeat visible. |
| Restoring `server/src/index.ts` (189 → 1,850 lines) against a newer `main` conflicts | Take it as a diff, not a file. The compiler and the 12 suites are the arbiter. `main`'s `GameSession.ts` and `sessionContracts.ts` already carry the APIs the restored index calls. |
| The stash recovery re-applies work `main` already has | Each stash goes to a throwaway branch and is diffed against `main`; only the delta is taken. `stash@{1}` is discarded outright (a runtime world-save state). |
| A tag points at a bad commit and the "nothing is lost" guarantee is false | M1 step 1 verifies every tag resolves before any deletion. |
| `git stash pop` during recovery re-triggers the original loss | The stash rule is written into the safety section and the branch-before-drop step is M0.2, before any stash is touched. |
| 20 agents on a free-credit plan burn credits fast | Milestone-gated, not fan-out-first: 4 leads do M0–M2, and only then do 16 workers start. Parallelism is *within* a team on disjoint files. |
| Workers collide on shared files | The ownership table (M2.3) names the three contested files explicitly; everything else is exclusive. `packages/shared-contracts/**` and the leads' files are lead-only with a one-line request protocol. |
| A1 and A2 both need the render path and the sim clock | A1 is explicitly the spine and lands first; A2 starts after A1 is green. |
| The box work needs the server fixed first | M4 is after M3's B1/B2/B3/B6. |
| 20 agents produce 20 handovers | Leads own the team handover notes; one merged note per team, and the leads' cross-team note synthesises the wave. |

---

## 10. Validation

```bash
# M0 — all of these must be green before the cleanup starts
npm ci                                   # from a clean node_modules
npm run type-check
npm run validate:architecture
npm run validate:authority
npm run validate:doctrine
npm test                                 # includes the 12 previously-uncollectable suites
npm run build
node server/dist-bundle/server.js &
curl -s localhost:8080/health
curl -s localhost:8080/status
curl -s localhost:8080/news
curl -s localhost:8080/servers
```

| Milestone | Proof |
|---|---|
| **M0.0** | **Press `W` in singleplayer and the avatar walks** — the entity's position changes *and* the mesh follows it *and* the camera turns with the mouse. `[stepLocalInput] CALLED` appears in the console; `[PC-UPDATE] update called` appears. Frame time measured before and after registering `entityManager`, with the delta recorded. The regression guard fails when the `onUpdate` block is removed. |
| M0.1 | `npm ci` succeeds from a clean `node_modules`; the lock diff contains only the `compression` entry, the `dev: true` flag and the version fields |
| M0.2 | Every `archive/*` tag resolves and shows the expected files |
| M0.3 | The 12 suites that could not be collected now collect and pass |
| M0.4 | `client/src/assets/audio/` exists and its consumers resolve at runtime |
| M0.5 | The PlayController camera-rotation regression case exists in `test/client/engine/foundation/PlayController.test.ts`, and the remaining 7 named commits are applied |
| M0.7 | Each recovered stash's diff against `main` is recorded in the manifest |
| M1 | `git branch -a` shows only `main`, `archive/*` tags and the new wave branches; `git worktree list` shows only the new wave's worktrees; `git stash list` is empty |
| M2.1 | A planted doctrine violation fails `npm test`; a planted file deletion fails the new guard |
| M2.2 | All 10 role files exist and load |
| M3 | Per branch: type-check + architecture + authority + doctrine + touched vitest. Per team: merged, green, handover note written. |
| M4 | `systemctl restart` after a deliberate crash recovers within `RestartSec`; the unit runs as a non-root user; `GAME_DATA_DIR` survives a deploy; the served bundle hash equals the built hash; a backup restores |

---

## 11. Explicitly out of scope

- Horizontal scaling / Redis / session affinity.
- A real database — `prisma/schema.prisma` does not exist; the auth layer is in-memory stores plus JSON files by design.
- The engine SDK packaging track.
- The `docs/` de-drift pass (listed in §8).
- Mobile/touch platform work beyond what already exists.
- The `docs/editor/` 49-item backlog and the root-file cleanup.
