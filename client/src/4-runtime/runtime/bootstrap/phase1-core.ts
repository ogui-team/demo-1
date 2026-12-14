/**
 * Bootstrap phase context.
 *
 * NOTE (2026-12-14): this module used to also export
 * `bootstrapPhase1_CoreRuntime()`, a validation function that retrieved and
 * checked kernel systems. It had no production callers — the live bootstrap
 * is the `bootstrapClientRuntime` monolith, which retrieves the same systems
 * inline — and survived only because a test called it. The function (and its
 * test) were deleted; the context TYPE remains because phases 3-6 take it as
 * their parameter type.
 */

import type { SystemContext } from '../../../1-kernel/core/public-api';
import type { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager';
import type { EventListenerRegistry } from '../../../1-kernel/core/EventListenerRegistry';

export interface BootstrapPhaseContext {
  stateManager: StateManager;
  systemContext: SystemContext;
  engineController: any;
  listenerRegistry: EventListenerRegistry;
}
