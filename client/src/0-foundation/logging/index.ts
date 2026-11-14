/**
 * File: client/src/0-foundation/logging/index.ts
 *
 * Logging barrel. `EngineLogger` is the ONE owner of the console sink;
 * everything else in the engine logs through it (directly or through the
 * `IEngineLogger` seam in 1-kernel, or the legacy delegate in
 * `4-runtime/debug/Logger.ts`).
 */
export {
  EngineLogger,
  engineLogger,
  getEngineLogger,
} from './EngineLogger';
export type { EngineLoggerOptions, LogLevel } from './EngineLogger';
