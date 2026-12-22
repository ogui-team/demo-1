/**
 * AudioUnlock — the single user-gesture gate for every AudioContext.
 *
 * WHY THIS EXISTS
 * ---------------
 * Browsers refuse to start an AudioContext without a user gesture, and Chrome
 * logs `The AudioContext was not allowed to start.` for EVERY context that is
 * constructed or resumed outside one. With one context per audio system that is
 * one warning per system, on every page load, before the player has touched
 * anything — noise that hides the warnings that matter.
 *
 * So no context is ever resumed from the boot path. A context registers itself
 * here, stays in `suspended`, and this module holds exactly ONE pair of window
 * listeners for the whole application. The first real gesture resumes everything
 * that is still parked and tears the listeners down.
 *
 * WHY ONE LISTENER AND NOT ONE PER CONTEXT
 * ----------------------------------------
 * The previous per-engine listeners were registered `once: true` but each one
 * only removed itself on the event that fired, so N engines meant N live
 * listeners and N resume attempts racing on the same gesture. A single gate is
 * both cheaper and the only way to guarantee "resume exactly once".
 *
 * NOTE ON THE RESIDUAL WARNING
 * ----------------------------
 * Chrome also logs when a context is CONSTRUCTED without a gesture, which no
 * amount of deferred resuming can avoid. Deferring construction entirely would
 * mean lazy-initialising the whole audio graph, which is a much larger change
 * than this gate. What this module removes is every eager `resume()` from the
 * boot path and the per-context listener pile-up.
 */

import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
/** The slice of AudioContext this module needs — keeps it testable with fakes. */
export type ResumableAudioContext = Pick<AudioContext, 'state' | 'resume'>;

/** Contexts that have not been unlocked yet, in registration order. */
const pending = new Set<ResumableAudioContext>();

/** True while the one-shot window listeners are attached. */
let unlockInstalled = false;

/**
 * One handler for both event types.
 *
 * `pointerdown` rather than `click`: it fires earlier, it covers mouse/touch/
 * pen through one path, and it is the event that actually carries the user
 * activation for autoplay purposes. `keydown` is kept because a player who
 * presses a movement key first has unlocked audio just as legitimately.
 */
function unlockAudio(): void {
  detachUnlockListeners();
  resumePendingContexts();
}

/**
 * Remove both listeners.
 *
 * `addEventListener(..., { once: true })` only auto-removes the listener for the
 * event that actually fired, so the sibling has to be removed explicitly or it
 * stays attached for the rest of the session.
 */
function detachUnlockListeners(): void {
  // Re-arm: a context registered AFTER the first gesture must be able to
  // install the listeners again. Leaving `unlockInstalled` latched true
  // (the `SafeAudioContext` version resets it) parked every later context
  // in `pending` forever — created after the first click, never resumed.
  unlockInstalled = false;
  if (typeof window === 'undefined') return;
  window.removeEventListener('pointerdown', unlockAudio);
  window.removeEventListener('keydown', unlockAudio);
}

function resumePendingContexts(): void {
  const contexts = [...pending];
  pending.clear();
  for (const ctx of contexts) {
    // Already running (or closed by teardown) — nothing to do.
    if (ctx.state !== 'suspended') continue;
    // This only ever runs inside a user gesture, so a rejection is a genuine
    // failure rather than the expected autoplay refusal. Swallowing it would
    // leave the player with silent audio and no explanation.
    Promise.resolve(ctx.resume()).catch((error: unknown) => {
      getEngineLogger().warn('AudioUnlock', 'resume() rejected inside a user gesture:', error);
    });
  }
}

function installUnlockListeners(): void {
  if (unlockInstalled || typeof window === 'undefined') return;
  unlockInstalled = true;
  window.addEventListener('pointerdown', unlockAudio, { once: true });
  window.addEventListener('keydown', unlockAudio, { once: true });
}

/**
 * Park a context until the first user gesture.
 *
 * Idempotent, and safe to call for a context that is already running.
 */
export function registerAudioContext(ctx: ResumableAudioContext): void {
  if (ctx.state === 'running') return;
  pending.add(ctx);
  installUnlockListeners();
}

/** Drop a context from the gate — call before closing it on teardown. */
export function unregisterAudioContext(ctx: ResumableAudioContext): void {
  pending.delete(ctx);
}

/**
 * Make sure the gate is armed.
 *
 * Called from playback paths instead of `ctx.resume()`. Playback requests that
 * arrive before the gesture are honoured by the gate, not by an immediate
 * resume — a resume attempted outside a gesture is precisely what produces the
 * blocked-context warnings this module exists to prevent.
 */
export function requestAudioUnlock(): void {
  if (pending.size === 0) return;
  installUnlockListeners();
}

/** Diagnostics: true while at least one context is still parked. */
export function isAudioUnlockPending(): boolean {
  return pending.size > 0;
}
