# Wave 1 — the task list

**16 workers, 2 teams, one wave.** From
`.kilo/plans/1792435295531-engine-production-readiness-plan.md` §6 (M3) and
`docs/WORKTREE_MULTI_AGENT_WORKFLOW.md` §4.

**The contract every worker works to**

1. **Own your files.** The "Owns" column is EXCLUSIVE. A shared coordinator
   file is lead-only — see [`WAVE_OWNERSHIP.md`](WAVE_OWNERSHIP.md) — and a
   worker that needs one files a one-line request.
2. **Write a test that can fail.** Then PLANT the defect and show the test
   fails. A guard that has never been shown to fail is a guess.
3. **Run** `npm run type-check && npm run validate:architecture &&
   npm run validate:doctrine` plus the touched vitest suites.
4. **Commit WIP to your own branch. NEVER STASH.** The stash is shared
   across every worktree in the repository and `git stash pop` in one worktree
   applies another's stash. It has already cost a session's worth of edits.
5. **Hand off with the command AND the result.** A clean type-check alone is
   not done: it cannot see a wrong scene graph, a duplicate mapping, or a
   test that asserts nothing.

**Before you start**: `npm ci` in your worktree (195 MB, ~40 s), then
`npm run dev:contracts` — the client's type-check resolves
`@shared/contracts` from `dist/`, so it has to be built first. Do NOT link
`node_modules` to the main tree: `npm ci` through a link wipes the shared
tree, and that is the failure mode this wave already lost a day to.

---

## Team A — Client Experience (8 workers)

Branch base: `team-a/integration`. Worktree: `.kilo/worktrees/team-a-<slug>`.

| # | Task | Owns (exclusive) | What it has to do |
|---|---|---|---|
| **A1** | **Fixed-step backbone + physics tick** *(spine — lands FIRST)* | `client/src/4-runtime/runtime/foundation/GameLoop.ts` (lead-owned, assigned to you), `client/src/2-systems/gameplay/systems/physics/**`, `client/src/1-kernel/core/kernel/TickManager.ts`, `client/src/0-foundation/foundation/TripleBuffer.ts` | `GameLoop.ts:132-136` clamps dt to 0.1 s with no accumulator, so the simulation is frame-rate dependent. `TickManager.ts:12` and `TripleBuffer.ts:105` already implement a correct fixed step + alpha and are **unused** — wire them, do not write a second set. Pass the timestep into `RapierPhysicsKernel.step()` (`:185-192`, currently takes none) and set `world.timestep`; set Rapier collision groups from `COLLISION_MATRIX` (`PhysicsSystem.ts:52-61`) or delete the matrix; remove or implement `(physicsSystem as any).wakeUp(entityId)` (`PlayerPossessionService.ts:318`). **The hand-rolled capsule solver stays the single gameplay authority** — it has server parity, Rapier does not. |
| **A2** | **Animation system** *(after A1 is green)* | `client/src/2-systems/gameplay/systems/animation/**` (new), `client/src/2-systems/assets/GltfModelCache.ts`, `client/src/2-systems/assets/AssetRegistry.ts` | `AnimationComponent` `{clip, speed, loop, blendTime}`; `AnimationSystem` with one `THREE.AnimationMixer` per entity + cross-fade; the loader must KEEP `gltf.animations` (`GltfModelCache.ts:501` discards them today, and `createPlaceholderGLTF` hardcodes `animations: []`); a state machine (state → clip + transition table); clip events (a footstep marker drives the existing footstep audio); **clip time from `Engine.time`, never `performance.now()`** — or replays diverge. The procedural path stays the default for entities with no authored clip. **Feature-flagged** until proven: the render path is the source of half the AGENTS.md §3 entries. |
| **A3** | **Error boundary + client crash reporting** | `client/src/bootloader.ts`, `client/src/4-runtime/runtime/foundation/ErrorBoundary.ts` (new), `client/src/4-runtime/ui/ErrorPanel.ts` (new) | Catch → **pause the sim** → save state → a player-facing "Something went wrong" panel with *Retry* / *Return to menu* (reuse the boot-failure modal at `bootloader.ts:370-467`) → re-throw so the global handler still fires. The client must treat **any non-2xx** from `/api/diagnostics/crash` as a failure, or `persistCrashDump` never runs. |
| **A4** | **Localisation** | `packages/shared-contracts/src/i18n/**` (**lead-only → lead-request**), `client/src/4-runtime/ui/MainMenuRenderer.ts`, `client/src/4-runtime/ui/HUDSystem.ts` | A `StringTable` + `t(key, params)` + a `Locale` type. Scope the first slice to **main menu + settings + HUD** — not "all strings". Set `lang`/`dir` on the document root and support `dir="rtl"`. Add a lint (extend `scripts/validate-template-literals.mjs`) scoped to the extracted panels. `SettingsPanel.ts` is **A5's** file — file a lead-request for its strings. |
| **A5** | **Accessibility beyond ARIA** | `client/src/4-runtime/ui/SettingsPanel.ts`, `client/src/4-runtime/ui/OGUITheme.ts`, `client/src/2-systems/gameplay/systems/rendering/FeelLayer.ts` | `prefers-reduced-motion` is CSS-only (`OGUITheme.ts:496-506`) and the FeelLayer's trauma-shake / FOV impulse never consults it — gate the shake amplitude and the FOV impulse, and keep a non-motion colour cue. A colourblind palette reusing the existing silhouette/colour system; UI scale reusing the HUD's existing whole-HUD scale; captions for `NPCConversationUI` voice lines. **Every toggle needs a reader in the same commit** — the five dead settings fields were correctly removed for exactly this reason. |
| **A6** | **Resource residency + load budgets** | `client/src/2-systems/gameplay/systems/assets/**`, `client/src/2-systems/gameplay/systems/rendering/EntityRenderer.ts` | Wire `ResourceManager` (`:43`; constructed at `EngineBootstrapCore.ts:304`, **zero call sites**) into the tick. Make `AssetCache` real — IndexedDB, content-addressed on `contentHash` (`:64`) — and derive the cache-bust from the hash instead of the literal `'?v=1'` (`GltfModelCache.ts:58`). Load budget: ~6 concurrent fetches, per-request timeout, bounded retry, `AbortController`. Unify the two failure policies (`loadGLTF` swallows → a placeholder that never retries, `:229-243`; `loadTexture` rethrows, `:292-295`) and surface "some content is missing" to the player. Report asset bytes to the loading screen (`AureliaLoadingScreen.ts:121` already reports real world-gen stages). A **GPU byte** budget, not a count. Fix the per-entity `CanvasTexture` leak (`EntityRenderer.ts:171,206` — 200 cycled entities leak 200 × 128² textures); cache by key like `EnemyHealthBars.ts:151` does. |
| **A7** | **Adaptive quality + real budgets** | `client/src/1-kernel/core/PerformanceBudgets.ts`, `client/src/2-systems/render/PS1RenderingPipeline.ts` | `PerformanceBudgets.ts` is the whole file: **one** number. Add draw-call, triangle, shadow-caster and material budgets, and make a dev build **fail** on them, as the webpack bundle budget already does (`client/webpack.config.js:365-374`, `performance.hints: 'error'`). Drive the internal scale from a frame-time feedback loop between documented bounds — `PS1RenderingPipeline.ts:558` (`applyOverrides`) already rebuilds render targets only on change, so a measurement is not polluted by shader compilation. Expose the tier in settings **with a reader**. |
| **A8** | **Client observability + analytics** | `client/src/4-runtime/analytics/**`, `client/src/4-runtime/diagnostics/**` | `AnalyticsService` is 271 lines of real code that is **permanently disabled** (`_enabled = false` at `:87`) — all six production `track()` calls are no-ops, while the consent UX is already real (`bootloader.ts:66-99` renders a labelled opt-in checkbox). Flip the switch behind that consent, or delete the service. A fully-built subsystem switched off is the same shape as the dead settings fields. |

## Team B — Server & Box (8 workers)

Branch base: `team-b/integration`. Worktree: `.kilo/worktrees/team-b-<slug>`.

| # | Task | Owns (exclusive) | What it has to do |
|---|---|---|---|
| **B1** | **Capacity config + handshake simulation profile** | `server/src/system/CapacityConfig.ts` (new), `server/src/system/RoomCapacity.ts`, **`packages/shared-contracts/src/network/**` → lead-request** | The numbers that decide whether the box survives: `MAX_SESSIONS_PER_PROCESS` (32), `MAX_FRONTIER_PACK_ACTORS` (512), the tick rate (60 Hz), `MAX_PLAYERS_PER_SESSION` (256), relevance radius, `WS_MAX_PAYLOAD_BYTES` (64 KB), `HTTP_JSON_LIMIT` (128 kb). Resolve them ONCE from the environment at startup, log them at boot, serve them on `/status`. **One cap, one owner, transported — never duplicated:** `MAX_FRONTIER_PACK_ACTORS` lives in shared-contracts (client + server), so the client must not read an env var. The transport already exists: the client sends `protocol` in `HOST_GAME`/`PLAYER_JOIN` (`MultiplayerClient.ts:1696,1708`) and validates the server's answer in `_validateServerProtocol` (`:1291`); the wire type is `protocol?: Record<string, unknown>` (`events.ts:8,23`, `commands.ts:48,62`). Add a `simulation` block `{tickRateHz, maxPackActors, relevanceRadiusM, snapshotSchemaVersion}` and have the client read the tick rate from it instead of assuming 60. **This also replaces the 60/s `TICK_SYNC` broadcast** (`GameSession.ts:1526`): the tick rate is constant for a session and belongs in the handshake. |
| **B2** | **Idle-unload sweep + session lifecycle** | `server/src/session/sessionLifecycle.ts` (new), `server/src/system/LobbyManager.ts` → the `GameSession.ts` hookup is a **lead-request** | `PERSISTENT_WORLD_IDLE_UNLOAD_MS` (6 h) is documented in `RoomCapacity.ts` as **"NOT WIRED — read this first … an empty frontier's session ticks until the process recycles it"**, and `LobbyManager.pruneDisconnectedRooms` contains a comment claiming it bounded something it does not. Wire it where sessions are STOPPED (`GameSession.stop()`) — not in the lobby pruner, which answers "is this room empty" and would turn a two-line rule into a lifecycle policy. An empty frontier must not unload while a player is in it. Env-tunable. |
| **B3** | **Server instrumentation + `/metrics` + logging** | `server/src/index.ts`, `server/src/system/RuntimeMetricsStore.ts`, `server/src/session/DiagnosticsHelper.ts` | Publish the 10+ existing `getDiagnostics()` collectors plus **tick duration (p50/p95/max)**, mob count per session, players per session, snapshot bytes (`SnapshotBroadcast.ts:570-600` already tracks them and **no controller uses them**), RSS/heap and event-loop lag. Prometheus-text `/metrics`. Structured logging: one JSON line per event with `sessionId`/`playerId`/`tick` correlation, behind a log-level env var. A tick watchdog. **Gate the ungated 60 Hz log** (`SnapshotBroadcast.ts:410-418`) with `snapshotAuditEnabled()` exactly like its sibling at `GameSession.ts:2586` — that is the 16 GB disk incident. Add a **bandwidth controller** that acts on the byte numbers instead of only reporting them. |
| **B4** | **Load harness + measurement** | `scripts/load-harness/**` (new), `scripts/stress-test.mjs` | `scripts/stress-test.mjs` advertises three commands that do not exist (`client/package.json` `test:stress:5knpc`, `test:stress:multiplayer`, `test:stress:quick` all point at it). Replace it with a real headless driver that opens N WebSocket clients and reports CPU, RSS, tick duration, snapshot bytes and bandwidth. **This is the "then measure" half** — B1's caps get their final values from B4's numbers, written into `RoomCapacity.ts`'s docblock (which currently says *"Nothing here is measured yet"*). |
| **B5** | **Lag simulator repair → tick-rate change** | `client/src/3-network/network/LatencySimulator.ts`, `client/src/3-network/network/NetworkManager.ts` | `LatencySimulator` is dead and implements the wrong interface (`INetworkTransport`, while the client uses a raw `WebSocket`), so prediction and interpolation have **never** been exercised under lag in the real transport. Repair it, or write a real lag-injection proxy. Then: the premise for 60 Hz is false — the client already interpolates (`ReplicationSystem.ts:33-36`, `NetworkSyncSystemBindings.ts:176-177`). Prove remote players are smooth at 20 Hz with 150 ms of injected lag, then let **B1** apply the lower tick rate through the config (no `GameSession.ts` edit). A 20 Hz server tick is 2–3× cheaper — the single biggest saving on a €2 box. |
| **B6** | **systemd unit + deploy script + Caddy + backup** | `deploy/**`, `server/scripts/build.ts` | The unit runs as **root** today (`deploy/game-server.service:12-13`) and has **no `RestartSec=`** → 5 restarts in ~500 ms and `StartLimitBurst=5` blocks the unit; with `DataPaths.ts:101-111` throwing at module load, a boot-time crash leaves the server permanently dead. Add `RestartSec=5`, `User=`/`Group=`, `WorkingDirectory=`, `Environment=GAME_DATA_DIR=/var/lib/game-server` (the data root must live **outside** the release dir, or a deploy that rsyncs over `/opt/game-server` deletes the saves), `MemoryMax=`/`MemoryHigh=`, `NoNewPrivileges=true`, `PrivateTmp=true`, `ProtectHome=true`, `ProtectSystem=strict` + `ReadWritePaths=` (the current `ProtectSystem=off` is because of "NAMESPACE exit-code 226 on Hetzner" — exit 226 is about *namespace* features and `ProtectSystem=strict` is not one; **verify on the box**). `StandardOutput=journal` with `SystemMaxUse=` bounded. Then `deploy/deploy.sh`: build → rsync → `systemctl restart` → poll `/health` → **verify the served bundle hash equals the built bundle hash** (the stale-Caddy-root bug cost three days). Also `server/scripts/build.ts:13-23` → add `minify: true`. |
| **B7** | **CI gates, coverage ratchet, test tsconfig, deletion guard** | — | **ALREADY DONE.** This task IS Milestone M2.1, which the lead executed before the wave was fanned out. The branch carries a marker, not work. See `B7_ALREADY_DONE.md` in its worktree. |
| **B8** | **Netcode gap backlog** | `client/src/3-network/**`, `server/src/session/playerInputRuntime.ts`, `server/src/snapshot/**` | The deferred netcode items, now that the server is real: **input redundancy** (one input per packet, latest-wins — a lost packet loses the jump's rising edge forever; `MultiplayerClient.ts:761-771`, `playerInputRuntime.ts:34-50`) · **entity AOI** (the `AoiBroadcaster` grid is rebuilt every tick at `GameSession.ts:2628` and **never queried** — `getRelevantEntities` has zero call sites — so the full O(players × entities) scan still runs at `SnapshotBroadcast.ts:247-303` while the grid is thrown away) · **bandwidth caps** inbound and outbound · **`NetworkSnapshotReconciler`** (dead, along with `DeterminismValidator`, `VisualDriftCompensation`, `SnapshotVisibilityDebugger`) so the server's `positionHash` is finally validated by a client. |

---

## The one ordering constraint

**A1 must land and be green before A2 starts** — the animation clip time
depends on the simulation clock A1 introduces. Everything else in Team A is
independent, and all of Team B is independent of Team A.

## The merge pass

Per `docs/WORKTREE_MULTI_AGENT_WORKFLOW.md` §6, per branch:

```
npm run type-check
npm run validate:architecture
npm run validate:authority
npm run validate:doctrine
npx vitest run --config test/vitest.config.ts <touched tests>
```

Then the leads merge worker branches into their team integration branch ONE AT
A TIME, resolving conflicts, and write a team handover note. Cross-team sync
→ `integration/wave-1` → the full suite → fast-forward `main`.
