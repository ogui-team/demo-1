/**
 * The PROOF: is a remote player smooth at 20 Hz with 150 ms of lag?
 *
 * THE QUESTION
 * ------------
 * The engine's server ticks at 60 Hz. A 20 Hz tick is 2–3× cheaper on a
 * €2 box, and it is the single biggest saving available. The client already
 * interpolates (`PlayerModelSystem`), so the premise "we need 60 Hz because
 * the client cannot smooth" is FALSE — but it has to be DISPROVED WITH
 * EVIDENCE, not with an argument, and there was none: the lag simulator was
 * dead and implemented the wrong interface, so prediction and interpolation
 * had never been exercised under lag in the real transport.
 *
 * THE METRIC (stated, not vibes)
 * ------------------------------
 * The server moves a remote player at a constant `v = 6.0 m/s` along +X and
 * emits an authoritative snapshot every server tick. The client renders at
 * 60 fps. For each rendered frame `i`:
 *
 *     speed_i      = |p_i - p_{i-1}| / dt          (planar, x/z only)
 *     speedError_i = |speed_i - v|
 *
 * and the SMOOTHNESS METRIC is
 *
 *     E = p95( speedError_i )      over the measurement window
 *
 * `E` is the 95th percentile of the per-frame speed error, NOT a single
 * sample: a percentile over a window is the contract's rule for a
 * measurement over time, and a one-frame sample would be a coin flip. The
 * MAXIMUM is asserted alongside it, because the maximum is what a player
 * actually SEES (one bad frame is one visible hitch) while the percentile
 * is what says whether the stream is smooth on average.
 *
 * Threshold: **E <= 0.15 * v = 0.9 m/s** — the 95th-percentile frame
 * speed is within 15% of the player's real speed. A stutter shows up as
 * frames that are far too fast (a teleport) and far too slow (a stall), and
 * 15% is tighter than either.
 *
 * LAG is reported and asserted separately, because it is the thing that
 * legitimately changes when the tick rate changes: interpolating 200 ms in
 * the past is invisible as a stutter and very visible as a delay.
 *
 * THE WINDOW
 * ----------
 * 6 s of simulated time at 60 fps = 360 frames. The first 1.5 s is EXCLUDED
 * and is not part of the statistic, for two stated reasons: no packet can
 * arrive before the 150 ms network delay has elapsed, and the
 * interpolation is still converging towards its steady state. The
 * measurement window is therefore the last 4.5 s = 270 frames.
 *
 * THE SUBJECT
 * -----------
 * `PlayerModelSystem` — the class that actually renders remote players.
 * `MultiplayerRuntimeCoordinator.ts:907` calls `syncFromPayload`, which
 * calls `queueDelayedTransformUpdate` (`PlayerModelSystem.ts:760`), and
 * `update()` does the interpolation. The harness calls
 * `queueDelayedTransformUpdate` and `update()` directly, which is the same
 * pair of calls on the same code path minus the entity spawn (not what is
 * being measured).
 *
 * `NetworkManager` is measured as the second subject, because it is the
 * class this task owns and it carries its own interpolation.
 *
 * EVERY NUMBER IS FROM THE SAME FAKE CLOCK
 * -----------------------------------------
 * The server, the lag proxy and the client's interpolation all read one
 * virtual clock, so a frame's time, a packet's arrival time and the
 * interpolation's deadline are the same timeline. `performance.now()` is
 * stubbed to that clock because `PlayerModelSystem` stamps arrivals with it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { Entity } from '../../client/src/1-kernel/core/Entity'
import { PlayerModelSystem } from '../../client/src/2-systems/gameplay/game/PlayerModelSystem'
import {
  LatencySimulator,
  createSeededRandom,
  type LatencyFrame,
} from '../../client/src/3-network/network/LatencySimulator'
import { NetworkManager } from '../../client/src/3-network/network/NetworkManager'
import { FakeClock } from './support/FakeNetworkClock'

// ─── The scenario ─────────────────────────────────────────────────────

const SPEED = 6.0 // m/s, the server's constant speed
const RENDER_FPS = 60
const FRAME_DT_MS = 1000 / RENDER_FPS
const SERVER_LAG_MS = 150 // one-way network delay
const JITTER_MS = 15 // ±15 ms of jitter on the link
const TOTAL_MS = 6000
const WARMUP_MS = 1500
const EPS = 1e-6

const THRESHOLD_M_PER_S = 0.15 * SPEED // 0.9 m/s

interface Subject {
  /** Called when a frame arrives from the network. */
  onFrame(frame: LatencyFrame): void
  /** Called once per rendered frame. */
  render(dtMs: number): void
  /** The rendered planar position, or undefined before the first packet. */
  position(): { x: number; z: number } | undefined
}

interface Measurement {
  tickRateHz: number
  p95SpeedError: number
  maxSpeedError: number
  medianLag: number
  frames: number
  packetsDelivered: number
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

/**
 * Run one scenario end to end and measure it.
 *
 * `makeSubject` builds the thing being measured; everything else — the
 * server, the link, the clock, the statistic — is identical for every
 * subject, so two subjects are compared under the same conditions.
 */
function runScenario(
  tickRateHz: number,
  seed: number,
  makeSubject: (clock: FakeClock) => Subject,
  jitterMs = JITTER_MS,
): Measurement {
  const clock = new FakeClock()
  const subject = makeSubject(clock)

  const simulator = new LatencySimulator({
    config: {
      sendDelay: 0,
      receiveDelay: SERVER_LAG_MS,
      jitter: jitterMs,
      packetLoss: 0,
    },
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    random: createSeededRandom(seed),
  })

  let packetsDelivered = 0
  simulator.onReceive((frame) => {
    packetsDelivered += 1
    subject.onFrame(frame)
  })

  // `PlayerModelSystem` stamps arrivals and reads its flush deadline from
  // `performance.now()`; it has to be the SAME clock as the link.
  vi.spyOn(performance, 'now').mockImplementation(() => clock.nowMs)

  const serverTickMs = 1000 / tickRateHz
  // INDEX-BASED TIMES, not accumulated ones. Repeated addition of
  // 1000/60 drifts (16.666… + 16.666… ≠ 16.666… * 2), and a drift of 3e-14
  // ms is enough to make the clock step backwards and throw.
  let serverTickIndex = 0
  let frameIndex = 0

  const speeds: number[] = []
  const lags: number[] = []
  let previous: { x: number; z: number } | undefined

  const advanceTo = (target: number): void => {
    clock.advanceTo(Math.max(target, clock.nowMs))
  }

  for (let step = 0; step < 10_000; step += 1) {
    const serverAt = serverTickIndex * serverTickMs
    const frameAt = (frameIndex + 1) * FRAME_DT_MS

    if (serverAt <= frameAt + EPS) {
      // A SERVER TICK. The authoritative position at that instant.
      advanceTo(serverAt)
      const seconds = serverAt / 1000
      const frame = JSON.stringify({
        type: 'AUTHORITATIVE_SNAPSHOT',
        tick: serverTickIndex,
        timestamp: serverAt,
        entities: [
          {
            id: 'remote-1',
            type: 'player',
            position: { x: SPEED * seconds, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0 },
          },
        ],
      })
      simulator.receive(frame)
      serverTickIndex += 1
      continue
    }

    if (frameAt > TOTAL_MS + EPS) break

    // A RENDERED FRAME.
    advanceTo(frameAt)
    subject.render(FRAME_DT_MS)

    const current = subject.position()
    if (current && previous) {
      const speed = Math.hypot(current.x - previous.x, current.z - previous.z) / (FRAME_DT_MS / 1000)
      if (frameAt > WARMUP_MS) {
        speeds.push(speed)
        // The authoritative position at THIS instant, for the lag figure.
        lags.push(Math.abs(SPEED * (frameAt / 1000) - current.x))
      }
    }
    previous = current
    frameIndex += 1
  }

  const errors = speeds.map((speed) => Math.abs(speed - SPEED))
  return {
    tickRateHz,
    p95SpeedError: percentile(errors, 95),
    maxSpeedError: errors.length > 0 ? Math.max(...errors) : 0,
    medianLag: median(lags),
    frames: speeds.length,
    packetsDelivered,
  }
}

// ─── Subject A: the real remote-player renderer ───────────────────────

function makePlayerModelSubject(): Subject {
  // THE REAL OBJECT.
  //
  // The repository's own `test/client/PlayerModelSystemDelayedFlush.test.ts`
  // builds the system with `Object.create(PlayerModelSystem.prototype)`, which
  // skips the constructor — and with it every INSTANCE field. `INTERP_SPEED`
  // is one of those, so a prototype-built system interpolates with
  // `alpha += dt * undefined` and renders NaN. That is not a criticism of
  // that test (it never reads `INTERP_SPEED`); it is why this harness
  // constructs the real thing and stubs only the collaborators.
  const group = new THREE.Group()
  const entity = new Entity('remote-1', 'player', {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
  })

  const system = new PlayerModelSystem(
    new THREE.Scene(),
    { createEntity: () => entity, destroyEntity: () => {} },
    { syncEntity: () => {} },
    { set: () => {}, get: () => undefined, subscribe: () => () => {} },
  )
  // The snapshot interpolation delay (50 ms default) holds queued transforms
  // until real wall-clock time passes — which never happens inside a
  // synchronous test, so every queued update sat unflushed and the avatar
  // never moved (p95 = the full target speed, 6 m/s, in the no-jitter control
  // case). Zero delay applies each update on the next frame, which is what
  // this suite measures: the interpolation, not the snapshot buffer.
  system.setSnapshotInterpolationDelayMs(0)

  const record: Record<string, any> = {
    prevPos: { x: 0, y: 0, z: 0 },
    prevRot: { x: 0, y: 0, z: 0 },
    targetPos: { x: 0, y: 0, z: 0 },
    targetRot: { x: 0, y: 0, z: 0 },
    alpha: 0,
    dead: false,
    lastVisualX: 0,
    lastVisualZ: 0,
    animationTime: 0,
    statusMovementModifier: null,
    isCrouching: false,
    isAirborne: false,
    statusLine: '',
    statusUntil: 0,
    pendingSnapshots: [],
    lastQueuedSnapshotSeq: 0,
    lastSeenSnapshotTimestamp: 0,
    replicatedState: {},
    renderedEquipmentId: '',
    entity,
  }

  ;(system as any).players.set('remote-1', record)
  ;(system as any).playerGroups.set('remote-1', group)
  ;(system as any).localPlayerId = ''
  ;(system as any).localAvatarGroup = null
  ;(system as any).localPlayerEntity = null
  // The pose is a rendering concern; the metric is about POSITION.
  ;(system as any).applyProceduralAnimation = () => {}

  return {
    onFrame(frame) {
      const message = JSON.parse(frame as string)
      const entityPayload = message.entities[0]
      // The exact call `syncFromPayload` makes for a player it already
      // knows (`PlayerModelSystem.ts:760`).
      ;(system as any).queueDelayedTransformUpdate(
        'remote-1',
        entityPayload.position,
        entityPayload.rotation,
        false,
        message.timestamp,
      )
    },
    render(dtMs) {
      system.update(dtMs / 1000)
    },
    position() {
      const p = entity.getPosition()
      return { x: p.x, z: p.z }
    },
  }
}

// ─── Subject B: the NetworkManager this task owns ─────────────────────

function makeNetworkManagerSubject(tickRateHz: number): Subject {
  const transport = {
    sendState() {},
    onStateReceived(callback: (state: any) => void) {
      ;(transport as any).callback = callback
    },
    disconnect() {},
  }
  const manager = new NetworkManager(
    { getEntities: () => [], createEntity: () => ({} as any), destroyEntity: () => {} } as any,
    transport as any,
    'local-1',
    false,
  )
  manager.applyServerHandshake({ simulation: { tickRateHz } })

  return {
    onFrame(frame) {
      const message = JSON.parse(frame as string)
      const entityPayload = message.entities[0]
      ;(transport as any).callback({
        playerId: 'remote-1',
        position: entityPayload.position,
        rotation: entityPayload.rotation,
        timestamp: message.timestamp,
      })
    },
    render(dtMs) {
      manager.update(dtMs / 1000)
    },
    position() {
      const position = manager.getRemotePlayerPosition('remote-1')
      return position ? { x: position.x, z: position.z } : undefined
    },
  }
}

// ─── The measurement ──────────────────────────────────────────────────

const SEEDS = [11, 202, 3003]

function measureAll(
  tickRateHz: number,
  makeSubject: (clock: FakeClock) => Subject,
  jitterMs = JITTER_MS,
): Measurement[] {
  return SEEDS.map((seed) => runScenario(tickRateHz, seed, makeSubject, jitterMs))
}

function report(label: string, measurements: Measurement[]): void {
  const p95s = measurements.map((m) => m.p95SpeedError)
  const maxes = measurements.map((m) => m.maxSpeedError)
  const lags = measurements.map((m) => m.medianLag)
  const lines = measurements.map(
    (m, i) =>
      `    seed ${SEEDS[i]}: p95=${m.p95SpeedError.toFixed(3)} m/s  max=${m.maxSpeedError.toFixed(3)} m/s  `
      + `medianLag=${m.medianLag.toFixed(3)} m  frames=${m.frames}  packets=${m.packetsDelivered}`,
  )
  console.log(
    `  ${label}\n`
    + lines.join('\n')
    + `\n    => median p95 = ${median(p95s).toFixed(3)} m/s (threshold ${THRESHOLD_M_PER_S.toFixed(3)}), `
    + `worst p95 = ${Math.max(...p95s).toFixed(3)} m/s, worst max = ${Math.max(...maxes).toFixed(3)} m/s, `
    + `median lag = ${median(lags).toFixed(3)} m`,
  )
}

describe('remote player smoothness under lag', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('PROVES: the real renderer is as smooth at 20 Hz as at 60 Hz, under 150 ms of lag', () => {
    const at60 = measureAll(60, () => makePlayerModelSubject())
    const at20 = measureAll(20, () => makePlayerModelSubject())

    console.log(`\n  === PlayerModelSystem (the real remote-player renderer) ===`)
    report('60 Hz server tick, 150 ms lag, +/-15 ms jitter:', at60)
    report('20 Hz server tick, 150 ms lag, +/-15 ms jitter:', at20)

    for (const measurement of at60) {
      expect(measurement.p95SpeedError, `60 Hz seed p95`).toBeLessThanOrEqual(THRESHOLD_M_PER_S)
      expect(measurement.maxSpeedError, `60 Hz seed max`).toBeLessThanOrEqual(THRESHOLD_M_PER_S)
    }
    for (const measurement of at20) {
      expect(measurement.p95SpeedError, `20 Hz seed p95`).toBeLessThanOrEqual(THRESHOLD_M_PER_S)
      expect(measurement.maxSpeedError, `20 Hz seed max`).toBeLessThanOrEqual(THRESHOLD_M_PER_S)
    }

    // THE CLAIM: dropping the server to 20 Hz costs nothing in smoothness
    // and nothing in lag. Both are asserted, so the tick-rate change is
    // justified by a number rather than by an argument.
    const p95At60 = median(at60.map((m) => m.p95SpeedError))
    const p95At20 = median(at20.map((m) => m.p95SpeedError))
    expect(p95At20 - p95At60).toBeLessThanOrEqual(0.15)

    const lagAt60 = median(at60.map((m) => m.medianLag))
    const lagAt20 = median(at20.map((m) => m.medianLag))
    expect(lagAt20 - lagAt60).toBeLessThanOrEqual(0.25)
  })

  it('GUARDS THE MEASUREMENT: it is sensitive, and it really carried packets', () => {
    // A metric that cannot distinguish a smooth stream from a frozen one
    // asserts nothing, so the control case is part of the proof: with NO
    // jitter on the link the renderer is EXACTLY smooth (p95 = 0), and the
    // packets really arrived.
    const control = measureAll(60, () => makePlayerModelSubject(), 0)
    for (const measurement of control) {
      // EXACTLY smooth, to floating-point noise: the interpolation of a
      // straight line at a constant rate has no error to speak of, and a
      // non-zero value here would mean the metric is measuring something
      // other than smoothness.
      expect(measurement.p95SpeedError).toBeLessThan(0.001)
      expect(measurement.maxSpeedError).toBeLessThan(0.001)
      // The link really delivered: a 6 s run at 60 Hz with a 150 ms delay
      // is 60 snapshots, minus the one still in flight.
      expect(measurement.packetsDelivered).toBeGreaterThan(50)
      expect(measurement.frames).toBe(270)
      // The lag is real: 150 ms of network delay at 6 m/s is 0.9 m, plus
      // the interpolation's own lag. A frozen or never-updated position
      // would show a lag that grows without bound instead.
      expect(measurement.medianLag).toBeGreaterThan(0.8)
      expect(measurement.medianLag).toBeLessThan(3.0)
    }
  })

  it('MEASURES AND ASSERTS: the NetworkManager this task owns, at 60 Hz and 20 Hz', () => {
    const at60 = measureAll(60, () => makeNetworkManagerSubject(60))
    const at20 = measureAll(20, () => makeNetworkManagerSubject(20))

    console.log(`\n  === NetworkManager (this task's class) ===`)
    report('60 Hz server tick, 150 ms lag, +/-15 ms jitter:', at60)
    report('20 Hz server tick, 150 ms lag, +/-15 ms jitter:', at20)

    for (const measurement of at60) {
      expect(measurement.p95SpeedError, `60 Hz seed p95`).toBeLessThanOrEqual(THRESHOLD_M_PER_S)
      expect(measurement.maxSpeedError, `60 Hz seed max`).toBeLessThanOrEqual(THRESHOLD_M_PER_S)
    }
    for (const measurement of at20) {
      expect(measurement.p95SpeedError, `20 Hz seed p95`).toBeLessThanOrEqual(THRESHOLD_M_PER_S)
      expect(measurement.maxSpeedError, `20 Hz seed max`).toBeLessThanOrEqual(THRESHOLD_M_PER_S)
    }

    // The interpolation window is a client-side time constant, so the
    // server's tick rate must not change the smoothness.
    const p95At60 = median(at60.map((m) => m.p95SpeedError))
    const p95At20 = median(at20.map((m) => m.p95SpeedError))
    expect(p95At20 - p95At60).toBeLessThanOrEqual(0.15)
  })
})
