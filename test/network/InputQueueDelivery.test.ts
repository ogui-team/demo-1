/**
 * THE INPUT REPLAY BUFFER, AND WHERE AN OUTBOUND INPUT ACTUALLY GOES.
 *
 * WHAT THIS EXISTS FOR
 * --------------------
 * The playtest of 2026-10-21 reported, from the Aurelia hub:
 *
 *     [NetworkSyncSystem] Input queue overflow, dropped old input
 *     {playerId: 'guest_…', droppedSeq: 1522, queueLen: 120, maxBuffered: 120, …}
 *     [NetworkSyncSystem] Remote command sink not ready, sending via networkManager instead
 *     {playerId: 'guest_…', seq: 1642, pendingQueued: 120, authorityMode: 'remote', …}
 *
 * Two symptoms, one cause, and the cause is a question about WHERE an input
 * goes:
 *
 *   · `queueLen: 120, maxBuffered: 120` — the replay buffer was full and the
 *     OLDEST entry was being dropped, over and over. The oldest entry of a
 *     movement stream is the rising edge of a jump, so every drop was a jump
 *     that never happened.
 *   · "sending via networkManager instead" — the fallback the client took
 *     when its command sink was "not ready". In remote authority that
 *     fallback is NOT a delivery: `NetworkManager.sendInputCommand` talks to
 *     a `LocalNetworkTransport` — a loopback inside this client — and the
 *     loopback's handler only feeds `authoritativeInputQueue` when
 *     `authorityMode === 'local'`. In remote mode the command was accepted,
 *     scheduled, and dropped on the floor.
 *
 * So the inputs went nowhere AND were queued for a replay that could never
 * come, because the replay buffer's only consumer is the server's
 * acknowledgement. A full buffer was the SYMPTOM; inputs going nowhere was
 * the DISEASE.
 *
 * THE THREE CASES HERE
 * --------------------
 *   1. LOCAL authority — the client IS the authority. The loopback is the
 *      delivery and the local simulation consumes it. Nothing will ever
 *      acknowledge it, so the replay buffer must stay EMPTY.
 *   2. REMOTE authority with no server — there is nothing to carry the
 *      command and nothing to acknowledge it. The command must be HELD, not
 *      dropped and not queued.
 *   3. REMOTE authority with a server — the command sink is the delivery, the
 *      server acknowledges in a snapshot, and the replay buffer drains. This
 *      is the multiplayer case, and it must not regress.
 *
 * And the overflow must be OBSERVABLE: a counter, because a console line at
 * twenty lines a second has scrolled off the screen by the time anybody
 * reads it.
 *
 * WHAT IS EXERCISED
 * -----------------
 * The REAL `NetworkSyncSystem`. The only stub is the `networkManager`
 * adapter — and the stub models the loopback faithfully: `sendInputCommand`
 * hands the command to the callback the system registered, exactly as
 * `LocalNetworkTransport.sendInput` does. The system is the thing under
 * test, and the assertions are about what IT decided to do.
 */

import { describe, expect, it, vi } from 'vitest'
import { Entity } from '../../client/src/1-kernel/core/Entity'
import { NetworkSyncSystem } from '../../client/src/3-network/network/NetworkSyncSystem'
import { ReplicationSystem } from '../../client/src/3-network/network/ReplicationSystem'
import type { InputDeliveryCounters } from '../../client/src/3-network/network/InputDelivery'
import { INPUT_OVERFLOW_LOG_INTERVAL } from '../../client/src/3-network/network/InputDelivery'
import type { NetworkInputCommand, NetworkSnapshot } from '../../client/src/3-network/network/NetworkRuntimeContracts'

const LOCAL_PLAYER_ID = 'guest_iHtF2SV9x8_r_HDRCmwg-A'
const NETWORK_ENTITY_ID = 'net-local-1'
/** `tickRate(60) × historySeconds(1) × 2` — the replay buffer's ceiling. */
const MAX_BUFFERED_INPUTS = 120
/** Far more than the buffer can hold, so an unfixed client overflows. */
const INPUT_COUNT = 400

interface Harness {
  system: NetworkSyncSystem
  /** Commands that reached the command sink — the delivery to the authority. */
  sinkCommands: NetworkInputCommand[]
  /** Commands handed to the loopback transport. */
  loopbackCommands: NetworkInputCommand[]
  counters(): InputDeliveryCounters
  bufferedCount(): number
  queueInputs(count: number): void
  applyAck(sequence: number): void
}

function makeNetworkManagerStub(localPlayerId: string, state: { loopbackCommands: NetworkInputCommand[] }) {
  let sequence = 0
  return {
    onInputCommand: (handler: (command: NetworkInputCommand) => void) => {
      // The loopback's delivery. `LocalNetworkTransport.sendInput` schedules
      // this callback; the ordering does not matter here, so it is
      // synchronous. THE POINT IS THAT IT IS THE LOOPBACK: it never reaches
      // a server.
      ;(state as any).loopbackHandler = handler
      return () => {}
    },
    onSnapshot: () => () => {},
    onHitValidationResult: () => () => {},
    onHitValidationRequest: () => () => {},
    onAbilityRequest: () => () => {},
    onAbilityValidation: () => () => {},
    nextInputSequence: () => {
      sequence += 1
      return sequence
    },
    sendInputCommand: (command: NetworkInputCommand) => {
      state.loopbackCommands.push(command)
      const handler = (state as any).loopbackHandler
      if (typeof handler === 'function') handler(command)
    },
    sendAbilityRequest: () => {},
    sendHitValidationRequest: () => {},
    getLocalPlayerId: () => localPlayerId,
    sendSnapshot: () => {},
    sendHitValidationResult: () => {},
    sendAbilityValidation: () => {},
  }
}

function makeSpatialPartitionStub() {
  return {
    updateEntry: () => {},
    markUsed: () => {},
    getRelevantEntityIds: () => [],
  }
}

function makeHarness(options: {
  authorityMode: 'local' | 'remote'
  withSink: boolean
  playerInitReady?: boolean
  /**
   * How often the server acknowledges the input, in inputs.
   *
   * A real server acknowledges every input it processes, in the next
   * snapshot — that is what `pruneAcknowledgedInputs` drains the replay
   * buffer with. `0` means "the server never acknowledges anything", which is
   * the case where an overflow is GENUINE and must be reported.
   */
  ackEveryInputs?: number
}): Harness {
  const entity = new Entity('local-1', 'player', {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
  })
  entity.addComponent({ name: 'localPlayer', data: {} })

  const loopbackState = { loopbackCommands: [] as NetworkInputCommand[] }
  const sinkCommands: NetworkInputCommand[] = []

  const system = new NetworkSyncSystem({
    networkManager: makeNetworkManagerStub(LOCAL_PLAYER_ID, loopbackState) as any,
    entityManager: { getEntities: () => [entity] } as any,
    replicationSystem: new ReplicationSystem() as any,
    spatialPartition: makeSpatialPartitionStub() as any,
  })

  system.setAuthorityMode(options.authorityMode)
  if (options.withSink) {
    system.setCommandSink((command) => {
      sinkCommands.push(command)
    })
  }
  if (options.playerInitReady) {
    system.setPlayerInitReady(true)
  }
  system.bindLocalPlayer(LOCAL_PLAYER_ID, entity, {
    movementSpeed: 6,
    acceleration: 30,
    collisionRadius: 0.8,
    networkEntityId: NETWORK_ENTITY_ID,
  })

  const applyAck = (sequence: number): void => {
    const snapshot: NetworkSnapshot = {
      tick: 100,
      timestamp: 1_000,
      ackInputSeq: sequence,
      entities: [
        {
          entityId: NETWORK_ENTITY_ID,
          tick: 100,
          transform: {
            position: { x: 0, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0 },
          },
          replicated: { isPlayerControlled: true, health: 100, moveSpeed: 6 },
        },
      ],
    }
    system.applyAuthoritativeSnapshot(snapshot)
  }

  let lastSequence = 0

  return {
    system,
    sinkCommands,
    loopbackCommands: loopbackState.loopbackCommands,
    counters: () => system.getInputDeliveryCounters(),
    bufferedCount: () => system.getBufferedInputCount(),
    applyAck,
    queueInputs: (count: number) => {
      for (let index = 0; index < count; index += 1) {
        system.queueLocalInput({
          forward: true,
          // A jump on every other input: the rising edge is the thing the
          // overflow used to destroy.
          jump: index % 2 === 0,
          sprint: false,
          crouch: false,
          yaw: 0,
          pitch: 0,
        })
        lastSequence += 1
        const ackEvery = options.ackEveryInputs ?? 0
        if (ackEvery > 0 && lastSequence % ackEvery === 0) {
          applyAck(lastSequence)
        }
      }
    },
  }
}

describe('the input replay buffer', () => {
  it('does NOT overflow in LOCAL authority, and drops nothing', () => {
    // THE HUB'S LOCAL PLAYER.
    //
    // The client is the authority here, so the loopback is the delivery and
    // the local simulation consumes the command. NOTHING will ever
    // acknowledge it, which means the replay buffer — whose only consumer is
    // the server's acknowledgement — has no consumer at all. A buffer with no
    // consumer must stay empty.
    //
    // Before the fix this filled to 120 and dropped the other 280, and every
    // dropped entry was somebody's jump.
    const harness = makeHarness({ authorityMode: 'local', withSink: false })

    harness.queueInputs(INPUT_COUNT)

    expect(harness.counters().dropped).toBe(0)
    expect(harness.counters().overflowEvents).toBe(0)
    expect(harness.bufferedCount()).toBe(0)
  })

  it('delivers every local-authority input to the LOCAL AUTHORITY, not to a replay buffer', () => {
    const harness = makeHarness({ authorityMode: 'local', withSink: false })

    harness.queueInputs(INPUT_COUNT)

    // The loopback IS the delivery in local authority: every command went
    // there, and every one of them was accepted by the local simulation.
    expect(harness.loopbackCommands.length).toBe(INPUT_COUNT)
    expect(harness.counters().localAuthority).toBe(INPUT_COUNT)
    expect(harness.counters().delivered).toBe(0)
  })

  it('does NOT overflow in REMOTE authority when there is no server, and drops nothing', () => {
    // THE MULTIPLAYER CASE THAT MUST NOT REGRESS, in its degenerate form:
    // a remote authority with no command sink installed at all.
    //
    // There is nothing that can carry the command and nothing that could ever
    // acknowledge it. The old code queued it anyway, so the buffer filled and
    // the overflow dropped the oldest — the rising edge of a jump — while the
    // command itself went into a loopback that discards it.
    const harness = makeHarness({ authorityMode: 'remote', withSink: false })

    harness.queueInputs(INPUT_COUNT)

    expect(harness.counters().dropped).toBe(0)
    expect(harness.counters().overflowEvents).toBe(0)
    expect(harness.bufferedCount()).toBe(0)
  })

  it('HOLDS the input when there is no server, rather than dropping it', () => {
    const harness = makeHarness({ authorityMode: 'remote', withSink: false })

    harness.queueInputs(INPUT_COUNT)

    // HELD is not lost: the newest command wins and is delivered the moment
    // a path exists. The count is the observable half.
    expect(harness.counters().held).toBe(INPUT_COUNT)
    const diagnostics = harness.system.getDiagnostics()
    expect((diagnostics.heldInput as { seq: number } | null)?.seq).toBe(INPUT_COUNT)
  })

  it('does NOT send a remote-authority input into the loopback', () => {
    // THE FALLBACK THAT WAS A BLACK HOLE.
    //
    // `NetworkManager.sendInputCommand` reaches a `LocalNetworkTransport`,
    // and the handler behind it only feeds the local simulation. In remote
    // authority it is a road that goes nowhere, and it is NOT a fallback.
    const harness = makeHarness({ authorityMode: 'remote', withSink: false })

    harness.queueInputs(INPUT_COUNT)

    expect(harness.loopbackCommands.length).toBe(0)
  })

  it('delivers a HELD input as soon as a command sink appears', () => {
    const harness = makeHarness({ authorityMode: 'remote', withSink: false })

    harness.queueInputs(5)
    expect(harness.sinkCommands.length).toBe(0)

    harness.system.setCommandSink((command) => {
      harness.sinkCommands.push(command)
    })

    // The held command was NOT lost: it went out the moment there was
    // something to carry it.
    expect(harness.sinkCommands.length).toBe(1)
    expect(harness.sinkCommands[0].seq).toBe(5)
  })

  it('delivers every remote-authority input to the command sink, even when the init gate never opened', () => {
    // THE HUB'S ACTUAL BUG.
    //
    // `playerInitReady` is a CLIENT-LOCAL fact about the local player model
    // (entity, inventory, abilities, avatar). In a session where the server
    // owns the inventory the 'inventory' phase is never marked, so the gate
    // never opened — and the old code then diverted EVERY input into the
    // loopback, which discarded it in remote authority.
    //
    // The gate that matters belongs to the layer that can see the connection:
    // the server adds the player before it sends GAME_START, and
    // `MultiplayerClient.sendMovementCommand` refuses to send until the
    // socket is open and the game has started.
    const harness = makeHarness({ authorityMode: 'remote', withSink: true, ackEveryInputs: 1 })

    expect(harness.system.isPlayerInitReady()).toBe(false)
    harness.queueInputs(INPUT_COUNT)

    expect(harness.sinkCommands.length).toBe(INPUT_COUNT)
    expect(harness.loopbackCommands.length).toBe(0)
    // And with the server acknowledging, the replay buffer never fills.
    expect(harness.counters().dropped).toBe(0)
    expect(harness.bufferedCount()).toBe(0)
  })

  it('still delivers every remote-authority input when the init gate IS open', () => {
    // The multiplayer case, unchanged. A gate that opens must not change the
    // delivery path — it must not become a second, stricter gate.
    const harness = makeHarness({
      authorityMode: 'remote',
      withSink: true,
      playerInitReady: true,
      ackEveryInputs: 1,
    })

    harness.queueInputs(INPUT_COUNT)

    expect(harness.sinkCommands.length).toBe(INPUT_COUNT)
    expect(harness.loopbackCommands.length).toBe(0)
    expect(harness.counters().delivered).toBe(INPUT_COUNT)
  })

  it('DRAINS the replay buffer when the server acknowledges the input', () => {
    // THE CONSUMER, working.
    //
    // `pruneAcknowledgedInputs` is the only thing that ever removes an entry
    // from the replay buffer, and it runs when a snapshot acknowledges the
    // input. If the buffer does not drain here, it can only ever overflow.
    const harness = makeHarness({ authorityMode: 'remote', withSink: true })

    harness.queueInputs(10)
    expect(harness.bufferedCount()).toBe(10)

    harness.applyAck(10)

    expect(harness.bufferedCount()).toBe(0)
    expect(harness.counters().dropped).toBe(0)
  })

  it('reports an overflow as a COUNTER, not only as a console line', () => {
    // A GENUINE overflow: the command sink delivers, but the server never
    // acknowledges, so the replay buffer fills. That is the case the old
    // code reported with a `console.warn` per dropped input — twenty lines a
    // second, gone by the time anybody looked.
    //
    // The report is the COUNTER. The console line is a courtesy.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const harness = makeHarness({ authorityMode: 'remote', withSink: true })

      harness.queueInputs(INPUT_COUNT)

      const counters = harness.counters()
      expect(counters.dropped).toBe(INPUT_COUNT - MAX_BUFFERED_INPUTS)
      expect(counters.overflowEvents).toBeGreaterThan(0)

      // And it is in the diagnostics, so a probe can read it without
      // scraping a console.
      const diagnostics = harness.system.getDiagnostics()
      expect((diagnostics.inputDelivery as InputDeliveryCounters).dropped)
        .toBe(INPUT_COUNT - MAX_BUFFERED_INPUTS)
    } finally {
      warn.mockRestore()
    }
  })

  it('does not write one console line per dropped input', () => {
    // The line scrolls past; the counter does not. A report that is emitted
    // at the rate of the failure is not a report.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const harness = makeHarness({ authorityMode: 'remote', withSink: true })

      harness.queueInputs(INPUT_COUNT)

      const overflowLines = warn.mock.calls.filter((call) =>
        String(call[0]).includes('replay buffer overflow'),
      )
      // The first overflow, and then one per `INPUT_OVERFLOW_LOG_INTERVAL`
      // drops. Tied to the production constant, so changing the interval
      // without changing the test does not hide a regression.
      const maximumLines = 1 + Math.ceil(harness.counters().dropped / INPUT_OVERFLOW_LOG_INTERVAL)
      expect(overflowLines.length).toBeGreaterThan(0)
      expect(overflowLines.length).toBeLessThanOrEqual(maximumLines)
    } finally {
      warn.mockRestore()
    }
  })

  it('keeps the jump edges: nothing is dropped when the consumer works', () => {
    // The reason the overflow mattered. Every other input in this stream is a
    // jump, and a dropped input is a jump that never happened.
    const harness = makeHarness({ authorityMode: 'remote', withSink: true, ackEveryInputs: 1 })

    harness.queueInputs(INPUT_COUNT)

    expect(harness.counters().dropped).toBe(0)
    expect(harness.sinkCommands.length).toBe(INPUT_COUNT)
    const jumpEdges = harness.sinkCommands.filter((command) => command.input.jump === true)
    expect(jumpEdges.length).toBe(INPUT_COUNT / 2)
  })
})
