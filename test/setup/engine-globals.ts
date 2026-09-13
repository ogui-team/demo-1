/**
 * Vitest global setup.
 *
 * Mounts the engine's global proxy (`globalThis.Engine`) so runtime modules that
 * reference the `Engine` global (Entity, Transform, StateManager, ReplaySystem,
 * NetworkTransport, ...) work under happy-dom without a full engine boot.
 *
 * This mirrors what `mountEngineGlobalProxy()` does at real engine startup
 * (client/src/0-foundation/foundation/EngineGlobals.ts) and must not mutate any
 * runtime logic.
 */
import { mountEngineGlobalProxy } from '../../client/src/0-foundation/foundation/EngineGlobals';

mountEngineGlobalProxy();
