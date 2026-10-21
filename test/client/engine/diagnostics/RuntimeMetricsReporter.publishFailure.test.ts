/**
 * A publish that fails used to be invisible.
 *
 * `RuntimeMetricsReporter.publish()` awaited a `fetch` inside
 * `try { } catch { /* best-effort *\/ }` and never read the response STATUS,
 * so a 404 (no route), a 500 (the server said no) and a success all looked
 * exactly the same. The sample simply never arrived and nothing said so.
 *
 * These cases pin the opposite: a non-2xx is a failure that is counted, that
 * carries the status, and that is logged. The reporter still does not throw —
 * a broken metrics endpoint must not take the game down — but it can no
 * longer fail quietly.
 *
 * `node` environment on purpose: the reporter only touches the DOM behind a
 * `typeof document !== 'undefined'` guard, so no browser is needed and the
 * file does not pay the happy-dom setup.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RuntimeMetricsReporter } from '../../../../client/src/4-runtime/diagnostics/debug/RuntimeMetricsReporter';

function buildReporter(): RuntimeMetricsReporter {
  return new RuntimeMetricsReporter({
    getBaseUrl: () => 'https://metrics.example.com',
    getSessionId: () => 'session-publish',
    getMetrics: () => ({
      worldObjectCount: 4,
      visibleRenderables: 2,
      snapshotPayloadBytes: 512,
      snapshotBytesPerSnapshot: 128,
      replicationUpdatesPerTick: 1,
      actorReplicationCount: 1,
    }),
    isEnabled: () => true,
    intervalSeconds: 1,
  });
}

describe('RuntimeMetricsReporter — a failed publish is visible', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  it('a non-2xx is a failure, not a success', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const reporter = buildReporter();
    reporter.update(1.2);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const health = reporter.getPublishHealth();
    expect(health.attempts).toBe(1);
    expect(health.failed).toBe(1);
    expect(health.succeeded).toBe(0);
    expect(health.lastStatus).toBe(500);
    expect(health.lastError).toContain('500');
    expect(health.lastPublishedAt).toBeNull();

    // Loud: a sample that never arrived is a fact somebody has to be told.
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it('a 404 (no route) is a failure too', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const reporter = buildReporter();
    reporter.update(1.2);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(reporter.getPublishHealth().failed).toBe(1);
    expect(reporter.getPublishHealth().lastStatus).toBe(404);

    errorSpy.mockRestore();
  });

  it('a rejected fetch is recorded, and the reporter survives it', async () => {
    fetchMock.mockRejectedValue(new Error('network offline'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const reporter = buildReporter();
    expect(() => reporter.update(1.2)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const health = reporter.getPublishHealth();
    expect(health.failed).toBe(1);
    expect(health.succeeded).toBe(0);
    expect(health.lastError).toContain('network offline');
    // The sample itself is still available locally.
    expect(reporter.getLastSample()).not.toBeNull();

    errorSpy.mockRestore();
  });

  it('a success is recorded as a success', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });

    const reporter = buildReporter();
    reporter.update(1.2);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const health = reporter.getPublishHealth();
    expect(health.succeeded).toBe(1);
    expect(health.failed).toBe(0);
    expect(health.lastError).toBeNull();
    expect(health.lastPublishedAt).not.toBeNull();
  });
});
