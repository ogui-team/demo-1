# Engine Modernization & Refactoring Directives

You are refactoring a 127k-LOC deterministic, server-authoritative TypeScript 3D engine.
Your goal is to eliminate legacy debt and elevate code to enterprise grade.

## Modern House Style (Golden Standard)

1. **Architecture & Layers:**
   - Strict downward dependency: `0-foundation` -> `1-kernel` -> `2-systems` -> `3-network` -> `4-runtime`.
   - Never import upper layers into lower layers (no circular dependencies).
   - Core contracts live in `0-foundation` or `packages/shared-contracts`.

2. **Types & Determinism:**
   - Zero `any`. Replace with strict interfaces, generics, or `unknown` with type guards.
   - Deterministic execution: Iterations over systems/entities must use deterministic structures, never nondeterministic object key orders if they affect tick simulation.

3. **Lifecycle & Cleanup:**
   - Never use loose `cleanupCallbacks: Function[]` or dangling event listeners.
   - Use `ResourceScope` and the `IDisposable` pattern for all lifecycles.
   - Avoid Symbol-key monkey patching or foreign object mutation (`Object.defineProperty`).

4. **Logging & Diagnostics:**
   - No raw `console.log`, `console.warn`, or `console.groupCollapsed` in core paths.
   - Route all diagnostics through the engine's structured logging / diagnostics subsystem.

5. **Naming & Consolidation Rules:**
   - Eliminate duplicated files across layers.
   - File names: PascalCase for classes/components (`SystemRegistry.ts`), camelCase for utility modules.
   - Favor explicit, cohesive modules over scattered fragment files (e.g. `.Impl.ts`, `.Runtime.ts`).

## Execution Protocol for Agents

- Never blindly delete files without verifying import sites.
- When renaming or consolidating, provide backwards-compatible re-exports / deprecation aliases during migration phases.
- Every refactor batch must maintain clean compilation (`tsc --noEmit`) and passing test gates.