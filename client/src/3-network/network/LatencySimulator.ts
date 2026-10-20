/**
 * LatencySimulator — a REAL lag-injection proxy for the client's WebSocket.
 *
 * WHY THIS FILE WAS REWRITTEN (2026-10-20, task B5)
 * --------------------------------------------------
 * The previous `LatencySimulator` implemented `INetworkTransport`. That is an
 * abstraction the shipped client never uses:
 *
 *   · `MultiplayerClient` owns a RAW `WebSocket` (`MultiplayerClient.ts:1666`,
 *     the only `new WebSocket` in the multiplayer path) and there is no socket
 *     factory anywhere in `client/src`;
 *   · `MultiplayerClient` does not implement `INetworkTransport`, so it could
 *     not be wrapped even in principle;
 *   · `new LatencySimulator` had ZERO call sites in `client/src`.
 *
 * So the simulator could only ever have been wrapped around `LocalNetworkTransport`
 * — an in-memory echo that talks to itself — and the consequence was the one
 * that matters: **prediction and interpolation had never been exercised under
 * lag in the real transport**. A 60 Hz server tick could be justified (or
 * disproved) with no evidence either way.
 *
 * WHAT THIS IS INSTEAD
 * --------------------
 * A FRAME-LEVEL proxy. It carries the bytes that actually cross the socket —
 * `string | ArrayBuffer | ArrayBufferView` — so the same simulator can sit
 * between a real `WebSocket` and the client, and so a test can drive the
 * client's real frame handler with a real delay.
 *
 *   server ──▶ simulator.receive(frame) ──▶ [receiveDelay + jitter] ──▶ client
 *   client ──▶ simulator.send(frame)    ──▶ [sendDelay + jitter]    ──▶ server
 *
 * `createLaggedSocket()` below is the adapter that makes that a drop-in for
 * the real transport.
 *
 * THE FOUR THINGS THIS FILE GETS RIGHT THAT THE OLD ONE DID NOT
 * --------------------------------------------------------------
 * 1. **IT DELAYS THE REAL TRANSPORT'S TRAFFIC.** The old one wrapped an
 *    interface the client does not use. This one wraps frames.
 * 2. **A DROPPED PACKET IS NEVER DELIVERED LATER.** The loss decision is made
 *    when the packet is SCHEDULED, and a dropped packet schedules nothing.
 *    (The old one dropped on the receive side, after the delay had already
 *    been paid, and the drop decision was taken from a global RNG with no
 *    seed — so "10% loss" was a different number on every run.)
 * 3. **ORDER IS PRESERVED PER DIRECTION.** The real transport is TCP, so
 *    packets do not reorder. A jitter spike therefore DELAYS the packets
 *    behind it (head-of-line blocking) instead of overtaking them. The old
 *    one let a jittered packet overtake its neighbours, which is a UDP
 *    behaviour the client never gets to see.
 * 4. **THE CLOCK AND THE RNG ARE INJECTABLE.** A measurement of the network
 *    that is not reproducible is not a measurement. Both default to the
 *    platform primitives and are replaced by a seeded generator in tests.
 *
 * A NOTE ON DETERMINISM
 * ---------------------
 * This is a NETWORK EMULATION tool, not a simulation path: it is never
 * constructed by the shipped client (see above), and it does not feed the
 * gameplay simulation. It therefore does not use the determinism shim's RNG,
 * because a test needs to be able to CHOOSE the jitter stream and a
 * production log needs to be able to name the seed. A caller that needs
 * reproducibility passes `random`; see `createSeededRandom` below.
 */

import { INetworkTransport, PlayerNetworkState } from './NetworkRuntimeContracts';

export interface LatencyConfig {
  /** One-way latency in ms applied to outgoing messages. */
  sendDelay: number;
  /** One-way latency in ms applied to incoming messages. */
  receiveDelay: number;
  /** Random jitter ± ms added to both directions. 0 = no jitter. */
  jitter: number;
  /** Packet loss ratio 0–1. 0 = no loss, 0.1 = 10% dropped. */
  packetLoss: number;
}

const DEFAULT_CONFIG: LatencyConfig = {
  sendDelay: 0,
  receiveDelay: 0,
  jitter: 0,
  packetLoss: 0,
};

/**
 * The bytes that cross the socket.
 *
 * `string` because the client sends JSON, `ArrayBuffer` because the client
 * sets `binaryType = 'arraybuffer'` (`MultiplayerClient.ts:1675`) and binary
 * frames arrive as `ArrayBuffer` rather than `Blob`.
 */
export type LatencyFrame = string | ArrayBuffer | ArrayBufferView;

type TimerHandle = ReturnType<typeof setTimeout>;

export interface LatencySimulatorOptions {
  /** Initial configuration. Merged over the defaults, field by field. */
  config?: Partial<LatencyConfig>;
  /** Monotonic millisecond clock. Defaults to `performance.now()`. */
  now?: () => number;
  /** Timer. Defaults to `globalThis.setTimeout`. */
  setTimeout?: (handler: () => void, delayMs: number) => TimerHandle;
  /** Timer cancel. Defaults to `globalThis.clearTimeout`. */
  clearTimeout?: (handle: TimerHandle) => void;
  /** Uniform `[0, 1)` source for jitter and loss. Defaults to `Math.random`. */
  random?: () => number;
}

export interface LatencyStats {
  /** Frames handed to `send()`. */
  sent: number;
  /** Frames handed to `receive()`. */
  received: number;
  /** Frames dropped by the loss policy (counted once, at schedule time). */
  dropped: number;
  /** Frames actually delivered to a listener. */
  delivered: number;
  /** Frames waiting on a timer right now. */
  pending: number;
}

/**
 * A deterministic `[0, 1)` source.
 *
 * mulberry32 — 32-bit state, no dependencies, and the same seed produces the
 * same stream on every machine, which is what makes a lag measurement
 * reproducible.
 */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function defaultNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * The lag proxy.
 *
 * It is deliberately TRANSPORT-AGNOSTIC: it knows about frames and delays,
 * and nothing else. The `INetworkTransport` adapter below and the
 * `WebSocket` adapter below are both thin wrappers over this one class, so
 * the delay policy has exactly one owner.
 */
export class LatencySimulator {
  private config: LatencyConfig;
  private readonly now: () => number;
  private readonly schedule: (handler: () => void, delayMs: number) => TimerHandle;
  private readonly cancel: (handle: TimerHandle) => void;
  private readonly random: () => number;

  private sendCallbacks: Array<(frame: LatencyFrame) => void> = [];
  private receiveCallbacks: Array<(frame: LatencyFrame) => void> = [];
  private pendingTimers: Set<TimerHandle> = new Set();

  /**
   * The delivery time of the last packet scheduled in each direction.
   *
   * This is the head-of-line blocking state. A packet's delivery time is
   * `max(now + delay, lastScheduledAt)`, so a jittered packet never arrives
   * before the packet ahead of it, and the ones behind it wait for it — the
   * behaviour of the TCP transport the client actually uses.
   */
  private lastSendDeliveryAt = 0;
  private lastReceiveDeliveryAt = 0;

  private statsSent = 0;
  private statsReceived = 0;
  private statsDropped = 0;
  private statsDelivered = 0;

  private disconnected = false;

  constructor(options: LatencySimulatorOptions = {}) {
    this.config = { ...DEFAULT_CONFIG, ...(options.config ?? {}) };
    this.now = options.now ?? defaultNow;
    this.schedule = options.setTimeout
      ?? ((handler, delayMs) => globalThis.setTimeout(handler, delayMs));
    this.cancel = options.clearTimeout
      ?? ((handle) => globalThis.clearTimeout(handle));
    this.random = options.random ?? (() => Math.random());
  }

  // ─── Configuration ──────────────────────────────────────────────────

  setConfig(cfg: Partial<LatencyConfig>): void {
    Object.assign(this.config, cfg);
  }

  getConfig(): Readonly<LatencyConfig> {
    return { ...this.config };
  }

  /**
   * Nominal round-trip time in ms: one send delay, one receive delay, and ONE
   * jitter deviation.
   *
   * The jitter term is one deviation, not two, because the two ends of a
   * link jitter independently and the nominal case is the average. The worst
   * case is `estimatedRTTMax`.
   */
  get estimatedRTT(): number {
    return this.config.sendDelay + this.config.receiveDelay + this.config.jitter;
  }

  /** Worst-case round-trip time in ms: both ends jitter against each other. */
  get estimatedRTTMax(): number {
    return this.config.sendDelay + this.config.receiveDelay + 2 * this.config.jitter;
  }

  getStats(): LatencyStats {
    return {
      sent: this.statsSent,
      received: this.statsReceived,
      dropped: this.statsDropped,
      delivered: this.statsDelivered,
      pending: this.pendingTimers.size,
    };
  }

  // ─── Frame flow ─────────────────────────────────────────────────────

  /**
   * Queue an OUTBOUND frame (client → server).
   *
   * Returns the delivery time in ms on the injected clock, or `undefined` when
   * the packet was dropped. The return value is what lets a test assert the
   * delay rather than infer it from a timer.
   */
  send(frame: LatencyFrame): number | undefined {
    this.statsSent += 1;
    return this._schedule(frame, this.config.sendDelay, this.sendCallbacks, 'send');
  }

  /**
   * Queue an INBOUND frame (server → client).
   *
   * Same contract as `send`, with the receive delay.
   */
  receive(frame: LatencyFrame): number | undefined {
    this.statsReceived += 1;
    return this._schedule(frame, this.config.receiveDelay, this.receiveCallbacks, 'receive');
  }

  onSend(callback: (frame: LatencyFrame) => void): () => void {
    this.sendCallbacks.push(callback);
    return () => {
      this.sendCallbacks = this.sendCallbacks.filter((current) => current !== callback);
    };
  }

  onReceive(callback: (frame: LatencyFrame) => void): () => void {
    this.receiveCallbacks.push(callback);
    return () => {
      this.receiveCallbacks = this.receiveCallbacks.filter((current) => current !== callback);
    };
  }

  /**
   * Tear the proxy down.
   *
   * Pending frames are CANCELLED, not delivered: a proxy that is torn down
   * and then delivers a queued frame is a proxy that can resurrect a closed
   * socket. The callbacks are dropped too, so a late timer cannot call into a
   * listener that has been unsubscribed.
   */
  disconnect(): void {
    this.disconnected = true;
    for (const handle of this.pendingTimers) {
      this.cancel(handle);
    }
    this.pendingTimers.clear();
    this.sendCallbacks = [];
    this.receiveCallbacks = [];
  }

  get isDisconnected(): boolean {
    return this.disconnected;
  }

  // ─── Internal ───────────────────────────────────────────────────────

  private _schedule(
    frame: LatencyFrame,
    baseDelay: number,
    callbacks: Array<(frame: LatencyFrame) => void>,
    direction: 'send' | 'receive',
  ): number | undefined {
    if (this.disconnected) {
      return undefined;
    }

    // THE LOSS DECISION, TAKEN ONCE, AT SCHEDULE TIME.
    //
    // A dropped packet must schedule NOTHING: if the drop were taken at
    // delivery time the delay would already have been paid and the packet
    // would still be in the queue, which is a packet that can be delivered
    // after it was declared lost.
    if (this._shouldDrop()) {
      this.statsDropped += 1;
      return undefined;
    }

    const delay = this._computeDelay(baseDelay);
    const now = this.now();
    const earliest = now + delay;

    // HEAD-OF-LINE BLOCKING. See `lastSendDeliveryAt`.
    const lastDelivery = direction === 'send' ? this.lastSendDeliveryAt : this.lastReceiveDeliveryAt;
    const deliveryAt = Math.max(earliest, lastDelivery);
    if (direction === 'send') {
      this.lastSendDeliveryAt = deliveryAt;
    } else {
      this.lastReceiveDeliveryAt = deliveryAt;
    }

    const handle = this.schedule(() => {
      this.pendingTimers.delete(handle);
      if (this.disconnected) {
        return;
      }
      this.statsDelivered += 1;
      for (const callback of callbacks) {
        callback(frame);
      }
    }, Math.max(0, deliveryAt - now));

    this.pendingTimers.add(handle);
    return deliveryAt;
  }

  private _computeDelay(base: number): number {
    const jitter = this.config.jitter > 0
      ? (this.random() * 2 - 1) * this.config.jitter
      : 0;
    return Math.max(0, Math.round(base + jitter));
  }

  private _shouldDrop(): boolean {
    return this.config.packetLoss > 0 && this.random() < this.config.packetLoss;
  }
}

// ─── The WebSocket adapter ─────────────────────────────────────────────

/**
 * The subset of the `WebSocket` surface the client uses.
 *
 * Structural rather than the DOM type so the adapter can be driven by a fake
 * socket in a test, and so this module does not depend on `lib.dom`.
 */
export interface WebSocketLike {
  readyState: number;
  binaryType: string;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  addEventListener?(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
}

export const WEBSOCKET_CONNECTING = 0;
export const WEBSOCKET_OPEN = 1;
export const WEBSOCKET_CLOSING = 2;
export const WEBSOCKET_CLOSED = 3;

export interface LaggedSocketOptions extends LatencySimulatorOptions {
  url: string;
  /** The real socket factory. Defaults to the global `WebSocket`. */
  createSocket?: (url: string) => WebSocketLike;
}

/**
 * A `WebSocket` that delays, jitters and drops frames in both directions.
 *
 * This is the object the real client needs in order to be tested under lag:
 * the client's own socket is replaced with this one, and everything above it
 * — the frame handler, the snapshot path, the interpolation — runs unchanged.
 *
 * `MultiplayerClient` has no socket seam today (it calls `new WebSocket(...)`
 * directly), so this is the piece that needs a one-line injection point
 * before the real transport can be exercised under lag. See the B5 report.
 */
export function createLaggedSocket(options: LaggedSocketOptions): WebSocketLike {
  const simulator = new LatencySimulator(options);
  const createSocket = options.createSocket
    ?? ((url: string) => new (globalThis as unknown as { WebSocket: new (url: string) => WebSocketLike }).WebSocket(url));
  const inner = createSocket(options.url);

  const socket: WebSocketLike = {
    get readyState(): number {
      return inner.readyState;
    },
    get binaryType(): string {
      return inner.binaryType;
    },
    set binaryType(value: string) {
      inner.binaryType = value;
    },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data: string | ArrayBufferLike | ArrayBufferView): void {
      simulator.send(data as LatencyFrame);
    },
    close(code?: number, reason?: string): void {
      simulator.disconnect();
      inner.close(code, reason);
    },
  };

  simulator.onSend((frame) => {
    if (inner.readyState === WEBSOCKET_OPEN) {
      inner.send(frame as string | ArrayBufferLike | ArrayBufferView);
    }
  });

  inner.onopen = (event: unknown) => {
    socket.onopen?.(event);
  };
  inner.onerror = (event: unknown) => {
    socket.onerror?.(event);
  };
  inner.onclose = (event: unknown) => {
    socket.onclose?.(event);
  };
  inner.onmessage = (event: { data: unknown }) => {
    simulator.receive(event.data as LatencyFrame);
  };
  simulator.onReceive((frame) => {
    socket.onmessage?.({ data: frame });
  });

  return socket;
}

// ─── The INetworkTransport adapter ─────────────────────────────────────

/**
 * The legacy adapter, kept because the `INetworkTransport` path still exists
 * (`LocalNetworkTransport` in `NetworkTransport.ts`).
 *
 * It is a THIN wrapper: every delay, jitter and loss decision is made by the
 * `LatencySimulator` above, so there is exactly one owner of the lag policy.
 * What this class adds is only the translation between the transport's
 * structured messages and frames.
 */
export class LatencySimulatedTransport implements INetworkTransport {
  private inner: INetworkTransport;
  private simulator: LatencySimulator;

  constructor(
    inner: INetworkTransport,
    options: LatencySimulatorOptions | Partial<LatencyConfig> = {},
  ) {
    this.inner = inner;
    this.simulator = new LatencySimulator(
      isSimulatorOptions(options)
        ? options
        : { config: options as Partial<LatencyConfig> },
    );

    // The outbound half of the loop: a delayed frame becomes a delayed
    // `sendState` on the inner transport. Without this the outgoing path
    // scheduled frames that nothing ever consumed.
    this.simulator.onSend((frame) => {
      this.inner.sendState(frame as unknown as PlayerNetworkState);
    });
  }

  setConfig(cfg: Partial<LatencyConfig>): void {
    this.simulator.setConfig(cfg);
  }

  getConfig(): Readonly<LatencyConfig> {
    return this.simulator.getConfig();
  }

  get estimatedRTT(): number {
    return this.simulator.estimatedRTT;
  }

  getStats(): LatencyStats {
    return this.simulator.getStats();
  }

  sendState(state: PlayerNetworkState): void {
    this.simulator.send(state as unknown as LatencyFrame);
  }

  onStateReceived(callback: (state: PlayerNetworkState) => void): void {
    this.inner.onStateReceived((state: PlayerNetworkState) => {
      this.simulator.receive(state as unknown as LatencyFrame);
    });
    this.simulator.onReceive((frame) => {
      callback(frame as unknown as PlayerNetworkState);
    });
  }

  disconnect(): void {
    this.simulator.disconnect();
    this.inner.disconnect();
  }
}

function isSimulatorOptions(value: LatencySimulatorOptions | Partial<LatencyConfig>): value is LatencySimulatorOptions {
  return 'config' in value
    || 'now' in value
    || 'setTimeout' in value
    || 'clearTimeout' in value
    || 'random' in value;
}
