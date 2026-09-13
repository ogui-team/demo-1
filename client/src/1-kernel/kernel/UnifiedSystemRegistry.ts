/**
 * @deprecated Phase 3B naming finalization (Strangler Fig migration).
 *
 * The canonical implementation lives in ./SystemRegistry.ts. This module is
 * a transitional re-export so pre-merge import paths keep compiling.
 *
 * Migrate imports:
 *   from './UnifiedSystemRegistry'  →  from './SystemRegistry'
 *   UnifiedSystemRegistry (class)   →  SystemRegistry
 *
 * This file will be deleted once all consumers are repointed (Phase 4).
 */

export {
  SystemRegistry as UnifiedSystemRegistry,
  type SystemRegistryScope,
  type RegistrableSystem,
  type RegisteredSystemEntry,
  type SystemRegistryMetrics,
  type SystemRegistryDiagnostics,
  type SystemRegistryLogger,
  type SystemRegistryOptions,
} from './SystemRegistry';
