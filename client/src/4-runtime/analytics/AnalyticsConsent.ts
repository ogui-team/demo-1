/**
 * AnalyticsConsent — the ONE owner of the telemetry consent.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `AnalyticsService` (2-systems) was 271 lines of real code that nothing ever
 * turned on: `_enabled` was `false` and there was no call site for `enable()`.
 * All six production `track()` calls were therefore no-ops, while the consent
 * UX was already real — `bootloader.menu.ts` renders a labelled opt-in checkbox that
 * writes `engine_analytics_optin` into `localStorage`.
 *
 * That is the same shape as the dead settings fields (AGENT_DOCTRINE §1, "The
 * settings menu full of controls that read nothing"): a control that writes a
 * value and a service that reads nothing. A consent nobody reads is a promise
 * the engine does not keep.
 *
 * So this module is the reader. It owns:
 *
 *   - the storage KEY (`engine_analytics_optin`) — the bootloader used to keep
 *     its own copy of the constant, and `bootstrapClientRuntime.ts` read the
 *     key raw; one key, one owner, one reader.
 *   - the in-memory consent state.
 *   - the application of the consent to `AnalyticsService`.
 *
 * WHAT THE CONSENT DOES AND DOES NOT DO
 * -------------------------------------
 * Granting it turns the service on (`enable()`) so the six production
 * `track()` calls record again. It does NOT by itself send anything: the
 * outbound decision belongs to `AnalyticsOutboundPolicy`, and the transport
 * belongs to `AnalyticsGateway`. Revoking it turns the service off
 * immediately, so not one more event is recorded.
 *
 * The consent is BOOLEAN on purpose. There is no "granted, and you may also
 * send identifiers" variant, because a variant nobody can reach is a field
 * that lies (the same rule that removed the dead settings fields). If a
 * consent that permits identifiers is ever wanted, it has to be a separate,
 * explicit control with its own reader — not a flag smuggled in here.
 *
 * ORDERING: applying the consent must not need the engine. `enable()` and
 * `disable()` touch nothing but the service's own boolean, so the bootloader
 * can apply the consent while the world is still building. The SESSION
 * (`AnalyticsService.startSession`) needs `Engine.time`, so it is the
 * gateway's job and it happens after the engine is up.
 */

import { AnalyticsService } from '@engine/2-systems/gameplay/systems/AnalyticsService';

export type AnalyticsConsentState = 'denied' | 'granted';

/**
 * The storage key. Owned here and nowhere else.
 *
 * It was previously spelled out in two other places (`bootloader.ts` and
 * `bootstrapClientRuntime.ts`), so the consent had two readers that could
 * disagree with the writer.
 */
export const ANALYTICS_CONSENT_STORAGE_KEY = 'engine_analytics_optin';

export type AnalyticsConsentListener = (state: AnalyticsConsentState) => void;

const listeners = new Set<AnalyticsConsentListener>();

let state: AnalyticsConsentState = 'denied';

/**
 * Read the persisted consent.
 *
 * A storage that throws is a DENIED browser, not an error: the consent is
 * opt-in, so the failure mode of "cannot read the answer" is "no".
 */
export function readPersistedAnalyticsConsent(): boolean {
  try {
    if (typeof localStorage === 'undefined') {
      return false;
    }
    return localStorage.getItem(ANALYTICS_CONSENT_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Persist the consent. A storage failure is not fatal — the in-memory state
 * still carries the answer for this session, and the next boot will ask
 * again.
 */
export function persistAnalyticsConsent(value: boolean): void {
  try {
    if (typeof localStorage === 'undefined') {
      return;
    }
    localStorage.setItem(ANALYTICS_CONSENT_STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // A restricted browser (private mode, blocked storage) still gets the
    // session's answer; only the persistence is lost.
  }
}

/** The consent as it stands right now. */
export function getAnalyticsConsent(): AnalyticsConsentState {
  return state;
}

/** True when telemetry is permitted. */
export function hasAnalyticsConsent(): boolean {
  return state === 'granted';
}

/**
 * Apply a consent state to the service and to the listeners.
 *
 * This is the ONLY place `AnalyticsService.enable()` / `disable()` is called
 * from. A second caller would be a second owner of "is telemetry on".
 */
function applyConsentState(next: AnalyticsConsentState): void {
  state = next;

  if (next === 'granted') {
    AnalyticsService.enable();
  } else {
    AnalyticsService.disable();
  }

  for (const listener of [...listeners]) {
    try {
      listener(next);
    } catch (error) {
      // A listener that throws must not take the consent update with it: the
      // consent is already applied to the service by this point.
      console.error('[AnalyticsConsent] Consent listener failed:', error);
    }
  }
}

/**
 * Record the player's choice: persist it, apply it, and tell the gateway.
 *
 * Returns the state that is now in force.
 */
export function setAnalyticsConsent(value: boolean): AnalyticsConsentState {
  persistAnalyticsConsent(value);
  applyConsentState(value ? 'granted' : 'denied');
  return state;
}

/**
 * Adopt the persisted consent (boot path).
 *
 * Reads the stored answer and applies it WITHOUT writing it back — a read
 * that writes is a write nobody asked for.
 */
export function applyPersistedAnalyticsConsent(): AnalyticsConsentState {
  const next: AnalyticsConsentState = readPersistedAnalyticsConsent() ? 'granted' : 'denied';
  applyConsentState(next);
  return state;
}

/**
 * Observe consent changes. Returns an unsubscribe function.
 */
export function subscribeAnalyticsConsent(listener: AnalyticsConsentListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
