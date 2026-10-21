/**
 * The consent has to gate the OUTBOUND, and the proof has to be the outbound.
 *
 * Asserting on an internal flag would prove nothing: the flag could say
 * "denied" while a batch of events went out anyway, and the test would still
 * be green. So every case here asserts on what the client actually SENT —
 * the `fetch` call and the body it carried — or on the fact that no `fetch`
 * happened at all.
 *
 * The three failure shapes this pins:
 *
 *   1. No consent           → nothing is sent, and there is nothing to send.
 *   2. Revoked consent      → the events are STILL in the log, and still
 *                             nothing is sent. This is the case that proves
 *                             the GATE does the work: an empty log would
 *                             pass it for the wrong reason.
 *   3. Granted consent      → the events are sent, and nothing that
 *                             identifies anybody is in the body.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { htmlResponse, installMemoryStorage, jsonResponse, loadAnalyticsModules } from './analyticsTestHarness';

const CONSENT_KEY = 'engine_analytics_optin';

describe('AnalyticsGateway — the consent gates what leaves the client', () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  it('sends nothing at all while the consent is denied', async () => {
    const { gateway, service } = await loadAnalyticsModules();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse());

    const instance = new gateway.AnalyticsGateway();
    instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 60_000 });

    // A production-shaped call: the gameplay code hands the service the
    // player's id and the item's id.
    service.AnalyticsService.track('item_used', { playerId: 'usr_abc123', itemId: 'wrench_7', type: 'tool' });

    const result = await instance.flushNow();

    expect(result.sent).toBe(false);
    expect(result.skipped).toBe('no-consent');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(instance.getHealth().sentEvents).toBe(0);
    expect(instance.getHealth().sentBatches).toBe(0);
  });

  it('sends nothing when the consent is revoked, even though the events were recorded', async () => {
    const storage = installMemoryStorage();
    storage.setItem(CONSENT_KEY, 'true');

    const { consent, gateway, service } = await loadAnalyticsModules();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse());

    const instance = new gateway.AnalyticsGateway();
    instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 60_000 });

    service.AnalyticsService.track('item_used', { playerId: 'usr_abc123', itemId: 'wrench_7', type: 'tool' });

    // The events ARE in the log. Without this the case would pass for the
    // wrong reason — an empty log also sends nothing.
    expect(service.AnalyticsService.generateReport().events.length).toBeGreaterThan(0);

    consent.setAnalyticsConsent(false);

    const result = await instance.flushNow();

    expect(result.sent).toBe(false);
    expect(result.skipped).toBe('no-consent');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(instance.getHealth().sentEvents).toBe(0);

    // And the events are still there — the gate stopped the SEND, it did not
    // empty the log.
    expect(service.AnalyticsService.generateReport().events.length).toBeGreaterThan(0);
  });

  it('sends nothing when the consent was denied before the gateway started, even though the events were recorded', async () => {
    const storage = installMemoryStorage();
    storage.setItem(CONSENT_KEY, 'true');

    const { consent, gateway, service } = await loadAnalyticsModules();

    // The player opts in during boot, and the gameplay code records.
    consent.setAnalyticsConsent(true);
    service.AnalyticsService.track('item_used', { playerId: 'usr_abc123', itemId: 'wrench_7', type: 'tool' });
    expect(service.AnalyticsService.generateReport().events.length).toBeGreaterThan(0);

    // The player opts out again before the runtime comes up — the consent
    // checkbox is on the LOADING SCREEN, so this is the order the real boot
    // produces. The gateway has not started yet, so nothing has discarded
    // the backlog: the events are still pending when the gateway arrives.
    consent.setAnalyticsConsent(false);

    const fetchMock = vi.fn().mockResolvedValue(jsonResponse());
    const instance = new gateway.AnalyticsGateway();
    instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 60_000 });

    // The events are STILL there. Without this the case would pass for the
    // wrong reason — an empty log also sends nothing.
    expect(service.AnalyticsService.generateReport().events.length).toBeGreaterThan(0);

    const result = await instance.flushNow();

    // The gate is the only thing that stops this batch. It is asserted on
    // the OUTBOUND: the fetch must not have happened.
    expect(result.sent).toBe(false);
    expect(result.skipped).toBe('no-consent');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(instance.getHealth().sentEvents).toBe(0);
  });

  it('sends the recorded events once the consent is in force, with the identifiers stripped', async () => {
    const storage = installMemoryStorage();
    storage.setItem(CONSENT_KEY, 'true');

    const { gateway, service } = await loadAnalyticsModules();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse());

    const instance = new gateway.AnalyticsGateway();
    instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 60_000 });

    service.AnalyticsService.track('item_used', { playerId: 'usr_abc123', itemId: 'wrench_7', type: 'tool' });
    service.AnalyticsService.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });

    const result = await instance.flushNow();

    expect(result.sent).toBe(true);
    expect(result.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(gateway.ANALYTICS_OUTBOUND_ENDPOINT);

    const body = JSON.parse(String(init.body)) as {
      schemaVersion: number;
      sessionId: string;
      events: Array<{ name: string; data: Record<string, unknown>; playerId?: string }>;
    };

    const used = body.events.find((event) => event.name === 'item_used');
    const spawned = body.events.find((event) => event.name === 'enemy_spawned');

    expect(used).toBeDefined();
    expect(used!.data).toEqual({ type: 'tool' });
    expect(spawned).toBeDefined();
    expect(spawned!.data).toEqual({ type: 'stalker' });

    // The session start is an event like any other: the analytics session
    // records it when it begins.
    expect(body.events.map((event) => event.name).sort()).toEqual([
      'enemy_spawned',
      'item_used',
      'session_start',
    ]);

    // The outbound event carries no player id at all.
    expect(used!.playerId).toBeUndefined();

    // And nothing identifying is anywhere in the body.
    const serialised = JSON.stringify(body);
    expect(serialised).not.toContain('usr_abc123');
    expect(serialised).not.toContain('wrench_7');
    expect(serialised).not.toContain('mob_42');

    expect(instance.getHealth().sentEvents).toBe(3);
    expect(instance.getHealth().failedBatches).toBe(0);
  });

  it('a non-2xx is a failure, not a swallowed warning', async () => {
    const storage = installMemoryStorage();
    storage.setItem(CONSENT_KEY, 'true');

    const { gateway, service } = await loadAnalyticsModules();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(500, { error: 'nope' }));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const instance = new gateway.AnalyticsGateway();
    instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 60_000 });

    service.AnalyticsService.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });

    const result = await instance.flushNow();

    expect(result.sent).toBe(false);
    expect(result.attempted).toBe(true);
    expect(result.status).toBe(500);
    expect(result.error).toContain('500');

    const health = instance.getHealth();
    expect(health.failedBatches).toBe(1);
    expect(health.sentBatches).toBe(0);
    expect(health.sentEvents).toBe(0);
    expect(health.lastStatus).toBe(500);
    expect(health.lastError).toContain('500');

    // Loud. A telemetry endpoint that does not exist must not be silent.
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it('a network failure is a failure too', async () => {
    const storage = installMemoryStorage();
    storage.setItem(CONSENT_KEY, 'true');

    const { gateway, service } = await loadAnalyticsModules();
    const fetchMock = vi.fn().mockRejectedValue(new Error('network offline'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const instance = new gateway.AnalyticsGateway();
    instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 60_000 });

    service.AnalyticsService.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });

    const result = await instance.flushNow();

    expect(result.sent).toBe(false);
    expect(result.attempted).toBe(true);
    expect(result.error).toContain('network offline');
    expect(instance.getHealth().failedBatches).toBe(1);
    expect(instance.getHealth().sentBatches).toBe(0);
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it('the batch matches the shape the server accepts', async () => {
    const storage = installMemoryStorage();
    storage.setItem(CONSENT_KEY, 'true');

    const { gateway, service } = await loadAnalyticsModules();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));

    const instance = new gateway.AnalyticsGateway();
    instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 60_000 });

    service.AnalyticsService.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });

    await instance.flushNow();

    // The server's ingest validates exactly these four things and answers
    // 400 with a reason for anything else. A client-side rename would turn
    // every flush into a refusal, so the shape is pinned here as well.
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as {
      schemaVersion: unknown;
      sessionId: unknown;
      sentAt: unknown;
      events: unknown;
    };

    expect(body.schemaVersion).toBe(1);
    expect(typeof body.sessionId).toBe('string');
    expect((body.sessionId as string).length).toBeGreaterThan(0);
    expect(Number.isFinite(body.sentAt)).toBe(true);
    expect(Array.isArray(body.events)).toBe(true);
    for (const event of body.events as unknown[]) {
      expect(typeof event).toBe('object');
      expect(event).not.toBeNull();
      expect(Array.isArray(event)).toBe(false);
    }
  });

  it('a 204 with no body is a SUCCESS — that is what the server answers', async () => {
    const storage = installMemoryStorage();
    storage.setItem(CONSENT_KEY, 'true');

    const { gateway, service } = await loadAnalyticsModules();
    // The server's ingest answers a batch it accepted with 204 and no body:
    // no content-type, nothing to parse. A client that demands JSON here
    // would report every accepted batch as a failure.
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));

    const instance = new gateway.AnalyticsGateway();
    instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 60_000 });

    service.AnalyticsService.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });

    const result = await instance.flushNow();

    expect(result.sent).toBe(true);
    expect(result.status).toBe(204);
    expect(instance.getHealth().sentBatches).toBe(1);
    expect(instance.getHealth().failedBatches).toBe(0);
    expect(instance.getHealth().lastError).toBeNull();
  });

  it('keeps the batch when the send fails, and sends it on the next attempt', async () => {
    const storage = installMemoryStorage();
    storage.setItem(CONSENT_KEY, 'true');

    const { gateway, service } = await loadAnalyticsModules();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(503))
      .mockResolvedValueOnce(jsonResponse(200));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const instance = new gateway.AnalyticsGateway();
    instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 60_000 });

    service.AnalyticsService.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });

    const first = await instance.flushNow();
    expect(first.sent).toBe(false);

    const second = await instance.flushNow();
    expect(second.sent).toBe(true);

    // The failed batch was not lost and not duplicated: two attempts, the
    // second carrying the same event.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body)) as {
      events: Array<{ name: string }>;
    };
    expect(secondBody.events.map((event) => event.name).sort()).toEqual([
      'enemy_spawned',
      'session_start',
    ]);
    expect(instance.getHealth().sentEvents).toBe(2);

    errorSpy.mockRestore();
  });

  it('a 200 that is not JSON is a failure — the dev server answers unknown paths with index.html', async () => {
    const storage = installMemoryStorage();
    storage.setItem(CONSENT_KEY, 'true');

    const { gateway, service } = await loadAnalyticsModules();
    const fetchMock = vi.fn().mockResolvedValue(htmlResponse(200));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const instance = new gateway.AnalyticsGateway();
    instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 60_000 });

    service.AnalyticsService.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });

    const result = await instance.flushNow();

    expect(result.sent).toBe(false);
    expect(result.error).toContain('non-JSON');
    expect(instance.getHealth().failedBatches).toBe(1);
    expect(instance.getHealth().sentBatches).toBe(0);

    errorSpy.mockRestore();
  });

  it('the flush timer only runs while the consent is in force', async () => {
    vi.useFakeTimers();
    try {
      const storage = installMemoryStorage();
      storage.setItem(CONSENT_KEY, 'true');

      const { consent, gateway, service } = await loadAnalyticsModules();
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse());

      const instance = new gateway.AnalyticsGateway();
      instance.start({ fetchImpl: fetchMock as unknown as typeof fetch, flushIntervalMs: 1_000 });

      service.AnalyticsService.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });

      await vi.advanceTimersByTimeAsync(1_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Revoke: the timer must stop, and a tick must not send anything.
      consent.setAnalyticsConsent(false);
      service.AnalyticsService.track('enemy_spawned', { entityId: 'mob_43', type: 'stalker' });

      await vi.advanceTimersByTimeAsync(5_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      instance.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
