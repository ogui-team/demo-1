# Meta-Implementation Plan — Coordinated Execution of All Open Plans

## Scope

This plan coordinates implementation of **all 8 open plans** in `.kilo/plans/` across multiple Kilo agent sessions. It does not modify any source code. It defines the agent topology, file ownership, dependency ordering, validation gates, and merge strategy so that implementation agents can execute independently without overwriting each other's work.

**Plans to implement:**

| # | Plan File | Status | Priority |
|---|-----------|--------|----------|
| 1 | `1793658605190-d2decomped-integration-plan.md` | Planned | Medium |
| 2 | `1793658605190-fog-memory-of-alessa-plan.md` | Planned | Low |
| 3 | `1793658605190-quests-pokeemerald-plan.md` | Planned | Medium |
| 4 | `1793658605190-rsc-c-integration-plan.md` | Planned | Medium |
| 5 | `1793659081160-world-integration-plan.md` | Partially done (shared-contracts written, not integrated) | High |
| 6 | `1793659925136-world-integration-aurelia-hub.md` | Planned | High |
| 7 | `1793660811000-engine-cleanup-plan.md` | Planned | Medium |
| 8 | `1793661000000-map-editor-model-plan.md` | Planned | Low |

## Goal

All 8 plans implemented, validated, and merged to `main` over the course of one week, with zero agent conflicts, zero doctrine violations, and zero regressions. Each plan's shared-contracts modules, server handlers, client wiring, and tests are complete and mutation-checked.

## Agent Topology

### Roles
- **1 Human Lead** — owns scope decisions, integration branch, reviews, merges, resolves conflicts, writes handover notes. Does no feature code.
- **1 Agent Co-Lead** — audits reports, slices disjoint scopes, generates acceptance tests, runs validation gates.
- **N Workers** — each owns a disjoint set of files. Never touch shared coordinator files.

### Worker assignment (disjoint file ownership)

#### Wave 1: Shared-Contracts Foundation (no dependencies between workers)

| Worker | Scope | Files owned |
|--------|-------|-------------|
| W1 | World regions, map state, progression | `packages/shared-contracts/src/world/world-regions.ts`, `world-map-state.ts`, `world-progression.ts`, `zone-audio.ts`, `flight-paths.ts`, `time-of-day.ts` |
| W2 | Tests for W1 modules | `test/shared/world-*.test.ts`, `test/shared/zone-audio.test.ts`, `test/shared/flight-paths.test.ts` |
| W3 | d2decomped shared-contracts (loot rules, inventory grid semantics) | `packages/shared-contracts/src/gameplay/d2-loot-rules.ts`, `d2-inventory-grid.ts` |
| W4 | pokeemerald shared-contracts (flag/var quest state, object events) | `packages/shared-contracts/src/gameplay/pokeemerald-flags.ts`, `pokeemerald-object-events.ts` |
| W5 | rscc shared-contracts (if any new contracts needed) | `packages/shared-contracts/src/` (new files as needed) |

#### Wave 2: Server Integration (depends on Wave 1)

| Worker | Scope | Files owned |
|--------|-------|-------------|
| W6 | Server handlers: regions, acts, gates, flight | `server/src/gameplay/GameplayCommands.ts` (new cases), `server/src/core/GameSession.ts` (new handler methods) |
| W7 | Server persistence: character store, anchor, bank, world map | `server/src/auth/character-store.ts` (new fields) |
| W8 | Server systems: bank, trading, gathering, bestiary, social | `server/src/core/GameSession.ts` (bank/trading/gathering methods) |
| W9 | d2decomped server integration (loot rules, inventory grid) | `server/src/gameplay/` (new files as needed) |
| W10 | pokeemerald server integration (flag/var quest state) | `server/src/gameplay/` (new files as needed) |

#### Wave 3: Client Integration (depends on Wave 2)

| Worker | Scope | Files owned |
|--------|-------|-------------|
| W11 | MultiplayerClient send methods | `client/src/3-network/network/MultiplayerClient.ts` (send methods only) |
| W12 | ClientWorldRuntimeCoordinator wiring | `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts` |
| W13 | World map UI + renderer | `client/src/4-runtime/ui/AureliaWorldMapOverlay.ts`, `AureliaMapRenderer.ts` |
| W14 | Spawn relocation + audio + day/night + transitions | `ClientWorldRuntimeCoordinatorSpawnHelpers.ts`, `AureliaFrontierRuntimeDirector.ts`, `WaypointUI.ts` |
| W15 | Engine cleanup: item catalog unification | `client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts` (FALLBACK_ITEM_CATALOG → re-export) |

#### Wave 4: Tests + Validation (depends on Wave 3)

| Worker | Scope | Files owned |
|--------|-------|-------------|
| W16 | Server-side integration tests | `test/server/**/*.test.ts` |
| W17 | Client-side integration tests | `test/client/**/*.test.ts` |
| W18 | Engine cleanup tests | `test/shared/frontier-items.test.ts` (update) |
| W19 | Map editor model tests | `test/client/editor/**/*.test.ts` |

### Critical shared files (lead-only, never touched by workers)
- `AGENTS.md`, `docs/AGENT_DOCTRINE.md`
- `client/src/4-runtime/runtime/bootstrap/systemRegistration.ts` (lead batches changes)
- `client/src/4-runtime/runtime/bootstrap/phase3-gameplay.ts`
- `client/src/2-systems/gameplay/systems/spawning/SpawnSystem.ts` (stable, don't touch)
- `packages/shared-contracts/src/gameplay/quest-contracts.ts` (stable, don't touch)
- `packages/shared-contracts/src/gameplay/quest-runtime.ts` (stable, don't touch)
- `packages/shared-contracts/src/index.ts` (lead batches export additions)

## Worktree Strategy

Per `AGENTS.md` §9:
1. **Short-lived worktrees only.** One wave = 1-3 days. Merge, delete worktree + branch same day.
2. **Stash is shared** — never `git stash`. Commit WIP to branch instead.
3. **File ownership** — shared coordinator files are lead-only. Workers request changes via board post.
4. **One integration branch per team** — `integration/all-plans` branch. All workers branch from it.
5. **Validate per merge** — type-check, validate:architecture, validate:authority, touched tests.

### Branch structure
```
main
└── integration/all-plans  (lead owns)
    ├── wave1/W1-shared-contracts
    ├── wave1/W2-shared-tests
    ├── wave1/W3-d2decomped-contracts
    ├── wave1/W4-pokeemerald-contracts
    ├── wave1/W5-rscc-contracts
    ├── wave2/W6-server-handlers
    ├── wave2/W7-persistence
    ├── wave2/W8-server-systems
    ├── wave2/W9-d2decomped-server
    ├── wave2/W10-pokeemerald-server
    ├── wave3/W11-mp-client
    ├── wave3/W12-coordinator
    ├── wave3/W13-world-map-ui
    ├── wave3/W14-immersion
    ├── wave3/W15-cleanup-catalog
    ├── wave4/W16-server-tests
    ├── wave4/W17-client-tests
    ├── wave4/W18-cleanup-tests
    └── wave4/W19-editor-tests
```

### Merge order (dependency chain)
```
Wave 1: W1 → W2, W3, W4, W5 (parallel after W1)
Wave 2: W6 (after W1), W7 (after W6), W8 (after W6), W9 (after W3), W10 (after W4)
Wave 3: W11 (after W6), W12 (after W1, W11), W13 (after W12), W14 (after W11, W12), W15 (independent)
Wave 4: W16 (after W6, W7, W8), W17 (after W12, W13, W14), W18 (after W15), W19 (independent)
```

## Doctrine Compliance Checklist

Every worker must follow these rules (from `AGENTS.md` §3-§5):

### Before starting
- [ ] Read `AGENTS.md` §1-§5
- [ ] Read `docs/AGENT_DOCTRINE.md` §1
- [ ] Scope all searches to `client/src/**`, `server/src/**`, or `packages/shared-contracts/src/**`
- [ ] Check if any handover claims ownership of files they need to touch

### During implementation
- [ ] Layer order is law: `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`; `shared-contracts` is below all client layers
- [ ] New shared-contracts modules: zero engine/THREE imports
- [ ] No system-access globals
- [ ] Disposal: every new listener/node/subscription/DOM root removed on shutdown
- [ ] `InputContext = 'editor' | 'game' | 'ui'` — reads go through `InputContextManager`/`InputRouter`
- [ ] Single source of truth — no duplicate mappings
- [ ] No dead fields — every field must be read
- [ ] No black-hole classifiers — unknown input must stay observable

### After implementation
- [ ] `npm run type-check` (must pass)
- [ ] `npm run validate:architecture` (must pass, 0 doctrine errors)
- [ ] `npm run validate:authority` (must pass)
- [ ] Touched tests (must pass)
- [ ] Mutation check: reintroduce bug, verify tests fail
- [ ] Stage only your files
- [ ] Concise commit message matching repo style

## Validation Gates (per merge)

1. `npm run type-check` — server + client
2. `npm run validate:architecture` — 0 violations
3. `npm run validate:authority` — 0 violations
4. `npm run validate:doctrine` — 0 errors (warnings OK)
5. Touched tests — all pass
6. Mutation check — reintroduce bug, tests fail

## Merge Strategy

1. Lead creates `integration/all-plans` branch from `main`
2. Workers branch from `integration/all-plans`
3. Workers implement, test, commit to their branch
4. Lead reviews each worker's PR (files touched, doctrine compliance, test coverage)
5. Lead merges in dependency order (Wave 1 first, then Wave 2, etc.)
6. After each merge: run full validation gate on `integration/all-plans`
7. After all merges: run full test suite + live playtest
8. Lead merges `integration/all-plans` to `main`
9. Lead writes handover note in `docs/SESSION_HANDOFF_*.md`
10. Lead deletes worktrees + branches

## Risk Mitigation

### Conflict prevention
- **Shared coordinator files are lead-only.** Workers request changes via board post. Lead batches during merge.
- **One writer per file.** No two workers touch the same file.
- **Import changes are additive only.** Workers add exports to `index.ts` but never remove or reorder.

### Doctrine violations
- **Every worker reads `AGENTS.md` §3-§5 before starting.**
- **Mutation-checked tests are mandatory.**
- **Doctrine validator runs in CI.**

### Persistence safety
- **Character store migration:** new fields default to empty/null for existing documents. Never crash on missing field.
- **Save/load handlers:** follow existing `spawnAnchors` pattern. Idempotent import.

### Performance
- **World map rendering:** region polygons + connection lines. Must not exceed `PerformanceBudgets.cullPassWarnMs`.
- **Zone audio:** crossfade only on region change, not per frame.
- **Day/night:** update lighting once per second, not per frame.

## Handover Format

When handing off to the next session, include:
1. **Target:** which plan(s) to implement
2. **In-Scope Whitelist:** exact files each worker may touch
3. **Traps & Guardrails:** doctrine rules + specific pitfalls
4. **Deterministic Acceptance Test:** command + expected result
5. **Where the previous session stopped:** what's done, what's in progress, what's blocked

## Open Questions

1. **Should the meta-plan include ALL plans or only world-structure ones?** Recommendation: all 8 plans, but grouped into waves so they can be implemented incrementally.
2. **How many workers per wave?** Recommendation: 5 in Wave 1, 5 in Wave 2, 5 in Wave 3, 4 in Wave 4. Adjust based on available agents.
3. **Should the lead be human or agent?** Recommendation: human lead for scope decisions, agent co-lead for slicing and test generation.
4. **Should we use existing `.kilo/worktrees/` or create new ones?** Recommendation: create new worktrees per wave, delete after merge.
