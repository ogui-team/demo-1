# Abandoned & Unintegrated Work — Whole-Project Audit

**Date:** 2026-11-18
**Scope:** every `.ts` / `.tsx` / `.js` / `.mjs` under `client/src`, `server/src`,
`packages/shared-contracts/src`, plus git history, branches, stashes, worktrees,
and the documentation archive (`docs/`, `docs/archive/`, `docs/_ARCHIVE/`,
`archive/root-md/`).
**Question asked:** what was built and never integrated, or was abandoned?
**Companion file:** `docs/AUDIT_ABANDONED_WORK_2026-11-18_inventory.tsv` — all
330 unreachable files, with group, status, creation date, line count and the
test (if any) that imports them.

This report deletes nothing. It is the inventory and the evidence, with a
deletion-readiness tier at the end (§11) so a cleanup pass can be decided
per item rather than in one sweep.

---

## 0. What "dead" means here — and what it does not

A file is **unreachable** when no import chain exists from any real entry point:

| Entry | Why it counts |
|---|---|
| `client/src/bootloader.menu.ts`, `client/src/bootloader.game.ts` | the two webpack entries (`client/webpack.config.js`) |
| `client/src/workers/*.ts` | the config auto-collects **every** file under `src/workers/` as its own chunk, so all seven are entries |
| `server/src/index.ts` | the only server entry (`server/package.json` `main`) |

Verified before trusting the result:

- **No `require.context`, no `import.meta.glob`, no `webpackContext`** anywhere
  in `client/` — nothing loads modules by directory scan.
- Aliases match the two tsconfig `paths` blocks exactly: `@engine/*` →
  `client/src/*`, `@shared/contracts/*` → `packages/shared-contracts/src/*`.
- Tests are **not** treated as production roots. A file imported only by a test
  is listed as `test-only`, which is a different verdict from `no-references`.

Result: **1,505 files scanned → 1,175 reachable, 330 unreachable.**
The 330 are **64,438 lines**, of which 1,262 are barrel re-exports and
**63,176 are implementation**. 66 are imported by a test; 264 have no test
mention at all. (An earlier pass that only asked "does any file import this one?"
found 112 — a lower bound, because it also skipped barrels and entry-shaped
names. The 330 is the number that survives an entry-to-leaf traversal.)

Caveat that matters: `unreachable` is a *fact about the import graph*, not a
verdict. §7 lists the items that are unreachable **on purpose**.

---

## 1. Headline numbers

| Measure | Value |
|---|---|
| Source files scanned | 1,505 |
| Unreachable from every entry | **330 files / 64,438 lines** |
| …of which implementation (non-barrel) | 258 files / 63,176 lines |
| …imported by a test (test-only, not runtime) | 66 files |
| …with no test mention at all | 264 files |
| Arrived in a single commit (`2bff8862`) and are still dead | **153 files / 33,638 lines** |
| …never modified since that commit | **147 of those 153** |
| Documented deliberate deferrals (`docs/UNWIRED_PRIMITIVES.md`) | 4 primitives + 1 half-wired chain |
| Files under `client/src/engine/` (the pre-`@engine` engine) | 31 files / 8,476 lines, 22 unreachable |

Two single facts frame everything below:

1. **Half of all dead code entered the repository in one mislabelled commit**
   (§2). It was never a build-up that stalled; it arrived complete and was never
   connected.
2. **The tree has a second, complete implementation of the game's data domains**
   — guild, mail, auction, party, mount, crafting, vendor, lifeskill, dungeon,
   dialogue, achievements, status effects, loot tables, world events — sitting
   next to the live one (`2-systems`), with tests, used by nothing.

---

## 2. The 2026-11-07 bulk import — the single biggest event

Commit **`2bff8862`**, 2026-11-07, subject:

> `Add unit and integration tests for game server components`

The message describes four test suites (server world loop, netcode relay, hub
matchmaker, attribute budget). The diff is:

| Change | Value |
|---|---|
| Files changed | 284 |
| Insertions / deletions | **+59,302 / −184** |
| `src/` files added | **203** |
| Test files added | 44 |
| Docs added | 3 |
| Parents | one (not a merge) |

The last four entries in the diffstat are those four test suites. Everything
else is a **complete parallel game implementation** that was sitting untracked in
the working tree and was swept in by that commit.

Today, of those 203 source files:

- **153 are still unreachable from every entry — 33,638 lines.**
- 50 are reachable (the parts the live engine actually adopted).
- **147 of the 153 dead ones have not been modified since the day they were
  added.** Six were touched later: `CombatExecutionEngine`, `DamageCalculator`,
  `StateTreeTCA`, `WorldSeedGenerator`, `CombatSystemOrchestrator`,
  `BiomeBlendShader` — all part of the current combat/biome plan, i.e. the only
  sign of life in the import.

What the dead 153 contain, by area:

| Area | Files | Lines | What it is |
|---|---:|---:|---|
| `client/src/1-kernel/*` | 91 | 20,010 | the full domain kernel: `guild`, `mail`, `party`, `auction`, `mount`, `lifeskill`, `crafting`, `vendor`, `dungeon`, `dialogue`, `achievement`, `status`, `loot`, `event`, `save`, `procedural`, `input`, `world`, `stats`, `social`, `ladder`, `minimap`, `economy`, `faction`, `cosmetics` |
| `client/src/engine/*` | 22 | 6,197 | standalone renderer: postprocess, cascaded shadows, decals, fog, foliage, water, particles, ribbons, terrain chunks |
| `client/src/2-gameplay/*` | 19 | 3,364 | the old app: `GameSessionController`, `CombatSystemOrchestrator`, `InventorySystemOrchestrator`, `QuestSystemOrchestrator`, `DungeonFloorOrchestrator`, `AIMobSpawnerOrchestrator`, `WorldChunkOrchestrator`, `GameModeOrchestrator` |
| `client/src/3-ui/*` | 13 | 2,300 | HUD / inventory / chat / menu / social / guild-trade / editor **bridges** for that old app |
| `client/src/4-app/*` | 5 | 575 | `ApplicationMain` (the old bootstrapper), `GameAppRunner`, `RenderSceneBridge` |
| `server/src/*` | 3 | 1,192 | `ServerRateLimiter`, `ServerNetcodeRelay`, `SQLiteAccountDatabase` test |

The important part is not the line count. It is that this is a **second owner of
the same mappings** the live tree owns: a second combat pipeline, a second
inventory grid, a second quest/achievement/status stack, a second server entry
path. Every one of them is internally consistent and tested. None is reachable.

> This is the AGENTS.md §3 family at repository scale: *two builders of one
> mapping, each correct.* The live one is `2-systems`; this one is `2-gameplay` +
> the domain kernel. Nothing compares them because nothing imports them.

---

## 3. Era inventory

Git add-dates are only partly usable: the bulk commit stamps 2026-11-07 on a
tree that was clearly authored earlier. The eras below use the docs archive,
commit messages and the code's own docblocks where git cannot answer.

### 3.1 April–May 2026 — the TITAN era and the first kernel

`docs/_ARCHIVE/` starts **2026-04-16**. The April definition
(`TITAN_DEFINITION_v0.2.9.md`) set hard acceptance criteria that are still the
shape of today's gates: 60-minute multiplayer, 5,000 NPCs at 60 fps, <150 MB
heap, 0 untracked listeners, 100 mode transitions, TTI <1.2 s. The archived
`ARCHIVE_INDEX.md` lists Phase 0–3 as complete, including a
"TRANSACTIONAL_KERNEL" and a "UNIFIED_PHYSICS_SYSTEM".

42 of the currently unreachable files were added in May 2026 (61 once the whole
330-file set is counted, not just files with zero importers). They are the
remains of that architecture:

| File | Lines | Why it is dead |
|---|---:|---|
| `1-kernel/core/kernel/GASBridge.ts` | — | GAS bridge from the pre-`AbilitySystem` era |
| `1-kernel/core/kernel/DomainMigrationPlan.ts` | — | the plan document *as code* |
| `1-kernel/core/kernel/SPRINT_A_IMPLEMENTATION_GUIDE.ts` | — | same |
| `1-kernel/core/kernel/KernelBootstrapValidator.ts` | — | superseded by `SystemContract` / `EngineBootstrapCore` |
| `1-kernel/core/SystemHealthCorridor.ts` | 40 | now a `@deprecated` re-export shim; `SystemContract` is the owner |
| `1-kernel/core/PhysicsDebugVisualizer.ts` | — | physics debug overlay, no caller |
| `1-kernel/core/CommandBus.ts` | — | pre-`PublicEventBus` command dispatch |

The May-era kernel is not "unfinished" so much as **architecturally superseded**:
the layer order, `SystemContract`, `SystemContractStore` and
`EngineBootstrapCore.createSystemContext()` replaced the mechanism this code
assumes. Deleting it removes an older mechanism, not a capability the live tree
lacks.

Two May-era documents are still cited as live: `TODO_NEXT_MONTH.md` (room
authoring verification, editor UI consolidation, doc gaps) and
`shared/PhysicsConstants.ts` — see §6.

### 3.2 September–October 2026 — the doctrine and performance era

This is the era the repo documents best, and most of its output is **live**. What
is unreachable from it is mostly *deliberate*:

| Item | Files | Status |
|---|---:|---|
| GPU primitives (`FrustumCuller`, `GpuCullingWGSL`, `IndirectDrawPlan`, `StagingRingBuffer`) | 4 / 1,397 lines | **deferred by record** — `docs/UNWIRED_PRIMITIVES.md`, tripwire in `test/core/gpu/UnwiredPrimitives.test.ts`; the frustum culler was *measured* and loses to the live path, "do not wire it" |
| Chunk-seed chain (`ChunkSeedWorker` + `ChunkSeedWorkerPool.requestSeed`) | 1 worker | pool **is** constructed in `EngineBootstrapCore`; `requestSeed` has **zero** callers; tripwire asserts both facts |
| Editor docking panels (`TextureLibraryPanel`) | 1 / 296 | built panel, never added to a dock |
| `MapVoting` | 1 / 290 | multiplayer map-vote UI, no caller |
| `CharacterEditorCore` | 1 / 814 | the largest single unreferenced UI file in the tree |
| `CameraDirector` + `CinematicShot` + `ShotPlayer` | 3 | cinematic camera, imported only by tests |
| `WorldDeltaManager`, `TerrainFlattenZoneRegistry`, `ProceduralEntitySuppression` | 3 | kernel world primitives, imported only by their own tests |
| `TitanBenchmarkOverlay` | 1 | the TITAN benchmark HUD, unreachable; the docs still cite TITAN gates |

The last row is the sharpest: the April definition's instrument
(`TitanBenchmarkOverlay`, plus `TitanWorldProductionRuntimeHelpers`) survived into
November as unreachable code, while `docs/ENGINE_GATE_STATUS_2026-11-12.md`
records gates being run by other means.

### 3.3 November 2026 — the frontier era

**Aurelia splinter refactor — abandoned mid-extraction.**
On 2026-11-10, `AureliaFrontierWorldBuilder.ts` (3,243 lines) was being split into
nine modules:

```
AureliaFrontierWorldBuilder.{barrier,lighting,paths,props,settlements,systems,terrain,water,shared}.ts
```

They total **2,198 lines** and are imported by **nothing** — not even each other
except `shared.ts`. The parent still contains its own copies of
`seededRandom`, `distanceSquared`, `createLabelSprite`, `buildBarrier`-equivalent
inline code, etc. The extraction never became the build path.

`docs/SESSION_HANDOFF_2026-11-17_collider-handshake-lockout.md` confirms it from
the other side: "`AureliaFrontierWorldBuilder.settlements.ts` and `.water.ts` are
**dead code** (imported nowhere) and still carry the old hardcoded Sunwell block
— do not revive them without porting the table-read fix."

That is a live hazard: the dead splinters are now *stale copies* of a mapping
whose live owner changed (429 collider boxes vs the splinters' older set). They
are the "second owner" shape waiting for someone to wire them up.

**Other November islands:**

| Item | Lines | Status |
|---|---:|---|
| `bootstrapMultiplayerRuntime.ts`, `bootstrapFreeplayRuntime.ts` | 2 files | the old mode bootstrappers; the live routes are `handleMultiplayerGameStart` / `ClientWorldRuntimeCoordinator` |
| `bootloader.ts` | 901 | the single-entry bootloader, superseded by `bootloader.menu.ts` + `bootloader.game.ts`; imported only by a test |
| `SimulationWorker` + `SimulationWorkerClient` + `WorkerRapierBackend` | 3 files | the "Rapier in a worker" backend, never started; `WorkerRapierBackend` says "raycast readback … not wired in milestone 1" |
| `StateVault`, `UpdateManager`, `PerformanceMonitor`, `PreloadingStrategy`, `SimulationRenderBridge`, `EngineIntegrityScript`, `CullingPassBenchmark` | 7 files | standalone runtime services, no construction site |
| `TransformGizmo.ts` | 1 | the Unreal-style gizmo, superseded by `GizmoSystem.ts` |
| `public-api.ts` × 4 (`2-systems`, `3-network`, `4-runtime`, `1-kernel`) | 4 | literal `PHASE N PLACEHOLDER` files; the real public surface is `packages/shared-contracts/src/sdk/` |
| Audio library `client/src/assets/audio/*` | **1,203 + 38 WAVs** | `EngineBeats`, `AureliaBeats`, `CombatSounds`, `CheetahmenSounds`, `CheetahmenBeats`, `CheetahmenChiptune`, `CheetahmenStageMusic` — a complete synthesised score, exported from a barrel nobody imports |

The audio one deserves its own line in the report: a game engine with 38 WAV
sample files and eight sequencer modules, and the only live audio path is
`CheetahmenAudio.ts` inside the minigame, which builds its own `AudioEngine`.
Nothing in the engine or Aurelia starts a beat.

---

## 4. Built and tested, never wired — the green-suite list

66 unreachable files are imported directly by a test. These are the most
dangerous kind of dead code because **the suite proves the module works**, and
proves nothing about whether the game uses it. The AGENTS.md §3 line applies:
*constructed is not wired, and wired is not ticked.*

The significant ones:

| File | Lines | What the test proves | Reality |
|---|---:|---|---|
| `1-kernel/combat/CombatExecutionEngine.ts` | 380+ | hit boxes, hurt boxes, hit zones | constructed only in `CombatExecutionEngine.hitZone.test.ts` and inside the dead `CombatSystemOrchestrator` |
| `1-kernel/gameplay/DamageCalculator.ts` | — | deterministic damage math | no production caller |
| `2-systems/gameplay/systems/gas/WeaponGenerator.ts` | — | deterministic procedural weapons from `WEAPON_PRESETS` | no production caller |
| `1-kernel/core/world/WorldDeltaManager.ts` | 195 | delta application | no production caller |
| `1-kernel/core/world/TerrainFlattenZoneRegistry.ts` | 239 | flatten zones | no production caller |
| `1-kernel/core/world/ProceduralEntitySuppression.ts` | 152 | suppression | no production caller |
| `1-kernel/core/CommandBus.ts` | — | command dispatch | no production caller |
| `1-kernel/core/workers/MeshBuildWorkerPool.ts` | — | off-thread mesh building | never constructed |
| `1-kernel/core/BinaryTraceExporter.ts`, `TraceWindowAPI.ts` | — | trace export | no caller |
| `2-systems/gameplay/systems/feel/{DitherOcclusion,SubFrameInput,WeaponTrail}.ts` | 3 | feel primitives | no production caller |
| `2-systems/camera/shots/*` | 3 | cinematic camera | test-only |
| `3-network/network/{DeltaApply,PredictionReconciliation,LatencySimulator}.ts` | 3 | reconciliation math | no production caller (the live path is `NetworkMovementPrediction`) |
| `server/src/gameplay/{D2InventoryGridValidator,D2TreasureClassLoot,FrontierSmithRoll,FrontierSoulstone,TomeEnhancement}.ts` | 5 | D2 / frontier loot rules | server never calls them |
| `server/src/session/sessionLifecycle.ts` | 496 | session lifecycle | server never calls it |

Two server-side findings are worth calling out individually:

- **`server/src/security/ServerRateLimiter.ts`** (476 lines, tested): token-bucket
  connection/packet limiting, payload validation, HMAC session tokens. It declares
  a module-scope singleton (`export const serverRateLimiter = new ServerRateLimiter()`),
  but the module is never imported, so **no limiter exists at runtime**. Meanwhile
  `server/src/index.ts` has its own inline per-connection guard
  (`rateLimitViolations`, `MAX_RATE_LIMIT_VIOLATIONS`) — a second owner of one
  policy, and the one that actually runs.
- **`server/src/net/ServerNetcodeRelay.ts`** (354 lines, integration-tested by
  `2bff8862`'s own commit message): a relay entry path that is unreachable from
  `server/src/index.ts`. The gate doc's "missing server net/db tests" item was
  closed by adding tests for a server that never starts.

---

## 5. Features that exist but a player cannot reach

| Feature | Where it lives | Why unreachable |
|---|---|---|
| Map voting | `4-runtime/ui/MapVoting.ts` (290) | never opened by the lobby |
| Character editor | `4-runtime/ui/character/CharacterEditorCore.ts` (814) | no menu entry; the settings panel has no link |
| Texture library panel | `4-runtime/ui/docking/TextureLibraryPanel.ts` (296) | never registered in the dock layout |
| Cinematic camera | `2-systems/camera/shots/*` | no shot is ever played |
| Runewords / set bonuses | `1-kernel/item/{RunewordEngine,SetBonusEngine}.ts` (642) | item systems never consult them |
| Procedural weapon generation | `WeaponGenerator.ts` | loot loop uses a different path |
| Music & combat SFX | `assets/audio/*` (1,203 + 38 WAVs) | barrel imported by nothing |
| Voxel building | `AureliaVoxelLayer.ts` reachable, but `VOXEL_ENABLED = false` | deliberate gate, with the reason in the constant's docblock |
| Animation suite | `AnimationFeatureFlag.ANIMATION_FEATURE_DEFAULT = false` | built and wired through `phase3-gameplay.ts` / `AnimationSuiteBridge`, off by default |
| Worker Rapier physics | `SimulationWorker` + `WorkerRapierBackend` | never constructed; main-thread Rapier is the live path |
| Chunk seed / MQTT streaming | `ChunkSeedWorkerPool.requestSeed`, `MqttChunkPublisher.publishChunk`, `ChunkTopicSubscriber` | all three ends idle (§8) |

---

## 6. Second sources of truth found during the sweep

| Thing | Owner | The duplicate | Evidence |
|---|---|---|---|
| Physics constants | `packages/shared-contracts/src/gameplay/constants.ts` | `shared/PhysicsConstants.ts` — docblock says **"Single source of truth"**, then admits it "mirrors client/src/PhysicsConstants.ts and server/src/PhysicsConstants.ts … Keep all three synchronized!" | imported by exactly **two tests**; no production importer |
| Hitstop storage | `1-kernel/core/kernel/HitstopStorage.ts` | `2-systems/gameplay/systems/feel/HitstopStorage.ts` — header says **"RELOCATED — this file is a re-export and should be deleted."** | still present, imported by nothing |
| Public API | `packages/shared-contracts/src/sdk/`, `PublicSystemRegistry`, `PublicEventBus` | four `public-api.ts` `PHASE N PLACEHOLDER` files | all four unreachable |
| Gizmo | `4-runtime/editor/tools/GizmoSystem.ts` | `TransformGizmo.ts` | unreachable |
| Bootloader | `bootloader.menu.ts` + `bootloader.game.ts` | `bootloader.ts` (901) | unreachable, test-only |
| Domain kernel | `2-systems/*` | the whole `1-kernel/*` domain set | 91 files dead from the bulk import |
| Docs index | reality | `docs/INDEX.md` header says "Last Updated: September 13, 2026 — reconciled to v0.3.1" while the docs run to 2026-11-18 and the file itself was touched 2026-11-13 | §10 |

The physics-constants one is the clean doctrine example: a comment asserting a
guarantee the repository does not provide, in a file that no production code
reads.

---

## 7. Deliberately deferred — do **not** delete

These are unreachable on purpose, with the reason recorded. Deleting them
removes a decision, not dead code.

| Item | Record |
|---|---|
| `0-foundation/foundation/gpu/{FrustumCuller,GpuCullingWGSL,IndirectDrawPlan,StagingRingBuffer}.ts` | `docs/UNWIRED_PRIMITIVES.md`; the culler was measured against the live path and **lost**; tripwire test fails if a production consumer appears without the doc being updated |
| `ChunkSeedWorkerPool.requestSeed` | documented in the same file as a *half-wired* primitive; the pool is constructed, the method is not called |
| `2-systems/gameplay/modes/DriftBomb*` (debug/validation variants) | `validate:drift-bomb`, `debug:driftbomb` scripts exist; deliberate debug mode |
| `games/minigames/demos/{BouncingPrismDemo,VoidDodgerDemo}.ts` | fixtures for `MinigameRegistry.test.ts` |
| `experiments/webgpu-bench/` | its own package (`package.json`, `README.md`, `verify.mjs`), a WebGPU SoA/indirect benchmark; not part of the client build — an experiment, kept |
| `sandbox-test/`, `examples/plugins/` | plugin SDK samples |
| `AURELIA_VOXEL` | `VOXEL_ENABLED = false` with the reason in the constant |
| Animation suite | `ANIMATION_FEATURE_DEFAULT = false`, wired but off |

One grey case: `AureliaFrontierWorldBuilder.{settlements,water}.ts`. They are
dead, but the 2026-11-17 handover says not to revive them without porting the
collider-table fix. They are **stale copies of a live mapping**, so the choice is
"delete, and keep the handover note" or "keep with a DO-NOT-REVIVE banner".
Keeping them as-is is the one option that is wrong.

---

## 8. Open work the docs record — verified still open today

| Item | Doc | Verified status 2026-11-18 |
|---|---|---|
| MQTT chunk streaming | `SESSION_HANDOFF_2026-11-16` | dead at **both** ends: `MqttChunkPublisher.publishChunk` has only test callers; `MqttGameGateway.getChunkPublisher()` has no consumer; `ChunkTopicSubscriber` is never constructed |
| AOI grid rebuilt and thrown away (B8) | `WAVE_1_MERGE_PASS.md` | `GameSession` calls `aoiBroadcaster.buildGrid(...)` every broadcast tick; `collectCandidateEntityIds` (the query) has **zero** callers |
| `Engine.time.now()` frozen at zero | `WAVE_1_MERGE_PASS.md` | still frozen "by the determinism shim" (`GameLoop.ts:47-49`); **342 call sites across 112 files** still read it |
| Inventory authority seam | `INVENTORY_AUTHORITY_PLAN.md` | appearance vs stats still separate; the unidentified listener item is untouched |
| World map M5 overlay, movement-tick proximity, client snapshot wiring | `SESSION_HANDOFF_2026-11-05_worldmap.md` | deferred, not started |
| Persistent worlds / durable state | `PERSISTENT_WORLDS_AND_SCALE.md` §3 | not done: one world per process, O(players × entities), no respec |
| Hub frame rate | `SESSION_HANDOFF_2026-11-17` | 16.6 fps, 4,416 draw calls, heap 389.7 MB, GPU-bound; open |
| Engine infrastructure audit | `.kilo/plans/1794190000000-…` | 11 domains listed (GPU, audio, transport, snapshot auth, workers, memory, reconciliation, streaming, bootstrap, commerce) — none implemented as a pass |
| Autosave producers, DBC Phase 1 | `SESSION_HANDOFF_2026-11-14` | **half-wired, and the half that landed makes it look done.** `LevelPersistenceService` has the config seam (`autosave?: AutosaveQueue \| null`) and three tested methods (`scheduleAutosave` / `loadAutosave` / `flushAutosave`; `test/client/engine/runtime/LevelPersistenceService.autosave.test.ts` and `test/client/persistence/AutosaveQueue.test.ts` are 25/25 green). But `new AutosaveQueue(` exists **only in those two test files** — the live construction site `bootstrapClientRuntime.ts:1824` passes five config fields and not `autosave`, so in a real session `scheduleAutosave()` throws "Autosave queue is not wired" and `beforeunload` never registers a flush. Commit `bb6b9392` is titled "wire LevelPersistenceService to the AutosaveQueue" and is accurate about the service being wired *to* a queue: the queue itself is never constructed. This is the audit's own shape in one commit — the seam, the tests, and the docblock all describe a working feature; nothing constructs the thing they describe |
| Terrain-worker → Aurelia colours | `SESSION_HANDOFF_2026-11-14` | **being wired right now** — `TerrainWorker.ts` and untracked `terrainColor.ts` are in the dirty tree; do not treat as abandoned |

---

## 9. Multi-agent debris

| Item | State |
|---|---|
| `feat/viewmodel-socket-hierarchy` | +1 commit, 150 behind `main`; 8 files, public-surface/registry changes. `stash@{0}` holds the same `viewmodel-sockets` export — the work exists in two places and is merged in neither |
| `integration/playtest-fixes` | +6 commits, 166 behind; 21 files, overlapping the same `public-api` / registry / `SnapshotPort` files |
| `archive/stash-0…5-*` | 6 branches, 2 commits each, **150–539 commits behind `main`** — snapshots, not work in progress |
| `stash@{0}`, `stash@{1}` | per AGENTS.md §9, stashes are shared across worktrees and should not be relied on; both are older than `main` |
| `docs/rescue/2026-11-04-wave-audit/` | 10 patches; the README's triage notes single out four as still needing a decision (`wave3-w11-mp-client-2`, `-3`, `wave3-w12-coordinator-3`, `wave3-w13-world-map-ui-3`); the manifest carries no merge state, so re-check before deleting |
| Worktrees | `.kilo/worktrees/` is gone (cleaned). Two detached worktrees remain outside the repo: `…/kilo/worktree-pool/demo-…/cedar-shift` and `…/Temp/opencode/head-check` |

The two unmerged feature branches are the only *live* merge decisions in this
section; the `archive/*` branches and the stashes are historical.

---

## 10. Root and documentation clutter

**Repository root:** `vitest-report.log` (630 KB), `dev-server.log` (607 KB),
`tmp-suite.txt` (281 KB), `tsc-editor-errors.txt` (209 KB),
`tmp-tsc-output.txt` (146 KB), `tmp-vitest-full.log` (36 KB), `tsc` (0 B),
`resolves` (0 B), `B7_ALREADY_DONE.md`, `CHANGELOG_HUB_WEATHER.html`. Several
match `tmp-*.log` patterns already in `.gitignore` only by accident of naming;
`tsc` and `resolves` are empty files.

**Docs:** 95 loose `.md` files in `docs/` (the repo convention), 125 archived
files in `docs/archive` + `docs/_ARCHIVE`, 42 in `archive/root-md`. The index
(`docs/INDEX.md`) is a Sept 13 snapshot presented as current; it points at
`v0.3.1` while the package version is `0.3.2` and the newest handover is
2026-11-18. This is the same class as the `shared/PhysicsConstants.ts`
docblock — a document asserting a currency it does not have.

---

## 11. Deletion readiness

Ordered by risk, not by size. Nothing here should be applied while the current
dirty tree (combat/camera/biome work) is unmerged; §9 of AGENTS.md makes
coordinator and public-surface files lead-only.

### Tier A — safe to delete today (no test, no importer, no live caller)

**264 files / 48,654 lines.** Everything in the inventory marked `no-references`
(72 of those files are `index.ts` barrels, 1,262 lines). The highest-value blocks:

| Block | Files | Lines |
|---|---:|---:|
| `1-kernel` domain set from the bulk import (`guild`, `mail`, `party`, `auction`, `mount`, `lifeskill`, `crafting`, `vendor`, `dungeon`, `dialogue`, `achievement`, `status`, `loot`, `event`, `save`, `input`, `world`, `stats`, `social`, `ladder`, `minimap`, `economy`, `faction`, `cosmetics`) | 91 | 20,010 |
| `client/src/2-gameplay/` entire directory | 19 | 3,364 |
| `client/src/3-ui/` entire directory | 13 | 2,300 |
| `client/src/4-app/` entire directory | 5 | 575 |
| `client/src/engine/` unreachable subset (keep the 9 live audio/postprocess/vfx files) | 22 | 6,197 |
| Aurelia splinters (after the handover note is lifted into the parent) | 9 | 2,198 |
| `bootloader.ts`, `TransformGizmo.ts`, `MapVoting.ts`, `CharacterEditorCore.ts`, `TextureLibraryPanel.ts`, `RunewordEngine.ts`, `SetBonusEngine.ts`, 4 × `public-api.ts` placeholders | 11 | 3,629 |
| `shared/PhysicsConstants.ts` (after repointing two tests) | 1 | ~120 |
| `HitstopStorage.ts` re-export | 1 | ~20 |

**Do not delete `client/src/engine/audio/*` or `postprocess/{PostProcessingPipeline,DepthOfFieldService,SSAOPassService}.ts`** — those nine are reachable and live (`MinigameStage` / render pipeline).

### Tier B — delete the file, keep the capability decision (58 files)

The `test-only` set (66 files are imported by a test; 58 remain once the four
deferred GPU primitives, two selftests and two minigame fixtures are set aside).
Deleting these requires deleting or rewriting their tests in the same commit,
and each one needs a one-line verdict in the commit message: *wired later*,
*superseded by X*, or *dropped*. Deleting the module while leaving
the suite is how a test becomes a `PlayerIdAuthority` trap (AGENTS.md §3): green,
and asserting nothing about the build.

Special cases inside Tier B:

- `ServerRateLimiter.ts` — either wire it into `server/src/index.ts` and delete
  the inline guard, or delete it and keep the inline guard. Two limiters is the
  wrong end state.
- `ServerNetcodeRelay.ts` — same question for the server entry path.
- `CombatExecutionEngine.ts` — the current combat plan may still wire it; leave
  until that plan lands.

### Tier C — decide, do not sweep (merge artifacts)

`feat/viewmodel-socket-hierarchy`, `integration/playtest-fixes`, the 4 open
rescue patches, the 2 stashes. These are not dead code; they are unresolved
merges. The rule from AGENTS.md §9 applies: merge, or delete the branch — a
worktree/branch older than one wave is a bug.

### Tier D — keep, with the record intact

`docs/UNWIRED_PRIMITIVES.md` set, chunk-seed chain, `experiments/webgpu-bench`,
`sandbox-test/`, `examples/plugins/`, minigame demos, DriftBomb debug mode,
voxel + animation flags.

### Suggested order

1. Delete Tier A **in blocks**, one commit per block, with `npm run type-check`
   plus the touched tests. The `1-kernel` domain block is the one that needs the
   most care: `HitLocationEffects.ts` is live and must stay.
2. Rewrite Tier B suites into deletion guards, then delete.
3. Resolve Tier C in a lead pass, before the next wave starts.
4. Fix the two second-source-of-truth files (`shared/PhysicsConstants.ts`,
   `HitstopStorage.ts`) and the `docs/INDEX.md` header in the same pass.

---

## 12. Reproduction

```powershell
# reachability (entries → imports → transitive closure)
node tmp/reach.mjs                  # writes tmp/unreachable.txt
node tmp/reach-date.mjs             # creation dates for the unreachable set
node tmp/test-imports.mjs           # which of them a test imports directly
node tmp/inventory.mjs              # regenerates the companion TSV

# the bulk import
git show --shortstat --format="%h %ad %s" 2bff8862
git log --format=%h -- <file>       # 1 commit == never touched since arrival

# the still-open runtime items
Select-String -Path server/src/snapshot/AoiBroadcaster.ts -Pattern "collectCandidateEntityIds"
Select-String -Path server/src/core/GameSession.ts -Pattern "aoiBroadcaster\."
Select-String -Path client/src/4-runtime/runtime/foundation/GameLoop.ts -Pattern "frozen at zero"
```

The scratch scripts live under `tmp/` (gitignored). The inventory they produce is
committed next to this report.

---

## 13. Limits of this audit

- **Static reachability, not runtime tracing.** A module loaded by a script
  outside webpack (a Node harness, a codegen step) would be misread as dead. I
  checked `scripts/` for `client/src` imports and found none, but this is the
  main assumption.
- **`git` dates are add-dates.** The 2026-11-07 stamp is the bulk commit, not
  authorship; §3 orders eras by documentation and commit content instead.
- **The dirty tree is excluded from judgement.** 31 modified + 11 untracked
  entries are the current combat/camera/biome and terrain-colour work. Nothing in
  this report should be read as a verdict on those files.
- **"Unused" ≠ "unwanted".** §7 exists precisely because several unreachable
  modules are measured, recorded decisions.
