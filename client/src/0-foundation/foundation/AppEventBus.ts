/**
 * AppEventBus — the ONE typed cross-phase event bus for composition-level
 * notifications (mode changes, settings changes, combat-feel hits, quest
 * updates).
 *
 * WHY THIS EXISTS ALONGSIDE `EventBus` AND `gameBus`
 * --------------------------------------------------
 * `EventBus` (this folder) is the generic, zero-copy pub/sub implementation.
 * `gameBus` (1-kernel) is the kernel's own typed bus for ENGINE events
 * (`gameModeStarted`, `CHAT_MESSAGE_RECEIVED`, ...). Neither is wrong; they
 * answer different questions. What was missing is a bus for the seams that
 * cross the composition phases without any phase importing another phase's
 * concrete types: UI -> render pipeline (settings), gameplay -> feel
 * (combat hits), network -> UI (quest updates), mode -> bootstrap profile.
 *
 * This class therefore does NOT re-implement pub/sub: it extends `EventBus`
 * with the app-level event map, so there is exactly one delivery engine
 * (tombstone removal, reentrancy-safe dispatch) in the codebase.
 *
 * EVENT DISCIPLINE
 * ----------------
 * An event enters this map only when it has a REAL emitter today. Declaring
 * `auth:stateChanged` / `world:ready` / `ui:toast` before a producer exists
 * would be a field that lies — a typed promise nobody keeps. Add the event
 * together with its emit site, in the same change.
 *
 * SUBSCRIPTION DISCIPLINE
 * -----------------------
 * `on()` returns the unsubscribe function (inherited). Composition code MUST
 * call it in teardown — phase3's feel adapter is the reference pattern:
 * subscribe beside construction, unsubscribe beside `destroy()`, and clear
 * the producing sink so a disposed phase cannot emit into a dead consumer.
 */

import { EventBus } from './EventBus';

/** A combat hit as the damage sink observed it — raw facts, no classification.
 *  Classification (ImpactKind) is feel-layer knowledge and stays with the
 *  subscriber that owns the FeelCoordinator. */
export interface CombatHitEvent {
  readonly attackerId: string;
  readonly targetId: string;
  readonly weaponId: string;
  readonly attackerPos: { x: number; y: number; z: number };
  readonly targetPos: { x: number; y: number; z: number };
  readonly damage: number;
  readonly isCrit: boolean;
  readonly isKill: boolean;
}

/** The active bootstrap profile changed (mode started/ended at the composition root). */
export interface ModeChangedEvent {
  readonly modeName: string | null;
  readonly profile: string;
}

/** The player changed a graphics setting that the apply path has now pushed
 *  to its live consumer. Emitted by `applyDebugGraphicsSettings` AFTER the
 *  crunchy tuning has been applied, so subscribers observe applied state. */
export interface GraphicsSettingsChangedEvent {
  readonly qualityTier: string;
  readonly graphicsLook: string;
  readonly pixelSize: number;
  readonly colorBits: number;
  readonly ditherEnabled: boolean;
}

/** The server pushed a fresh quest state for this player. */
export interface QuestUpdatedEvent {
  readonly questCount: number;
}

export interface AppEvents {
  'combat:hit': CombatHitEvent;
  'mode:changed': ModeChangedEvent;
  'graphics:settingsChanged': GraphicsSettingsChangedEvent;
  'quest:updated': QuestUpdatedEvent;
}

/**
 * The app-level bus. A class (not just a singleton) so a test can construct
 * an isolated instance; production composition uses `appEventBus` below.
 */
export class AppEventBus extends EventBus<AppEvents> {}

/** The process-wide instance composition wires against. */
export const appEventBus = new AppEventBus();
