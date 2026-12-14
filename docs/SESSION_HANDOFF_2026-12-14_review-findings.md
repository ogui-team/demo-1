# SESSION HANDOFF — 2026-12-14 — review findings: silent wiring + duplicate ownership

## TL;DR

A read-only review of this working tree (`feat/down-revive-spec`, HEAD `ae2b1cc0`)
found one high-impact dead feature — the server-authoritative skill-XP bridge —
plus a cluster of duplicate owners and stale docs. All gates are green
(`type-check`, `validate:architecture`, `validate:doctrine:strict`, 28 skill
tests), which is the point: these are all silent wiring/ownership defects, not
type or lint errors.

**Update (same day, second session):** the tome work this note warned about has
LANDED in this tree — `packages/shared-contracts/src/items/ItemContracts.ts` +
`src/skills/TomeContracts.ts`, client `SpellTomeProgression`, server
`ServerTomeService`, all gates green (see §5). The do-not-edit warning above is
obsolete. The "two owners of tome progression" overlap is RESOLVED as two
distinct axes, each single-owned: **skill progression** (level-by-use, the one
`SkillProgression` store this note unified — rendered by `renderTomeTree`'s
stats line) vs **tome progression** (rank/xp/upgrades bound to the item
instance — rendered as the separate "Tome rank…" line). Neither writes the
other's state.

**Do not edit** `packages/shared-contracts/src/index.ts`, `src/items/`, or
`src/skills/` — those are the other agent's in-flight tome/skill-bridge work
(the uncommitted diff adds `ItemContracts` and `TomeContracts` exports). The
findings below are written so that agent can avoid building on a dead path.

## 1. HIGH — the skill bridge is dead end-to-end

1. Server attaches `skillProgress` to `use_ability` at
   `server/src/gameplay/GameplayCommands.ts:643-667`. The client drops it:
   `client/src/3-network/network/MultiplayerClient.ts:3881-3888` emits
   `ability_state_sync` with only `playerId/abilityId/cooldown/movementIntent`,
   and the event type at `:554-565` has no such field. There is no
   `skillProgress` anywhere in `packages/shared-contracts/src`.
2. The only consumer, `startSkillXPSystem()`
   (`client/src/2-systems/gameplay/systems/progression/SkillXPSystem.ts:25`),
   has **no call site** in the repo. The live `ability_state_sync` handler at
   `client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator.ts:1313-1316`
   only forwards `movementIntent`.
3. Two independent `SkillProgression` singletons exist:
   `SkillXPSystem.ts:15` (read by gameplay via `PlayController.ts:493,499`) and
   `skillDebug.ts:21` (read/mutated by `SkillPanel.ts:43,99,583` and
   `window.__skillDebug`). UI and gameplay never see the same data.
4. No production code seeds either store (`getOrCreate` has no production call
   site), so `SkillCastInputTrigger.ts:73-74` bails on "no progress" and XP is
   only granted after a successful cast — a chicken-and-egg.
5. `test/client/gameplay/M4SkillTotems.test.ts:29` pins the debug singleton;
   its 28 passing tests prove nothing about the live wiring.

**Overlap warning:** `SkillPanel.renderTomeTree` already implements local
per-tome progression from the debug store, while the other agent's new
`TomeContracts.ts` defines per-instance tome rank/XP on `ItemContracts`. That
is a second owner of "tome progression" and must be resolved explicitly before
both are wired.

## 2. Duplicate systems / ownership

- **One registry, two id vocabularies.** Phase loops register short ids
  (`bootstrapClientRuntime.ts:990-995`); the corridor manifest registers the
  same instances with long ids (`systemRegistration.ts:164-657`). Both write
  the same `SystemRegistry` (`EngineBootstrapCore.ts:361,685`;
  `EngineRuntimeApi.ts:1569-1575`). The comment at
  `systemRegistration.ts:449` claiming "two different registries" is false,
  as is the same claim in `PublicSystemRegistry.ts:31-36`. Live symptom:
  `bootstrapInventoryStack.ts:100-105` probes three ids to find one health
  system. HMR re-registers only phase ids (`phase6CoordinatorWiring.ts:220-237`).
- **Tick adapters share ids with real systems.** `RuntimeAuxiliaryAssembly.ts:363,396,398,434,435,498`
  vs `systemRegistration.ts:291-303,439-442,518-539`.
- **`FoliageSystem` is constructed and registered but never ticked.**
  `phase3-gameplay.ts:214-215`, `systemRegistration.ts:493-498`; no `update()`
  call site, absent from the tick list at `bootstrapClientRuntime.ts:2437-2452`.
- **Two VFXMaker pools, one cleared on reset.** `bootstrapClientRuntime.ts:1271`
  and `VFXSystem.ts:13`; both ticked at `RuntimeAuxiliaryAssembly.ts:1905-1906`;
  reset clears only `context.vfxMaker`
  (`ClientWorldRuntimeCoordinatorRuntimeReset.ts:100`).
  `VFXSystem.dispose()` has no call site in `client/src`.
- **Dead second implementations:** `runtimeTropicalHorrorArchetype.ts:22-90`
  (duplicate of `bootstrapClientRuntime.ts:433-447`),
  `server/src/match/HubSessionMatchmaker.ts:75,360` (imported but unused),
  `phase1-core.ts` / `phase2-rendering.ts` (only called by tests), unused
  `gatherSystem`/`castleRepairSystem` params at `systemRegistration.ts:79-80`.
- **Dual event names:** `horde_start_confirmed` and `HORDE_START_CONFIRMED`
  both emitted at `MultiplayerClient.ts:2954-2966`; the only subscriber is in
  `AIBehaviorSystem.ts:146`, which itself has no construction site.

## 3. Doctrine / docs drift

The gate itself is healthy: 11 rules in `scripts/validate-agent-doctrine.mjs:713-725`,
all with failure + legitimate cases in `test/runtime/AgentDoctrineValidator.test.ts`,
and `--strict` reports clean. The documentation around it is stale:

- `AGENTS.md:11` says three.js r0.152; `client/package.json:22` is `^0.187.0`.
- `AGENTS.md:13` / `AGENT_DOCTRINE.md:1265` say "no model files"; 328 `.glb`
  files ship under `client/public/assets/models/`.
- `ENGINE_OVERVIEW.md:5`, `docs/INDEX.md:13`, `docs/SYSTEMS_OVERVIEW.md` claim a
  "kernel test baseline 88/88"; the tree has 57 kernel test files / 657 test
  declarations.
- `AGENTS.md:663-667` lists 7 doctrine rules; there are 11 (missing
  `type-discriminating-catch-all-else`, `minigame-launch-without-render-loop`,
  `worker-main-thread-atomics-wait`, `shared-contracts-subpath-import`).
- `scripts/agent-doctrine-allow.json` is documented in three places but does
  not exist; `loadAllowlist()` (`validate-agent-doctrine.mjs:745-752`) fails
  open with `[]`.
- `AGENTS.md:721` claims the hardening gate includes the capability audit;
  `package.json:44` does not, and `audit:engine` is missing from `package.json`.
- `PROP_CHUNK_SIZE` is documented as 256 but is 1024
  (`AureliaInstancedProps.ts:179`; re-armed in `PerformanceBudgets.ts:181-190`).
- Many `file:line` citations in the doctrine/constitution no longer resolve.

**Lead-only files:** `AGENTS.md` and `docs/AGENT_DOCTRINE.md` are lead-owned per
§9. Their factual corrections are listed here but are NOT edited in this pass.

## 4. Work plan for this session

1. [x] Write this handover.
2. [x] Add regression tests pinning the dead skill bridge and `FoliageSystem`
       tick (`SkillBridgeWiring.guard.test.ts`, `FoliageTickWiring.guard.test.ts`;
       mutation-checked — restoring the second singleton fails the guard).
       The registry-id alias test from the original plan was deliberately NOT
       written: it would pin the dual-vocabulary behaviour as "correct" and
       fight the eventual fix. The vocabulary collapse itself remains OPEN
       (lead-level surgery on bootstrap files; see §2).
3. [x] Fix the skill bridge: `skillProgress` forwarded at
       `MultiplayerClient.ts` (typed `ServerSkillProgress`), applied live in
       `MultiplayerRuntimeCoordinator` via idempotent
       `applyServerSkillProgress`, `startSkillXPSystem()` called at bootstrap,
       one store (`skillDebug` aliases `getSkillProgression()`), level-1
       seeding via `getOrCreate` in PlayController's progress provider.
4. [x] Tick `FoliageSystem` in the gated 2D tick list
       (`bootstrapClientRuntime.ts`, `foliageSystem` entry).
5. [x] Correct the stale non-lead-owned docs and re-point `docs/INDEX.md`
       (`ENGINE_OVERVIEW.md`, `SYSTEMS_OVERVIEW.md`, `INDEX.md` — measured test
       counts replace the 88/88 claim; this handover + `SPRINT_X_ORPHAN_INVENTORY.md`
       linked; stale `EngineBootstrapper`/path citations corrected).
6. [x] Re-run gates — see §5. (First session ran out of message budget during
       the docs pass; the second session verified the interleave and re-ran.)

## Verification evidence already collected

```
npm run type-check                 -> exit 0 (server, client, contracts, tests)
npm run validate:architecture      -> 1372 client files, 0 violations, doctrine OK
npm run validate:doctrine:strict   -> [doctrine] OK
npx vitest ... M4SkillTotems.test.ts SkillBuild.test.ts -> 2 files / 28 tests passed
```

## 5. Interleave verification (second session, same day)

The tome session and this review session edited the same tree concurrently and
interleaved cleanly — no file needed conflict resolution: shared files
(`PlayController.ts`, `SkillCastInputTrigger.ts`, `types.ts`, `SkillPanel.ts`,
`GameSession.ts`, `GameplayCommands.ts`) carry both workstreams' hunks side by
side, and the type-checker confirmed the seams. Combined targeted run (both
guard suites + all three tome suites + cast adapter/trigger + M4 totems +
SkillBuild): **9 files / 127 tests passed**. Full gates re-run after the
interleave are recorded in the session report.

Still OPEN at that point (now addressed — see §6): registry id-vocabulary
collapse, tick-adapter id collisions, dual VFXMaker pools, dead second
implementations (HubSessionMatchmaker, runtimeTropicalHorrorArchetype), dual
horde event names, and the lead-owned factual corrections in `AGENTS.md` /
`AGENT_DOCTRINE.md` (three.js version, model-file claim, doctrine-rule list,
allowlist file, PROP_CHUNK_SIZE).

## 6. Continuation (third session, same day — user directed: do all of it)

Every §2 claim was re-verified against the code before editing; two changed
shape on contact:

- **Registry vocabularies — RESOLVED via alias-at-the-funnel**, not a rename
  sweep. The kernel `SystemRegistry` now writes spelling-alias entries
  (`health`/`healthSystem`/`HealthSystem`) at both storage doors
  (`registerSystem`, `upsertSystem`), collision-guarded, excluded from
  listings/counts, disposed only via the canonical entry. The 3-id health
  probe collapsed to the canonical id; the false "two different registries"
  comments (`systemRegistration.ts`, `PublicSystemRegistry.ts`) now state the
  one-container/two-doors truth. Pinned by
  `test/kernel/SystemRegistryAliases.test.ts` (11 tests). Known limit, stated
  in code: after an HMR phase reload the corridor long-id canonical entry can
  still name the pre-reload instance (alias writes never clobber canonicals).
- **Tick-adapter "collisions" — RECLASSIFIED.** Adapters are EngineController
  tick targets, never SystemRegistry registrations; the namespaces never
  wrote each other. The reuse of names is deliberate (forwarding +
  diagnosability) and is now documented at the registration site.
- **VFX pools:** reset now clears BOTH pools (bootstrap `vfxMaker` + the
  `VFXSystem`-owned pool via registry lookup, beside the physics/audio clears).
- **Dead code deleted** (each caller-verified): `runtimeTropicalHorrorArchetype.ts`
  (live selection is inline in `bootstrapClientRuntime`), `phase2-rendering.ts`
  + the phase-1 validation function + `phases.test.ts` (zero production
  callers; `BootstrapPhaseContext` type kept), `HubSessionMatchmaker.ts` + its
  two test files (replaced by `DungeonInstanceService`, which has its own
  suite), `AIBehaviorSystem.ts` (never constructed) + its barrel export, the
  duplicate uppercase horde bus emit + kernel event (live test updated to
  guard the absence), Gather/CastleRepair bootstrap construction + their
  never-read registration params, and the fossil
  `scripts/run-engine-capability-audit.cjs` (its implementation was deleted;
  the placeholder in `CorridorOrchestrator` no longer defaults to it).
- **Lead-owned docs corrected in-session at the user's direction:**
  `AGENTS.md` (three.js ^0.187.0, 328 `.glb` files, all 11 doctrine rules,
  allowlist shape, chunk 256→1024 re-arm note, hardening claim — the audit
  script does not exist, so no `audit:engine` was wired into the gate) and
  `AGENT_DOCTRINE.md` (EntityRenderer citation → :1352, allowlist shape, model
  files, §6 rewritten: gate clean, former warnings marked resolved).
  `scripts/agent-doctrine-allow.json` now exists (`{"ignore": []}`), matching
  its documentation. The frozen-client-clock hazard (§6) was resolved in the
  same continuation: the bootstrap now feeds `DeterministicTimeImpl` the live
  `GameLoop` tick count, sizes the step to the fixed timestep, and anchors to
  the real epoch before injection (guard:
  `FrozenClockWiring.guard.test.ts`; remaining caveats documented in §6).
  Also fixed in that pass: the `tome_necromancy` ↔ `tome_necromancer`
  starter-id/gate-tag mismatch (catalog entry + tag alias + link alias), which
  had left the necromancer skill uncastable for its starter owner. The
  `TransformGizmo` guard-test
  citation exists only in the historical 11-30 handover and was left as a
  record.
