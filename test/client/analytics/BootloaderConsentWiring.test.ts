// @vitest-environment happy-dom
//
// The consent gate is the whole point of the analytics feature, and it is
// proven HERE, on the real boot path: the real consent control from
// `bootloader.menu.ts` (the production entry; `bootloader.ts` was deleted in
// the 2026-12-12 consolidation), the real consent owner, the real gateway,
// outbound.
//
// The environment is happy-dom because the consent control is a DOM control
// and the bootloader's UI is built with `document.createElement`.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import { installMemoryStorage } from './analyticsTestHarness';

const BOOTLOADER_PATH = resolve(__dirname, '../../../client/src/bootloader.menu.ts');

function readBootloaderSource(): string {
  return readFileSync(BOOTLOADER_PATH, 'utf8');
}

interface BootedAnalytics {
  createAnalyticsConsentControl: () => HTMLElement;
  startAnalyticsGateway: () => void;
  flushAnalyticsNow: () => Promise<{ sent: boolean; skipped: string | null; eventCount: number }>;
  getAnalyticsOutboundHealth: () => { consent: string; sentEvents: number; sentBatches: number; started: boolean };
  track: (name: string, data: Record<string, unknown>) => void;
  eventsLength: () => number;
}

/**
 * Load a FRESH set of the boot path's modules.
 *
 * The consent state and the gateway are module singletons on purpose, so
 * every case gets its own by resetting the module registry first — and the
 * bootloader is imported DYNAMICALLY so it picks up the same fresh consent
 * module the case drives.
 */
async function bootAnalytics(): Promise<BootedAnalytics> {
  vi.resetModules();

  const bootloader = await import('../../../client/src/bootloader.menu');
  const gateway = await import('@engine/4-runtime/analytics/AnalyticsGateway');
  const service = await import('@engine/2-systems/gameplay/systems/AnalyticsService');

  return {
    createAnalyticsConsentControl: bootloader.createAnalyticsConsentControl,
    startAnalyticsGateway: gateway.startAnalyticsGateway,
    flushAnalyticsNow: gateway.flushAnalyticsNow,
    getAnalyticsOutboundHealth: gateway.getAnalyticsOutboundHealth,
    track: (name, data) => {
      service.AnalyticsService.track(name as never, data as never);
    },
    eventsLength: () => service.AnalyticsService.generateReport().events.length,
  };
}

function consentCheckbox(container: HTMLElement): HTMLInputElement {
  const checkbox = container.querySelector('input[type="checkbox"]');
  expect(checkbox).not.toBeNull();
  return checkbox as HTMLInputElement;
}

describe('the boot path — the consent gate is real before any byte leaves', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    installMemoryStorage();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends NOTHING before the player opts in, and the opt-in is what starts it', async () => {
    const booted = await bootAnalytics();
    vi.useFakeTimers();

    // The boot UI builds the consent control — the real one, from the real
    // bootloader. Nothing has been consented to yet.
    const control = booted.createAnalyticsConsentControl();
    document.body.appendChild(control);
    const checkbox = consentCheckbox(control);
    expect(checkbox.checked).toBe(false);

    // The boot path starts the transport once the runtime is up.
    booted.startAnalyticsGateway();

    // A gameplay event happens, exactly as it would in a live match.
    booted.track('item_used', { playerId: 'usr_abc123', itemId: 'wrench_7', type: 'tool' });

    // A minute of wall clock, and not one byte has left the client.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(booted.getAnalyticsOutboundHealth().sentBatches).toBe(0);
    expect(booted.getAnalyticsOutboundHealth().sentEvents).toBe(0);

    // The player opts in. This is the switch: the same gateway, the same
    // event, and the only difference is the consent.
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));

    expect(booted.getAnalyticsOutboundHealth().consent).toBe('granted');

    booted.track('item_used', { playerId: 'usr_abc123', itemId: 'wrench_7', type: 'tool' });

    await vi.advanceTimersByTimeAsync(30_000);

    // Now the transport runs.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/diagnostics/analytics');

    // And what leaves carries no identifier.
    const body = JSON.parse(String(init.body)) as {
      schemaVersion: number;
      sessionId: string;
      sentAt: number;
      events: Array<{ name: string; data: Record<string, unknown> }>;
    };
    expect(body.schemaVersion).toBe(1);
    expect(typeof body.sessionId).toBe('string');
    expect(body.sessionId.length).toBeGreaterThan(0);
    expect(Number.isFinite(body.sentAt)).toBe(true);
    const used = body.events.find((event) => event.name === 'item_used');
    expect(used).toBeDefined();
    expect(used!.data).toEqual({ type: 'tool' });
    expect(String(init.body)).not.toContain('usr_abc123');
    expect(String(init.body)).not.toContain('wrench_7');
  });

  it('honours a consent the player gave in a previous session', async () => {
    const storage = installMemoryStorage();
    storage.setItem('engine_analytics_optin', 'true');

    const booted = await bootAnalytics();
    vi.useFakeTimers();

    const control = booted.createAnalyticsConsentControl();
    document.body.appendChild(control);

    // The checkbox shows what the player chose last time.
    expect(consentCheckbox(control).checked).toBe(true);

    booted.startAnalyticsGateway();
    booted.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });

    await vi.advanceTimersByTimeAsync(30_000);

    // The stored consent is what started the traffic.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(booted.getAnalyticsOutboundHealth().consent).toBe('granted');
  });

  it('a revocation stops the traffic again', async () => {
    const booted = await bootAnalytics();
    vi.useFakeTimers();

    const control = booted.createAnalyticsConsentControl();
    document.body.appendChild(control);
    const checkbox = consentCheckbox(control);

    booted.startAnalyticsGateway();

    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    booted.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The player withdraws the consent.
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change'));
    booted.track('enemy_spawned', { entityId: 'mob_43', type: 'stalker' });
    await vi.advanceTimersByTimeAsync(60_000);

    // Nothing more left the client.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('the GATE refuses a flush after the consent is withdrawn, on the boot path', async () => {
    const booted = await bootAnalytics();
    vi.useFakeTimers();

    const control = booted.createAnalyticsConsentControl();
    document.body.appendChild(control);
    const checkbox = consentCheckbox(control);

    booted.startAnalyticsGateway();

    // The player opts in, plays for a couple of seconds, and changes their
    // mind before the first flush. A batch is PENDING in the service.
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    booted.track('enemy_spawned', { entityId: 'mob_42', type: 'stalker' });
    expect(booted.eventsLength()).toBeGreaterThan(0);

    // The player withdraws the consent. The timer stops with it, but the
    // TIMER IS NOT THE GATE: the batch is still pending, and a flush that
    // happened anyway would put it on the wire.
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change'));

    const result = await booted.flushAnalyticsNow();

    // Asserted on the OUTBOUND: not one byte left the client.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.sent).toBe(false);
    expect(result.skipped).toBe('no-consent');
  });

  it('the boot path really calls the gateway start, and calls it AFTER the runtime is up', () => {
    const source = readBootloaderSource();

    // The scan has to have matched something: a guard that reads an empty
    // region passes on any input, including the defect it exists to catch.
    // On the menu-first boot the "runtime is up" point is the minimal-kernel
    // bootstrap (the extended runtime lazy-loads on Play, long after the
    // gateway must be armed behind consent).
    const startIndex = source.indexOf('startAnalyticsGateway(');
    const runtimeIndex = source.indexOf('await bootstrapMinimalRuntime(canvas);');
    expect(startIndex).toBeGreaterThan(-1);
    expect(runtimeIndex).toBeGreaterThan(-1);

    // The transport needs the engine's clock for the session id, so it must
    // start after the runtime is up — not before it.
    expect(startIndex).toBeGreaterThan(runtimeIndex);
  });
});
