/**
 * BOOTSTRAP PHASES - Unified Exports
 * 
 * This module re-exports the live bootstrap phases from their individual files.
 * 
 * Phase 3: Gameplay Runtime - Physics, gameplay logic, input
 * Phase 4: Networking Runtime - Multiplayer client, replication, sync
 * Phase 5: UI Runtime - Panels, HUD, mode selector
 * Phase 6: Coordinators - Wire all phases together
 *
 * Phases 1-2 (validation-only functions) were deleted 2026-12-14: they had no
 * production callers (the live bootstrap is the `bootstrapClientRuntime`
 * monolith) and survived only because a test called them. The context type
 * they produced remains in `phase1-core.ts` for phases 3-6.
 */

// Re-export from decoupled phase modules
export type { BootstrapPhaseContext } from './phase1-core';
export { Phase3_GameplayRuntime, type PhaseResult } from './phase3-gameplay';
export { Phase4_NetworkingRuntime } from './phase4-networking';
export { Phase5_UIRuntime } from './phase5-ui';
export { bootstrapPhase6_CoordinatorWiring } from './phase6CoordinatorWiring';
