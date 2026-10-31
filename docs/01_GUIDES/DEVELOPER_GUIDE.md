# Developer Guide - Layered Architecture (v0.3.2)

**Document Status:** Reconciled to v0.3.2. The historical `src/engine/` domain tree no longer exists — the code lives in layered directories under `client/src/` with `@engine/*` path aliases.

## Layer Model (Quick Reference)

```text
client/src/
├── 0-foundation/   @engine/0-foundation/*   determinism shims, state foundation
├── 1-kernel/       @engine/1-kernel/*      EventBus, EntityManager, SystemContract,
│                                            SystemRegistry, EngineController, Input
├── 2-systems/      @engine/2-systems/*     gameplay (game, modes, systems), camera, render
├── 3-network/      @engine/3-network/*     MultiplayerClient, Replication, sync
├── 4-runtime/      @engine/4-runtime/*     runtime assembly, bootstrap phases, editor, UI
```

**Layer rule** (enforced by `npm run validate:architecture`): dependencies point strictly downward. Never import an upper layer from a lower layer.

**Kernel imports:** always go through the sanctioned barrel `@engine/1-kernel/core/public-api` (or `@engine/1-kernel/kernel/SystemRegistry` for registry concerns).

## Adding a New System

1. Identify the layer: gameplay logic → `client/src/2-systems/gameplay/systems/<area>/`
2. Create your system file: `client/src/2-systems/gameplay/systems/myArea/MySystem.ts`
3. Export from the domain barrel if one exists (`index.ts`)
4. Register with the engine in the appropriate bootstrap phase (`client/src/4-runtime/runtime/bootstrap/`) — phase3 for gameplay, phase1 for core, etc.
5. Bind the system contract: `bindSystemContext(system, id, ctx, capabilities, store)` (via the registry) or `ensureEngineSystemContract()` for capability-only registration

### Example: Adding a New Gameplay System

```typescript
// client/src/2-systems/gameplay/systems/myArea/MyNewSystem.ts
import type { SystemContext, SystemCapabilities } from '@engine/1-kernel/core/public-api';

export class MyNewSystem {
  constructor(private context: SystemContext) {}

  update(dt: number): void {
    // Your logic here
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: false,
      deterministic: true,
      usesSystemContext: true,
    };
  }
}

export function createMyNewSystem(context: SystemContext): MyNewSystem {
  return new MyNewSystem(context);
}
```

**Context creation:** never assemble a `SystemContext` by hand — `EngineBootstrapCore.createSystemContext()` (client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts) is the single source of truth. Systems receive their context through registration.

## Importing Between Layers/Domains

**From gameplay to kernel:**
```typescript
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemContext } from '@engine/1-kernel/core/public-api';
```

**From runtime bootstrap to gameplay:**
```typescript
import { MyNewSystem } from '@engine/2-systems/gameplay/systems/myArea/MyNewSystem';
```

**Never:** import `@engine/4-runtime/*` from 0-foundation/1-kernel/2-systems/3-network code.

## Layer-by-Layer Guide

### 0-foundation (`client/src/0-foundation/`)
**Purpose**: Determinism shims and state foundation
**Key exports** (`foundation/EngineGlobals.ts`): `time`, `random`, `timer` — lifecycle-managed determinism proxies (`mountEngineGlobalProxy()` / `unmountEngineGlobalProxy()`). NOT a system-access surface.

### 1-kernel (`client/src/1-kernel/`)
**Purpose**: Core engine services
**Key modules**:
- `core/EventBus.ts` — `gameBus` global event dispatcher
- `core/EntityManager.ts` — entity lifecycle
- `core/SystemContract.ts` — system contract (formerly SystemHealthCorridor): `bindSystemContext`, `ensureEngineSystemContract`, `SystemContractStore`, `IEngineLogger`
- `kernel/SystemRegistry.ts` — canonical registry (kernel/phase scopes, owns one SystemContractStore per instance)
- `core/EngineController.ts` — runtime mode + camera authority owner
- `core/CameraState.ts` — canonical camera authority state
- `core/InputContext.ts`, `core/InputRouter.ts`, `core/InputContextManager.ts` — input
- `core/kernel/` — transactional kernel (SimulationKernel, storages, MovementIntegrateSystem, ...)
- `public-api.ts` — the sanctioned import surface

### 2-systems (`client/src/2-systems/`)
**Purpose**: All gameplay, camera, and rendering systems
**Subdirectories**:
- `gameplay/game/` — GameModeSystem, GameModeManager, PlayerModelSystem, ActorContract, CombatSystem, ...
- `gameplay/modes/` — DriftBombMode, ModeManager, DriftBombRoundManager, rts/
- `gameplay/systems/` — mechanics (physics, spawning, inventory, combat, interaction, rendering, world, gas, 2d, audio, HUD, assets)
- `camera/` — CameraStateAdapter (camera ↔ state sync, authority guards)
- `render/` — Camera instance management, EntityRenderer, pipelines
- `graphics/` — graphics utilities

### 3-network (`client/src/3-network/`)
**Purpose**: Multiplayer, networking, replication, authority
**Key classes**: `MultiplayerClient` (WebSocket), `NetworkSyncSystem` (entity sync), `ReplicationSystem`, `CollisionAuthoritySystem`

### 4-runtime (`client/src/4-runtime/`)
**Purpose**: Runtime assembly and orchestration
**Key modules**:
- `runtime/bootstrapClientRuntime.ts` — phase orchestrator
- `runtime/bootstrap/phase1-core.ts` … `phase6CoordinatorWiring.ts` — bootstrap phases
- `runtime/foundation/` — EngineBootstrapCore (createSystemContext SSOT), EngineBootstrapper, Engine, CorridorOrchestrator
- `runtime/coordinators/` — ClientWorldRuntimeCoordinator, MultiplayerRuntimeCoordinator, ...
- `editor/`, `ui/` — editor tooling and UI surfaces
- `gameplay/modes/DriftBombLocalController.ts` — local controller flow

## Design Patterns Used

### System Contract + Registry (v0.3.2)
```typescript
// Register through the canonical registry (storage + contract entry)
import { SystemRegistry } from '@engine/1-kernel/kernel/SystemRegistry';
const registry = new SystemRegistry();
registry.registerPhaseSystem('mySystem', system, 'core');   // phase-scoped (disposed with phase)
registry.registerKernelSystem('kernelSys', kernelSystem);  // survives phase teardowns
```

### Service Locator (via SystemContext)
```typescript
// Systems resolve each other through the context — never through globals
const healthSystem = ctx.systems.healthSystem;      // access proxy
const resolved = ctx.resolveSystem?.<HealthSystem>('healthSystem');
```

### Observer Pattern (Event Bus)
```typescript
import { gameBus } from '@engine/1-kernel/core/public-api';

gameBus.on('playerHit', ({ entityId, damage, sourceId }) => { /* ... */ });
gameBus.emit('playerHit', { entityId: 'e_42', damage: 10, sourceId: 'enemy_1' });
```

### Coordinator Pattern
Complex workflows are handled by coordinators (e.g. `MultiplayerRuntimeCoordinator` owns the entire multiplayer setup).

## Common Tasks

### Add a New Game Mode
1. Create class in `client/src/2-systems/gameplay/modes/`: `MyGameMode.ts`
2. Extend `BaseGameMode` from `@engine/2-systems/gameplay/game/GameModeSystem`
3. Register in `GameModeSystem` (`modes.registerMode(new MyGameMode())`)
4. Implement: `onInit()`, `onTick()`, `onPlayerJoin()`, `getSpawnLoadout()`, ...
5. Set the context before activation: `modes.setContext(ctx)` then `modes.activate('my_mode')`

### Hook into the Game Loop
1. Create a system with `update(dt)`
2. Register it via the registry / bootstrap phase
3. System's `update(dt)` is called each frame

### Add a Debug Panel
1. Create component under `client/src/4-runtime/diagnostics/` or `ui/`
2. Wire via the runtime debug manager; keep it runtime-layer only

## Testing

Kernel baseline (run before/after kernel changes):
```bash
npx vitest run test/kernel --config test/vitest.config.ts   # 88/88 must stay green
```

Test locations: `test/kernel/`, `test/client/`, `test/server/`, `test/sdk/`, `test/engine/`, `test/core/`, `test/gameplay/`, `test/network/`.

## Troubleshooting

### Circular Dependencies
1. Check import paths for cycles (A → B → A)
2. Introduce an interface in a lower layer and inject the implementation
3. Never "fix" a cycle by reaching for globals — globals are eliminated by design

### Import Not Found
1. Verify the `@engine/<layer>/...` alias matches the real directory
2. Kernel exports must flow through `core/public-api`
3. Run `npm run type-check` and `npm run validate:architecture`

### System Not Registering
1. Verify registration goes through the canonical SystemRegistry (phase or kernel scope)
2. Check the bootstrap phase includes your domain
3. Ensure the system satisfies the contract (`init`/`update`/`dispose` optional surface)

## Code Style

See [REFACTORING_DIRECTIVE.md](../REFACTORING_DIRECTIVE.md) — the binding standard: zero `any`, deterministic iteration, `ResourceScope`/`IDisposable` lifecycles, structured logging (no raw console in core paths), PascalCase class files, no Symbol-key monkey patching outside the system contract.

## Further Reading

- [../SYSTEMS_OVERVIEW.md](../SYSTEMS_OVERVIEW.md) — systems reference
- [../02_ARCHITECTURE/ARCHITECTURE.md](../02_ARCHITECTURE/ARCHITECTURE.md) — architecture
- [REFACTORING_DIRECTIVE.md](../REFACTORING_DIRECTIVE.md) — house style
