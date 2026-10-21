/**
 * The consent is the switch that was never thrown.
 *
 * `AnalyticsService` was 271 lines of real code with `_enabled = false` and
 * NO call site for `enable()` — every one of the six production `track()`
 * calls was a no-op, while the bootloader's opt-in checkbox wrote a value
 * that nothing read. That is the dead-settings-field shape (AGENT_DOCTRINE §1)
 * with a consent instead of a preference: a control that writes a promise the
 * engine does not keep.
 *
 * These cases pin the consent as the ONE switch, in both directions, and pin
 * the "a storage that throws is a DENIED browser" rule.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { installMemoryStorage, loadAnalyticsModules } from './analyticsTestHarness';

describe('AnalyticsConsent — the one owner of the telemetry consent', () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  it('starts denied: nothing is permitted until the player says so', async () => {
    const { consent, service } = await loadAnalyticsModules();

    expect(consent.getAnalyticsConsent()).toBe('denied');
    expect(consent.hasAnalyticsConsent()).toBe(false);
    expect(consent.readPersistedAnalyticsConsent()).toBe(false);
    // The service is the thing that was permanently switched off.
    expect(service.AnalyticsService.isEnabled).toBe(false);
  });

  it('turns the service on when the player opts in, and off again when they opt out', async () => {
    const { consent, service } = await loadAnalyticsModules();

    consent.setAnalyticsConsent(true);
    expect(consent.getAnalyticsConsent()).toBe('granted');
    expect(service.AnalyticsService.isEnabled).toBe(true);

    consent.setAnalyticsConsent(false);
    expect(consent.getAnalyticsConsent()).toBe('denied');
    expect(service.AnalyticsService.isEnabled).toBe(false);
  });

  it('persists the answer under the one key it owns', async () => {
    const { consent } = await loadAnalyticsModules();
    const storage = installMemoryStorage();

    consent.setAnalyticsConsent(true);
    expect(storage.getItem(consent.ANALYTICS_CONSENT_STORAGE_KEY)).toBe('true');

    consent.setAnalyticsConsent(false);
    expect(storage.getItem(consent.ANALYTICS_CONSENT_STORAGE_KEY)).toBe('false');
  });

  it('adopts the persisted answer at boot', async () => {
    const storage = installMemoryStorage();
    storage.setItem('engine_analytics_optin', 'true');

    const { consent, service } = await loadAnalyticsModules();

    expect(consent.applyPersistedAnalyticsConsent()).toBe('granted');
    expect(service.AnalyticsService.isEnabled).toBe(true);
  });

  it('a storage that throws is a DENIED browser, not an error', async () => {
    const storage = installMemoryStorage();
    storage.throwOnAccess = true;

    const { consent, service } = await loadAnalyticsModules();

    expect(consent.readPersistedAnalyticsConsent()).toBe(false);
    expect(() => consent.setAnalyticsConsent(true)).not.toThrow();
    // The in-memory answer still holds for this session even though the
    // storage refused to keep it.
    expect(consent.getAnalyticsConsent()).toBe('granted');
    expect(service.AnalyticsService.isEnabled).toBe(true);
  });

  it('notifies subscribers, and a listener that throws does not take the update with it', async () => {
    const { consent } = await loadAnalyticsModules();
    const seen: string[] = [];

    const unsubscribe = consent.subscribeAnalyticsConsent((state) => {
      seen.push(state);
      if (state === 'granted') {
        throw new Error('listener exploded');
      }
    });

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(() => consent.setAnalyticsConsent(true)).not.toThrow();
    expect(seen).toEqual(['granted']);
    expect(consent.getAnalyticsConsent()).toBe('granted');
    expect(errorSpy).toHaveBeenCalled();

    unsubscribe();
    consent.setAnalyticsConsent(false);
    expect(seen).toEqual(['granted']);

    errorSpy.mockRestore();
  });
});
