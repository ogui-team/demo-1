# Engine Architecture

**Document Status:** v0.3.2 — maps the live engine layout (layered `client/src` tree, SystemContract architecture). Replaces the earlier v0.1.1-era layout description (`client/src/engine/` no longer exists).

## Composition Layers

```text
client/src/index.ts
  -> 4-runtime/runtime/bootstrapClientRuntime.ts   (phase-based orchestrator)
     -> phase1-core.ts ... phase6CoordinatorWiring.ts
     -> foundation/EngineBootstrapCore.ts          (createSystemContext — SSOT)
     -> foundation/EngineBootstrapper.ts
     -> foundation/Engine.ts
     -> coordinators: ClientWorldRuntimeCoordinator,
        MultiplayerRuntimeCoordinator, EditorAuthorityCoordinator,
        RuntimeOverlayCoordinator, RuntimeAuxiliaryAssembly
```

### Entry Layer

- `client/src/index.ts` is the pure bootstrap entrypoint.
- It starts the runtime and owns no policy, replication classification, or long-lived composition logic.

### Bootstrap Foundation Layer (4-runtime/runtime/foundation)

- `EngineBootstrapCore.ts` — `createSystemContext(deps)` is the **single source of truth** for SystemContext assembly (identical context for ~60 systems across all boot paths), plus `bootstrapCoreEngine()`.
- `EngineBootstrapper.ts` — full engine bootstrapper (delegates context creation to `EngineBootstrapCore.createSystemContext()`).
- `CorridorOrchestrator.ts` — orchestrates system contract registration (also delegates to `createSystemContext()`).
- `Engine.ts` — engine-local composition; unmounts the determinism global proxy at teardown.

### Runtime Layer

- `runtime/bootstrapClientRuntime.ts` assembles the live application runtime in phases.
- It wires coordinators, overlays, multiplayer integration, diagnostics bridges, and mode-specific activation.
- `runtime/bootstrap/phase6CoordinatorWiring.ts` sets the runtime debug payload (`window.__bootstrapState` — runtime-layer debug surface only) and calls `markBootstrapComplete()` (the corridor's explicit lifecycle flag — no global sniffing).

## Folder Map

```text
client/src/
├── 0-foundation/   determinism shims (EngineGlobals: time/random/timer), state foundation
├── 1-kernel/       EventBus, EntityManager, SystemContract, SystemRegistry,
│                   EngineController, InputContext, CameraState, Diagnostics
│   ├── core/       core domain incl. core/kernel/ (transactional kernel:
│   │               SimulationKernel, storages, MovementIntegrateSystem, ...)
│   ├── kernel/     canonical SystemRegistry (kernel/SystemRegistry.ts)
│   └── public-api.ts  the ONLY sanctioned import surface for the core domain
├── 2-systems/      gameplay (modes, game, systems), camera, render, graphics
├── 3-network/     NetworkManager, ReplicationSystem, MultiplayerClient, sync
├── 4-runtime/      runtime assembly, bootstrap phases, foundation, editor, UI
└── assets/         prefabs, maps, art
```

Layer rule (enforced by `npm run validate:architecture`): strict downward dependencies
`0-foundation → 1-kernel → 2-systems → 3-network → 4-runtime`. Never import upper layers into lower layers.

## The SystemContract Architecture (v0.3.2)

The former `SystemHealthCorridor` is replaced by **`SystemContract`** (`client/src/1-kernel/core/SystemContract.ts`). `SystemHealthCorridor.ts` remains only as a `@deprecated` re-export shim.

Core components:

- **`EngineBootstrapCore.createSystemContext()`** — single source of truth for context creation. All boot paths delegate here, so every system receives an identical context (facades, `systems` access proxy, `resolveSystem`).
- **`SystemContractStore`** — owned by each `SystemRegistry` instance (never global). Provides ordered contract iteration (`Map<SystemId, ContractEntry>`) and proxy-transparent identity lookup (`WeakMap<object, SystemId>`). `clear("phase")` preserves kernel-scoped entries (teardown isolation); `clear()` (legacy full teardown) and `dispose()` wipe it completely.
- **`CORRIDOR_UNWRAP_KEY`** — `markCorridorProxy(wrapper, target)` stamps first-party proxies; store lookups unwrap to the root target (user-land proxies are not unwrapped).
- **Dual-track binding** — legacy `SYSTEM_CONTEXT_KEY` symbol stamp remains readable (fallback); the registry-owned store is primary.
- **`IEngineLogger`** — injectable logger, silent by default (`NULL_ENGINE_LOGGER`); no `console.groupCollapsed` spam in core paths. Bootstrap wires a real logger via `setCorridorLogger()`.
- **Explicit bootstrap lifecycle** — `markBootstrapComplete()` / `resetCorridorBootstrapState()` module flags replace global `__bootstrapState` sniffing in the corridor.

### Global Pollution Policy

- **No system access via globals.** The only `Engine` global is the lifecycle-managed determinism proxy (`mountEngineGlobalProxy()` / `unmountEngineGlobalProxy()` in `0-foundation/foundation/EngineGlobals.ts`) exposing only `time`/`random`/`timer` shims. It is not a system-access surface and is removed at teardown.
- `window.__bootstrapState` / `window.__reloadPhase` are runtime-layer debug surfaces (DebugMenu/hot reload), never read by kernel/corridor code.
- No monkey-patching of foreign objects outside the contract's documented, contract-owned stamps.

## Runtime Coordinators

### ClientWorldRuntimeCoordinator
- owns shared client world startup and teardown
- resolves active runtime player identity
- bootstraps freeplay runtime state
- owns local authoritative player bootstrap coordination

### MultiplayerRuntimeCoordinator
- owns hosted and joined session lifecycle wiring
- applies authoritative snapshot flow into the client runtime
- exposes multiplayer diagnostics and session-facing bridges

### EditorAuthorityCoordinator
- owns editor-facing authority and prefab-library sync
- coordinates editor snapshot capture and editor mutation bridges

### RuntimeOverlayCoordinator
- owns netgraph, scoreboard, server browser, issue inspector, and validation-hook activation
- keeps overlay and lazily loaded UI surfaces out of the entrypoint

### RuntimeAuxiliaryAssembly
- binds the coordinator layer to auxiliary gameplay, UI, and diagnostic systems
- centralizes shared bridges that are neither pure engine core nor standalone UI shell

## Integration Surfaces

### SystemContext
`SystemContext` is the primary shared access surface:
- `eventBus`, `entityManager`, `network` (facade), `replication` (facade), `resources`, `systems` (access proxy), `resolveSystem`
- assembled exclusively by `EngineBootstrapCore.createSystemContext()`
- systems integrate through the shared context rather than direct cross-system ownership

### EventBus
`EventBus` (`gameBus`) is the cross-system signal fabric; gameplay, networking, diagnostics, editor, and UI systems observe shared signals instead of maintaining duplicate state.

### Replication Policies
Every audited system carries an explicit replication policy: authoritative, consumer, derived, local-only.

## Camera & Mode Authority

- Runtime mode and camera authority are owned by `EngineController` (`client/src/1-kernel/core/EngineController.ts`): `setRuntimeMode()` switches input context, applies camera authority synchronously, then delegates to `ModeManager.syncFromController()`.
- `ModeManager.setMode()` throws — direct mode switching is forbidden.
- Canonical camera authority state lives in `1-kernel/core/CameraState.ts` (`'menu' | 'game' | 'editor' | 'snapshot'`); the 2-systems adapter (`2-systems/camera/CameraStateAdapter.ts`) delegates to it and guards writes via `canWriteCamera()`.

## Runtime Truth

The live baseline is defined by these rules:

1. world truth lives in systems, not in UI components
2. coordinators orchestrate mode behavior, but do not replace system-owned state
3. editor, freeplay, and multiplayer flows operate on the same runtime inventory
4. bootstrap remains intentionally thin so policy stays in the runtime assembly layer

## Release State (v0.3.2)

- Kernel test baseline: **88/88 green** (`npx vitest run test/kernel --config test/vitest.config.ts`), including multi-instance isolation and teardown isolation
- Camera authority switching (editor ↔ game): functional
- Global pollution (system-access globals, corridor global sniffing, console group spam): eliminated
- Layer boundary validator: `npm run validate:architecture`
