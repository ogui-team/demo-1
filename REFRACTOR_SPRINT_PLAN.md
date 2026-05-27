# Refactor Sprint Plan

## Goal
Refactor the engine systems from the bottom up, starting with the foundation and kernel layers, then moving into gameplay systems and runtime orchestration. Keep changes small, safe, and engine-preserving.

## Sprint structure

### Milestone 1: Foundation and core runtime stability
- Refactor `client/src/0-foundation/runtime/SystemRegistry.ts` to improve typing and dependency inversion.
- Audit kernel/public-api system contracts in `client/src/1-kernel/core/public-api.ts`.
- Preserve runtime boot behavior by avoiding any changes to `Engine.init()` logic in this phase.
- Deliverable: safer low-level system registration and a documented system contract map.

### Milestone 2: Kernel and system context cleanup
- Stabilize core system context helpers in `client/src/1-kernel/core`.
- Harmonize `SystemContext`, `SystemCapabilities`, and `SystemRegistry` usage across the engine.
- Reduce duplicate `initContext`/`setSystemContext` entrypoints.
- Deliverable: a cleaned kernel API and clearer system lifecycle entrypoints.

### Milestone 3: Gameplay systems refactor
- Refactor the first wave of gameplay systems from the bottom up:
  - `client/src/2-systems/gameplay/systems/InventoryGridManager.ts`
  - `client/src/2-systems/gameplay/systems/AbilitySystem.ts`
  - `client/src/2-systems/gameplay/systems/WeaponSystem.ts`
  - `client/src/2-systems/gameplay/game/PlayerModelSystem.ts`
- Extract shared helpers, enforce stable interfaces, and remove duplicated logic.
- Deliverable: smaller, composable gameplay system modules with explicit dependencies.

### Milestone 4: Runtime orchestration hardening
- Refactor `client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts` and `bootstrapClientRuntime.ts` after the kernel changes are solid.
- Clean up system registration and runtime assembly flow.
- Deliverable: engine boot remains functional and is easier to reason about.

### Milestone 5: Validation and safety nets
- Add or strengthen engine-level integrity checks in `client/src/4-runtime/runtime/EngineIntegrityScript.ts`.
- Run focused type-check and smoke tests for boot and runtime execution.
- Deliverable: refactor pass validated against engine startup and key gameplay flows.

## Bottom-up approach
1. Foundation (`client/src/0-foundation`) and runtime registry
2. Kernel (`client/src/1-kernel/core`) and system contracts
3. Gameplay systems (`client/src/2-systems/gameplay/*`)
4. Runtime orchestration (`client/src/4-runtime/runtime/*`)
5. Network / multiplayer coordination only after game systems are stable

## Risk control
- Do not modify existing engine startup order in the first two milestones.
- Keep changes isolated to one module at a time.
- Prefer interface cleanup and type safety over behavioral refactors.
- Validate each step with the engine integrity layer before moving on.

## Next step
- Completed: low-risk refactor of `client/src/0-foundation/runtime/SystemRegistry.ts`.
- Next: audit `client/src/1-kernel/core/public-api.ts` and identify the first cleanup target for `SystemContext`/`SystemCapabilities`.
