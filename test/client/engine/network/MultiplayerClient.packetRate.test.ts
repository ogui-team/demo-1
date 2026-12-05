// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * The NetGraph's `pkt/s` readout must be a real per-second rate.
 *
 * `getDebugStats()` used to report `this._incomingPacketTimes.length` from an
 * array that was pruned ONLY as a side effect of being read: nothing bounded it
 * between reads, so it grew by one entry per packet for the whole session, and
 * the number was whatever the caller's read cadence happened to leave behind
 * (`NetGraph.render` polls every frame while visible; the scorecard and the
 * Control Tower poll far less often, so the same session produced different
 * numbers at different surfaces).
 *
 * The window is now enforced on every arrival (`_recordPacketSample`), so the
 * value is the arrivals inside the trailing second at ANY instant — which is
 * what `pkt/s` means — and the buffers are bounded by the window instead of by
 * how often someone happens to ask.
 *
 * Mutation-checked: dropping the push-time prune fails "bounds the sample
 * window while nothing is reading" (three seconds of traffic leave 90 entries),
 * and dropping the window entirely fails "reports a rate, not a running total".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MultiplayerClient } from '../../../../client/src/3-network/network/MultiplayerClient';
import * as EnginePublicApi from '../../../../client/src/1-kernel/core/public-api';

class FakeWebSocket {
  static OPEN = 1;
  public readyState = FakeWebSocket.OPEN;
  public onopen: (() => void) | null = null;
  public onmessage: ((event: { data: string }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: ((event: unknown) => void) | null = null;
  public send = vi.fn();
  public close = vi.fn();
  constructor(public url: string) {}
}

const mockGameBusEmit = vi.fn();

describe('MultiplayerClient — packet rate is a sampled per-second rate', () => {
  let client: MultiplayerClient;

  const PACKETS_PER_SECOND = 30;
  const INTERVAL_MS = 33; // ≈30 Hz, the server's snapshot cadence
  const START_MS = 1_700_000_000_000;

  /** Deliver `seconds` of packets at a fixed cadence, without reading stats. */
  function deliverTraffic(seconds: number): void {
    for (let elapsed = 0; elapsed < seconds * 1000; elapsed += INTERVAL_MS) {
      vi.setSystemTime(START_MS + elapsed);
      // A type the switch does not handle, so the only effect under test is the
      // rate sample itself.
      (client as unknown as { _handleMessage(raw: string): void })._handleMessage(
        JSON.stringify({ type: 'NOT_A_HANDLED_MESSAGE_TYPE' }),
      );
    }
  }

  function incomingSamples(): number[] {
    return (client as unknown as { _incomingPacketTimes: number[] })._incomingPacketTimes;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START_MS);
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    globalThis.fetch = vi.fn();
    vi.spyOn(EnginePublicApi.gameBus, 'emit').mockImplementation(mockGameBusEmit);
    mockGameBusEmit.mockClear();
    client = new MultiplayerClient();
  });

  afterEach(() => {
    client.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).WebSocket;
    delete (globalThis as Record<string, unknown>).fetch;
  });

  it('bounds the sample window while nothing is reading', () => {
    deliverTraffic(3);
    vi.setSystemTime(START_MS + 3000);

    // Three seconds at 30 Hz is ~90 arrivals. The window is one second, so at
    // most ~31 of them may still be held — the old read-time-only prune left
    // all 90 in place until a consumer asked.
    expect(incomingSamples().length).toBeLessThanOrEqual(35);
    expect(incomingSamples().length).toBeGreaterThanOrEqual(25);
  });

  it('reports a rate, not a running total', () => {
    deliverTraffic(3);
    vi.setSystemTime(START_MS + 3000);

    const stats = client.getDebugStats();
    // ~30 packets in the trailing second. A cumulative count — or any window
    // wider than a second — reads ~90 here.
    expect(stats.packetsInPerSec).toBeGreaterThanOrEqual(25);
    expect(stats.packetsInPerSec).toBeLessThanOrEqual(35);
  });

  it('falls back to zero once traffic stops for longer than the window', () => {
    deliverTraffic(1);
    vi.setSystemTime(START_MS + 2500);

    expect(client.getDebugStats().packetsInPerSec).toBe(0);
  });

  it('does not depend on how often the consumer reads', () => {
    // A reader that samples every 250 ms must see the same rate as one that
    // samples once at the end. With the read-time prune the early reads used to
    // silently consume the window, so the two readers disagreed.
    //
    // Sampling starts after the first full second: the window is one second
    // wide, so the opening second is a ramp-up by definition and comparing
    // against it would assert that a rate exists before the data to have one.
    const samples: number[] = [];
    let delivered = 0;
    for (let elapsed = 0; elapsed < 3 * 1000; elapsed += INTERVAL_MS) {
      vi.setSystemTime(START_MS + elapsed);
      (client as unknown as { _handleMessage(raw: string): void })._handleMessage(
        JSON.stringify({ type: 'NOT_A_HANDLED_MESSAGE_TYPE' }),
      );
      delivered += 1;
      // One sample per eight packets (~264 ms). Keyed off the delivery count,
      // not off `elapsed`: 250 is not a multiple of the 33 ms cadence, so a
      // modulo on the clock never fires.
      if (delivered % 8 === 0) {
        samples.push(client.getDebugStats().packetsInPerSec);
      }
    }
    vi.setSystemTime(START_MS + 3000);
    const singleRead = client.getDebugStats().packetsInPerSec;

    expect(samples.length).toBeGreaterThan(4);
    // The first second is the window filling up, so only the later samples are
    // comparable to the steady-state read.
    const steady = samples.slice(-4);
    expect(Math.min(...steady)).toBeGreaterThanOrEqual(25);
    expect(Math.max(...steady)).toBeLessThanOrEqual(35);
    expect(singleRead).toBeGreaterThanOrEqual(25);
    expect(singleRead).toBeLessThanOrEqual(35);
  });

  it('counts outgoing packets over the same window', () => {
    const ws = new FakeWebSocket('wss://example.com') as unknown as {
      readyState: number;
      send: ReturnType<typeof vi.fn>;
    };
    (client as unknown as { ws: unknown }).ws = ws;

    for (let elapsed = 0; elapsed < 3 * 1000; elapsed += INTERVAL_MS) {
      vi.setSystemTime(START_MS + elapsed);
      (client as unknown as { _send(message: unknown): void })._send({ type: 'PING' });
    }
    vi.setSystemTime(START_MS + 3000);

    expect(client.getDebugStats().packetsOutPerSec).toBeGreaterThanOrEqual(25);
    expect(client.getDebugStats().packetsOutPerSec).toBeLessThanOrEqual(35);
  });
});
