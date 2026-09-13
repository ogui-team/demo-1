/**
 * core/EventBus.ts
 *
 * Typed, generic pub/sub event bus.
 *
 * Usage — subscribe:
 *   import { gameBus } from './EventBus';
 *   const unsub = gameBus.on('itemPicked', ({ entityId, itemId }) => { ... });
 *   // Call unsub() when the subscriber is destroyed to prevent memory leaks.
 *
 * Usage — emit:
 *   gameBus.emit('itemPicked', { entityId: 'e_42', itemId: 'health_small', quantity: 1 });
 *
 * Usage — one-shot (auto-unsubscribes after first fire):
 *   gameBus.once('playerKilled', ({ entityId }) => { ... });
 *
 * TypeScript guarantees
 * ─────────────────────
 * - Unknown event names → compile error
 * - Wrong payload shape → compile error
 * - No `any` anywhere in the implementation
 *
 * The singleton `gameBus` is typed to `GameEvents` (see types.ts).
 * For systems that need their own isolated bus (e.g. editor-only events),
 * construct a new `EventBus<YourEventMap>()`.
 */

import { EventBus } from '../../0-foundation/foundation/EventBus';
import type { Listener } from '../../0-foundation/foundation/EventBus';
export { EventBus };
export type { Listener };

// ─── Singleton ────────────────────────────────────────────────────────────────

import type { GameEvents } from './types';

/**
 * Engine-wide event bus, typed to GameEvents.
 * Import and use this in any system that needs cross-system communication
 * without tight coupling.
 */
export const gameBus = new EventBus<GameEvents>();
