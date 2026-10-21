/**
 * The lag proxy — the thing that was DEAD.
 *
 * WHAT WAS BROKEN
 * ---------------
 * The old `LatencySimulator` implemented `INetworkTransport`, an abstraction
 * the shipped client never uses (`MultiplayerClient` owns a raw `WebSocket`,
 * `MultiplayerClient.ts:1666`, and does not implement `INetworkTransport`),
 * and it had ZERO call sites in `client/src`. So prediction and interpolation
 * had never been exercised under lag in the real transport, and a claim about
 * "20 Hz is smooth enough" had no evidence behind it either way.
 *
 * WHAT IS TESTED HERE
 * -------------------
 * The four properties the repair has to hold, each of which the old
 * implementation did NOT hold:
 *
 *   1. it delays FRAMES — the bytes that actually cross the socket;
 *   2. a dropped packet is never delivered, and the drop is decided ONCE;
 *   3. order is preserved per direction (the real transport is TCP);
 *   4. the clock and the RNG are injectable, so a lag measurement is
 *      reproducible.
 *
 * The timing is driven by an INJECTED clock rather than by wall time. A test
 * that waits 150 ms of real time to prove a 150 ms delay is slow, and one
 * that uses `vi.advanceTimersByTime` on a module that calls the global
 * `setTimeout` directly is testing the timer as much as the code.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  LatencySimulator,
  LatencySimulatedTransport,
  createLaggedSocket,
  createSeededRandom,
  WEBSOCKET_OPEN,
  type LatencyFrame,
  type WebSocketLike,
} from '../../client/src/3-network/network/LatencySimulator'

/**
 * A virtual clock with a timer queue.
 *
 * `advance()` runs the timers in TIME ORDER, and timers scheduled at the
 * same instant fire in the order they were scheduled — which is what a
 * browser's timer queue does, and what the head-of-line-blocking property
 * depends on.
 */
class FakeClock {
  nowMs = 0
  private timers = new Map<number, { at: number; fn: () => void }>()
  private nextId = 1

  readonly now = (): number => this.nowMs

  readonly setTimeout = (fn: () => void, delayMs: number): any => {
    const id = this.nextId++
    this.timers.set(id, { at: this.nowMs + Math.max(0, delayMs), fn })
    return id
  }

  readonly clearTimeout = (id: any): void => {
    this.timers.delete(id)
  }

  advance(ms: number): void {
    const target = this.nowMs + ms
    for (;;) {
      let bestId = -1
      let bestAt = Number.POSITIVE_INFINITY
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && timer.at < bestAt) {
          bestAt = timer.at
          bestId = id
        }
      }
      if (bestId < 0) break
      const timer = this.timers.get(bestId)!
      this.timers.delete(bestId)
      this.nowMs = timer.at
      timer.fn()
    }
    this.nowMs = target
  }
}

function makeSimulator(clock: FakeClock, config: Record<string, number>, seed = 1) {
  return new LatencySimulator({
    config,
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    random: createSeededRandom(seed),
  })
}

describe('LatencySimulator — frame level', () => {
  it('delays an outbound frame by the send delay and an inbound frame by the receive delay', () => {
    const clock = new FakeClock()
    const simulator = makeSimulator(clock, { sendDelay: 40, receiveDelay: 150 })

    const sent: LatencyFrame[] = []
    const received: LatencyFrame[] = []
    simulator.onSend((frame) => sent.push(frame))
    simulator.onReceive((frame) => received.push(frame))

    simulator.send('outbound')
    simulator.receive('inbound')

    // Nothing has been delivered yet: the delays have not elapsed.
    expect(sent).toEqual([])
    expect(received).toEqual([])

    clock.advance(39)
    expect(sent).toEqual([])
    expect(received).toEqual([])

    clock.advance(1)
    expect(sent).toEqual(['outbound'])
    expect(received).toEqual([])

    clock.advance(110)
    expect(received).toEqual(['inbound'])
  })

  it('reports the delivery time so a test can assert the delay instead of inferring it', () => {
    const clock = new FakeClock()
    const simulator = makeSimulator(clock, { sendDelay: 40, receiveDelay: 150 })

    const sentAt = simulator.send('outbound')
    const receivedAt = simulator.receive('inbound')

    expect(sentAt).toBe(40)
    expect(receivedAt).toBe(150)
  })

  it('keeps the jitter inside ±jitter', () => {
    const clock = new FakeClock()
    const simulator = makeSimulator(clock, { sendDelay: 100, receiveDelay: 0, jitter: 20 })

    for (let i = 0; i < 200; i += 1) {
      const deliveryAt = simulator.send(`frame-${i}`)
      expect(deliveryAt).toBeGreaterThanOrEqual(100 - 20)
      expect(deliveryAt).toBeLessThanOrEqual(100 + 20)
    }
  })

  it('drops a packet exactly once and never delivers it afterwards', () => {
    const clock = new FakeClock()
    const simulator = makeSimulator(clock, { sendDelay: 10, receiveDelay: 10, packetLoss: 1 })

    const sent: LatencyFrame[] = []
    const received: LatencyFrame[] = []
    simulator.onSend((frame) => sent.push(frame))
    simulator.onReceive((frame) => received.push(frame))

    expect(simulator.send('outbound')).toBeUndefined()
    expect(simulator.receive('inbound')).toBeUndefined()

    clock.advance(1_000)

    // THE ASSERTION THAT MATTERS: a dropped packet is not delivered LATE.
    expect(sent).toEqual([])
    expect(received).toEqual([])

    const stats = simulator.getStats()
    expect(stats.dropped).toBe(2)
    expect(stats.delivered).toBe(0)
    expect(stats.pending).toBe(0)
  })

  it('preserves order per direction: a jittered packet holds up the ones behind it', () => {
    const clock = new FakeClock()
    // The FIRST packet gets the WORST jitter (+20 ms) and the second the
    // best (-20 ms). Without head-of-line blocking the second is delivered
    // FIRST — a UDP behaviour the client never gets to see, because the
    // transport it uses is TCP.
    let call = 0
    const simulator = new LatencySimulator({
      config: { sendDelay: 10, receiveDelay: 0, jitter: 20, packetLoss: 0 },
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      random: () => {
        call += 1
        return call === 1 ? 1 : 0
      },
    })

    const sent: LatencyFrame[] = []
    simulator.onSend((frame) => sent.push(frame))

    simulator.send('first')
    simulator.send('second')
    simulator.send('third')

    clock.advance(1_000)

    // Order, not just membership.
    expect(sent).toEqual(['first', 'second', 'third'])
  })

  it('delivers nothing after disconnect, and cancels what was pending', () => {
    const clock = new FakeClock()
    const simulator = makeSimulator(clock, { sendDelay: 100, receiveDelay: 100 })

    const sent: LatencyFrame[] = []
    simulator.onSend((frame) => sent.push(frame))

    simulator.send('outbound')
    expect(simulator.getStats().pending).toBe(1)

    simulator.disconnect()
    clock.advance(1_000)

    expect(sent).toEqual([])
    expect(simulator.getStats().pending).toBe(0)
    expect(simulator.isDisconnected).toBe(true)
  })

  it('accepts a configuration change after construction', () => {
    const clock = new FakeClock()
    const simulator = makeSimulator(clock, { sendDelay: 0, receiveDelay: 0, jitter: 0, packetLoss: 0 })

    simulator.setConfig({ sendDelay: 25 })
    expect(simulator.getConfig().sendDelay).toBe(25)
    expect(simulator.estimatedRTT).toBe(25)
    expect(simulator.estimatedRTTMax).toBe(25)
  })

  it('exposes a nominal and a worst-case round trip', () => {
    const clock = new FakeClock()
    const simulator = makeSimulator(clock, { sendDelay: 50, receiveDelay: 50, jitter: 10 })

    expect(simulator.estimatedRTT).toBe(110)
    expect(simulator.estimatedRTTMax).toBe(120)
  })
})

describe('LatencySimulatedTransport — the legacy INetworkTransport adapter', () => {
  class FakeTransport {
    public states: any[] = []
    private callback: ((state: any) => void) | null = null

    sendState(state: any): void {
      this.states.push(state)
    }

    onStateReceived(callback: (state: any) => void): void {
      this.callback = callback
    }

    disconnect(): void {
      this.states = []
      this.callback = null
    }

    triggerState(state: any): void {
      this.callback?.(state)
    }
  }

  /** A complete `PlayerNetworkState` — the adapter's payload type. */
  function state(playerId: string) {
    return {
      playerId,
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      timestamp: 0,
    }
  }

  it('delays outgoing state sends and incoming state with the configured latency', () => {
    const clock = new FakeClock()
    const transport = new FakeTransport()
    const latency = new LatencySimulatedTransport(transport, {
      config: { sendDelay: 10, receiveDelay: 15, jitter: 0, packetLoss: 0 },
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      random: createSeededRandom(7),
    })

    const callback = vi.fn()
    latency.onStateReceived(callback)
    latency.sendState(state('p1'))

    expect(transport.states).toEqual([])
    clock.advance(10)
    expect(transport.states).toEqual([state('p1')])

    transport.triggerState(state('p2'))
    expect(callback).not.toHaveBeenCalled()
    clock.advance(15)
    expect(callback).toHaveBeenCalledWith(state('p2'))
  })

  it('drops packets based on the packet loss setting', () => {
    const clock = new FakeClock()
    const transport = new FakeTransport()
    const latency = new LatencySimulatedTransport(transport, {
      config: { sendDelay: 0, receiveDelay: 0, jitter: 0, packetLoss: 1 },
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      random: createSeededRandom(3),
    })

    const callback = vi.fn()
    latency.onStateReceived(callback)
    latency.sendState(state('p3'))
    transport.triggerState(state('p4'))
    clock.advance(100)

    expect(transport.states).toEqual([])
    expect(callback).not.toHaveBeenCalled()
    expect(latency.getStats().dropped).toBe(2)
  })
})

describe('createLaggedSocket — the real-transport adapter', () => {
  function fakeSocket() {
    const socket: WebSocketLike & { sent: string[] } = {
      readyState: WEBSOCKET_OPEN,
      binaryType: 'arraybuffer',
      sent: [],
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send(data: any) {
        ;(socket as any).sent.push(data)
      },
      close() {
        socket.readyState = 3
      },
    }
    return socket
  }

  it('delays traffic in BOTH directions through the real socket surface', () => {
    const clock = new FakeClock()
    const inner = fakeSocket()
    const socket = createLaggedSocket({
      url: 'ws://localhost:9999',
      config: { sendDelay: 20, receiveDelay: 150 },
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      random: createSeededRandom(11),
      createSocket: () => inner,
    })

    const received: unknown[] = []
    socket.onmessage = (event) => received.push(event.data)

    socket.send('client-frame')
    inner.onmessage?.({ data: 'server-frame' })

    clock.advance(19)
    expect(inner.sent).toEqual([])
    expect(received).toEqual([])

    clock.advance(1)
    expect(inner.sent).toEqual(['client-frame'])
    expect(received).toEqual([])

    clock.advance(149)
    expect(received).toEqual(['server-frame'])
  })

  it('does not deliver a queued frame after the socket is closed', () => {
    const clock = new FakeClock()
    const inner = fakeSocket()
    const socket = createLaggedSocket({
      url: 'ws://localhost:9999',
      config: { sendDelay: 0, receiveDelay: 150 },
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      random: createSeededRandom(11),
      createSocket: () => inner,
    })

    const received: unknown[] = []
    socket.onmessage = (event) => received.push(event.data)
    inner.onmessage?.({ data: 'server-frame' })

    socket.close()
    clock.advance(1_000)

    expect(received).toEqual([])
  })
})
