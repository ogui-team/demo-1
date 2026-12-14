# Systems Overview - TypeScript Videogame Engine

**Document Status:** v0.3.2 — reconciled against the current codebase (SystemContract architecture; kernel suite green, 57 files / 657 test declarations as of 2026-12-14).
**NOTE:** This document reflects the v0.3.1 layer layout under `client/src/` (0-foundation → 1-kernel → 2-systems → 3-network → 4-runtime). References to the historical `client/src/engine/` tree are obsolete.

## Project Structure

The project is organized into strict, downward-only layers (enforced by `scripts/validate-layer-boundaries.mjs`, run via `npm run validate:architecture`):

### 1. Foundation (client/src/0-foundation)
- Determinism shims (`EngineGlobals.ts`: `time`, `random`, `timer` — mount/unmount proxy for deterministic execution)
- Core engine bootstrap composition (`Engine.ts`, `EngineBootstrapCore.ts`, `CorridorOrchestrator.ts` in 4-runtime/foundation)
- State management and hydration (`runtime/foundation/state/StateManager.ts` — lives in 4-runtime/foundation, listed here for navigation only; see line 12)

### 2. Kernel (client/src/1-kernel)
- Event system (`gameBus`, `EventBus.ts`)
- Entity-component system (`Entity.ts`, `EntityManager.ts`, `SceneGraph.ts`)
- **SystemContract architecture** (`core/SystemContract.ts` — formerly SystemHealthCorridor, see below)
- Canonical SystemRegistry (`kernel/SystemRegistry.ts`)
- EngineController (runtime mode authority), InputContext/InputRouter
- Camera authority state (`core/CameraState.ts`), Debug/Diagnostics (`EngineDiagnostics.ts`)

### 3. Systems (client/src/2-systems)
- **Gameplay modes** — `gameplay/modes/` (DriftBombMode, ModeManager, DriftBombRoundManager, rts/)
- **Game systems** — `gameplay/game/` (GameModeSystem, GameModeManager, PlayerModelSystem, ActorContract, CombatSystem, ...)
- **Gameplay subsystems** — `gameplay/systems/` (physics, spawning, inventory, combat, interaction, rendering, world, gas, 2d, audio, HUD, assets)
- **Camera system** — `camera/CameraStateAdapter.ts`
- **Rendering** — `render/` (Camera, EntityRenderer, pipelines), `graphics/`

### 4. Network (client/src/3-network)
- Replication, authority, synchronization (`network/ReplicationSystem.ts`, `NetworkManager`, `MultiplayerClient`, `NetworkSyncSystem*`)

### 5. Runtime (client/src/4-runtime)
- Client-side runtime assembly: `runtime/bootstrapClientRuntime.ts` with phase-based bootstrap (`runtime/bootstrap/phase1-core.ts` … `phase6CoordinatorWiring.ts`)
- Foundation layer: `runtime/foundation/` (EngineBootstrapCore, Engine, EngineRuntimeApi, CorridorOrchestrator; the old `EngineBootstrapper` no longer exists in the tree)
- Plugin system and extensibility (`runtime/PluginRegistry.ts`, `runtime/GameEngineSdk.ts`)
- Editor, UI, gameplay controllers (e.g. `gameplay/modes/DriftBombLocalController.ts`)

### 6. Packages (packages/shared-contracts)
- Shared type definitions and contracts (SDK plugin contracts, services)
- Archetype definitions

### 7. Server (server/)
- Server-side logic and authority, Prisma database integration, network validation

### 8. Test (test/)
- Kernel baseline (test/kernel/ — 57 test files / 657 test declarations, all green as of 2026-12-14)
- Client engine tests, server tests, SDK tests

## The SystemContract Architecture (v0.3.1)

The former `SystemHealthCorridor` has been **replaced by `SystemContract`** (`client/src/1-kernel/core/SystemContract.ts`). The old file survives only as a `@deprecated` re-export shim — migrate imports:

```typescript
// OLD (deprecated shim):
import { ... } from '@engine/1-kernel/core/SystemHealthCorridor';
// NEW (canonical):
import { ... } from '@engine/1-kernel/core/SystemContract';
```

Key architectural facts:

- **`EngineBootstrapCore.createSystemContext()`** (`client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts:99`) is the **single source of truth** for SystemContext assembly. The two live boot paths (EngineBootstrapCore, CorridorOrchestrator) delegate to it, so every system receives an identical context: same facade wiring, same `systems` access proxy, same `resolveSystem` semantics. (`EngineBootstrapper` was deleted; do not re-add it to this list.)
- **`SystemContractStore`** (owned by `SystemRegistry`, one per instance — never global) records contract entries: ordered iteration (`Map<SystemId, ContractEntry>`) plus proxy-transparent identity lookup (`WeakMap` + `unwrapTarget`). Registry dispose/clear wipes its store completely; `clear("phase")` preserves kernel-scoped entries (teardown isolation).
- **`CORRIDOR_UNWRAP_KEY`**: `markCorridorProxy(wrapper, target)` stamps a non-enumerable symbol on first-party proxies; `SystemContractStore.get()` unwraps it (depth-bounded) so identity lookups resolve to the proxy's root target. User-land proxies are NOT unwrapped.
- **Dual-track binding**: the legacy `SYSTEM_CONTEXT_KEY` symbol stamp is still written at bind time (fallback for unmigrated call-sites); the registry-owned store is the primary source.
- **Public exports**: everything flows through `@engine/1-kernel/core/public-api` (`ensureEngineSystemContract`, `bindSystemContext`, `getBoundSystemContext`, `SystemContractStore`, `markBootstrapComplete`, `setCorridorLogger`, `IEngineLogger`, ...).

### Global Pollution — Eliminated

There are **no global `Engine` variables required for engine integration anymore**:

- No global `Engine` on `globalThis`/`window` for system access. The only `Engine` global is a small, lifecycle-managed determinism proxy (`mountEngineGlobalProxy()`/`unmountEngineGlobalProxy()` in `0-foundation/foundation/EngineGlobals.ts`) exposing ONLY `time`/`random`/`timer` determinism shims — it is unmounted at teardown and is never a system-access surface.
- **No `__bootstrapState` sniffing in the corridor.** The corridor reads no global scope; the boot sequence calls `markBootstrapComplete()` (module-internal flag, `SystemContract.ts`) when registration finishes, and `resetCorridorBootstrapState()` at teardown. `window.__bootstrapState` remains a runtime-layer debug payload only (DebugMenu/hot reload).
- **No `console.groupCollapsed` spam.** The corridor logs through the injectable `IEngineLogger` (default: `NULL_ENGINE_LOGGER`, silent). Bootstrap wires a real implementation via `setCorridorLogger()`.
- Multi-instance safety: no module-level store — each `SystemRegistry` instance owns exactly one `SystemContractStore`; two engine instances cannot see each other's contexts (verified by `test/kernel/SystemContractStore.test.ts` "MULTI-INSTANCE ISOLATION").

**Never write** `(globalThis as any).Engine`, sniff `__bootstrapState`, or instruct agents to "ensure engine bootstrap initializes the global". These patterns are removed from the codebase.

## Key Systems and Their Interactions

### GameModeSystem
The GameModeSystem manages different game modes (FFA, DriftBomb, Survival, etc.):

```typescript
import { GameModeSystem } from '@engine/2-systems/gameplay/game/GameModeSystem';

const modes = new GameModeSystem();
// Context MUST be set before activate()
modes.setContext({ /* GameModeContext implementation */ });
modes.registerMode(new DriftBombMode());
modes.activate('drift_bomb');
```

**Key Interfaces** (`client/src/2-systems/gameplay/game/GameModeSystem.ts`):
- `GameModeContext` — Provides engine operations to modes (`getPlayers()`, `addScore()`, `setScore()`, `spawnPlayer()`, `broadcastEvent()`, `endMatch()`, optional `captureSnapshot()`/`restoreSnapshot()`)
- `GameMode` / `BaseGameMode` — Interface for individual modes (onInit, onTick, onPlayerJoin, getSpawnLoadout, ...)
- `SpawnLoadout` — Player spawn equipment configuration (weapons, startAmmo, maxHealth, maxMana, armor, moveSpeed, conditionTags, ...)

**Status:** Functional. `setContext()` must be called before `activate()` — `activate()` throws otherwise.

### DriftBombMode
The DriftBombMode is a competitive bomb defusal mode with these phases:

**Match Lifecycle** (`client/src/2-systems/gameplay/modes/DriftBombMode.ts`, `DriftBombRoundManager.ts`):
1. **Buy Phase (20s)**: Players purchase weapons/utility
2. **Action Phase (120s)**: Attackers plant bomb, defenders intercept
3. **Planting**: Bomb transitions to planted state
4. **Drifting (30s)**: Bomb moves along predetermined route
5. **Defusing (40s max)**: Defender tethered to bomb attempts defusal
6. **Round End**: Winners determined (WinReason: `bomb_detonated`, `defenders_defused`, `attackers_defused_bomb`, `defenders_eliminated_all`, `time_expired`, `round_reset`)
7. **Match End**: Best-of series complete

**Team Assignment:**
- Players split into ATTACKERS (bomb planters) and DEFENDERS (interceptors)
- Base split is 50/50 by join order in `DriftBombRoundManager.initializeMatch()`
- **Class selection first:** `onInit()` broadcasts `load_driftbomb_map` and waits for player class choice (`DriftBombClass = 'attacker' | 'defender' | 'sniper' | 'support' | 'assault'`) before team assignment; teams are finalized in `finalizeTeamAssignmentBasedOnClasses()` after all choices arrive
- Late joiners assigned to the smaller team and spawned immediately

**Key Classes:**
- `DriftBombMode` — Main mode class extending `BaseGameMode` (`client/src/2-systems/gameplay/modes/DriftBombMode.ts`)
- `DriftBombRoundManager` — Orchestrates match lifecycle, frame-indexed timers for replay safety
- `PlayerTeamAssignment` — Tracks player team assignments

**Status:** Functional — class selection → team assignment flow implemented (`onClassChoice`, `broadcastClassSelectionUI`); map loads via `load_driftbomb_map` before spawn (void-spawn issue fixed). Import paths use `@engine/2-systems/gameplay/modes/...`.

### ModeManager
The ModeManager handles switching between editor and play modes (`client/src/2-systems/gameplay/modes/ModeManager.ts`):

**Key Features:**
- Mode switching (editor ↔ play), driven by EngineController
- Camera authority management
- Scene state save/restore (editor camera position/rotation snapshot)
- Menu preview support

**Key Methods:**
- `setMode()` — Throws (direct switching forbidden; use `EngineController.setRuntimeMode()`)
- `syncFromController(mode, options)` — Sync with EngineController (applies mode + camera authority)
- `applyMode()` — Internal mode application
- `setMenuPreviewActive()` — Toggle menu preview

**Camera Authority (functional, v0.3.1):**
- Authorities: `'menu' | 'game' | 'editor' | 'snapshot'` (canonical state in `@engine/1-kernel/core/CameraState.ts`)
- On `syncFromController('editor')` → `setCameraAuthority('editor')` + `setContext('editor')`; on `syncFromController('play')` → `setCameraAuthority('game')` + `setContext('game')`; `ModeSwitchOptions.cameraAuthority` overrides the default
- Editor camera state is saved on editor→play and restored on play→editor via `CameraStateAdapter.applySnapshot(snapshot, 'editor')`

**Status:** Functional. EngineController owns runtime mode and applies camera authority synchronously before delegating to ModeManager listeners.

### Camera System
The camera system manages viewports and camera authority:

**Key Files:**
- `client/src/2-systems/camera/CameraStateAdapter.ts` — Camera state adapter; kernel authority state delegates to `@engine/1-kernel/core/CameraState.ts`
- `client/src/2-systems/render/Camera.ts` — `getCamera()`, `initCamera()`, camera switching (perspective/orthographic)
- `setCameraAuthority()` / `getCameraAuthority()` / `canWriteCamera()` — Authority guard surface

**How it works (v0.3.1):**
- `CameraStateAdapter` keeps `THREE.Camera` synchronized with engine state (`camera.*` paths in StateManager, FOV subscription)
- StateManager access is injected via `setStateManagerProvider()` from the bootstrap layer (4-runtime → 2-systems), keeping the layer dependency unidirectional
- Camera capability checks are **structural** (`typeof camera.fov === 'number'`) instead of `instanceof` — dual `three` copies in bundle/test environments break cross-copy instanceof
- `setCameraAuthorityController()` installs an authority controller (`canWriteCamera(source)`); EngineController is the registered controller
- `EngineController.setCameraAuthority()` maintains a snapshot stack (`'snapshot'` authority pushes the previous authority; `restoreCameraAuthority()` pops it)

**Determinism:**
- Frame-indexed timers for replay safety
- Consistent camera behavior across runs

**Status:** Functional (v0.3.2). Camera switching between editor/play works via ModeManager.syncFromController + EngineController authority stack. The known breakage documented in older docs is fixed.

### Movement System
The movement system handles player locomotion:

**Key Components:**
- Player motion profiles (`ActorContract.ts`: `ActorMotionProfile` — moveSpeed, detectionRange, stopRange, returnRange, syncInterval)
- Transform state management (kernel `PositionStorage`/`VelocityStorage`, `MovementIntegrateSystem.ts`)
- Velocity and rotation handling, input routing via `InputRouter.ts`/`InputContext.ts`

**Status:** Functional. Movement integrates through the transactional kernel (`client/src/1-kernel/core/kernel/`); input is routed via input contexts set by EngineController.

## Debugging Guide

### DriftBomb Debug Configuration
```
http://localhost:3000/?autostart=driftbomb_debug&driftBombDebug=1&driftBombAutoTeam=attacker&physicsBackend=rapier&seed=driftbomb-debug-seed-001
```
- `driftBombDebug=1` — Enable debug logging
- `driftBombAutoTeam=attacker`/`defender` — Auto-assign team
- `physicsBackend=rapier`/`cannon` — Physics engine selection
- `seed=...` — Deterministic seed
- `autostart=driftbomb_debug` — Auto-start mode

**Debug Hotkeys:** F6 restart round, F7 route debug, F8 physics toggle, F9 teleport to bomb, F10 dump snapshot.

Script: `scripts/debug-driftbomb.mjs` (`npm run debug:driftbomb`).

### Kernel Tests
```bash
npx vitest run test/kernel --config test/vitest.config.ts
# Baseline: 13 files, 88/88 tests green (SystemContractStore, CanonicalSystemRegistry,
# SystemContextFactory, SystemRegistryRuntimeBinding incl. multi-instance & teardown isolation)
```

### Type Check & Architecture Validation
```bash
npm run type-check        # server + client
npm run validate:architecture   # layer boundary validator
npm run validate:hardening      # full hardening suite
```

## Recommended Next Steps

1. **Read ENGINE_OVERVIEW.md** for the high-level architecture
2. **Read docs/02_ARCHITECTURE/ARCHITECTURE.md** for the v0.3.1 composition layers
3. **Run the kernel tests** (88/88 baseline) to verify your environment
4. **Use the driftbomb debug URL** for gameplay configuration
5. **Consult ModeManager/EngineController** for mode and camera authority flows

## Key Files Reference

- `client/src/1-kernel/core/SystemContract.ts` — Canonical system contract (formerly SystemHealthCorridor)
- `client/src/1-kernel/kernel/SystemRegistry.ts` — Canonical registry (kernel/phase scopes, owns SystemContractStore)
- `client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts` — `createSystemContext()` single source of truth
- `client/src/2-systems/gameplay/modes/DriftBombMode.ts` — Drift bomb mode implementation
- `client/src/2-systems/gameplay/modes/ModeManager.ts` — Mode management (editor ↔ play)
- `client/src/2-systems/gameplay/modes/DriftBombRoundManager.ts` — Round lifecycle orchestration
- `client/src/2-systems/gameplay/game/GameModeSystem.ts` — Game mode system
- `client/src/2-systems/camera/CameraStateAdapter.ts` — Camera system
- `client/src/1-kernel/core/CameraState.ts` — Canonical camera authority state
- `client/src/2-systems/gameplay/game/ActorContract.ts` — Actor definitions
- `client/src/2-systems/render/Camera.ts` — Camera instance management
- `scripts/debug-driftbomb.mjs` — Drift bomb debug configuration
