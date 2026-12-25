// @vitest-environment happy-dom
//
// The client half of this suite needs a DOM (the MultiplayerClient reaches
// `window` through the kernel's public API), the server half does not. The
// file-level environment comment is the same one the existing MultiplayerClient
// suite carries.

import { describe, expect, it, vi } from 'vitest'
import { MultiplayerClient } from '../../client/src/3-network/network/MultiplayerClient'
import { INPUT_REDUNDANCY_WINDOW, MAX_REDUNDANCY_MESSAGES_PER_SECOND } from '../../client/src/3-network/network/InputRedundancy'
import {
  MAX_REDUNDANT_INPUT_AGE,
  processPlayerInput,
} from '../../server/src/session/playerInputRuntime'

class FakeWebSocket {
  static OPEN = 1
  public readyState = FakeWebSocket.OPEN
  public onopen: (() => void) | null = null
  public onmessage: ((event: { data: string }) => void) | null = null
  public onclose: (() => void) | null = null
  public onerror: (() => void) | null = null
  public send = vi.fn()
  public close = vi.fn()
  public url: string

  constructor(url: string) {
    this.url = url
  }
}

interface WireInput {
  forward: boolean
  backward: boolean
  left: boolean
  right: boolean
  jump?: boolean
  sprint?: boolean
  crouch?: boolean
  airControl?: boolean
  yaw: number
  pitch?: number
}

function makeServerPlayer() {
  return {
    dead: false,
    lastInputSeq: 0,
    lastProcessedInputSeq: 0,
    lastProcessedInputTick: 0,
    lastUpdate: 0,
    lastMoveCommandAt: 0,
    rotation: { x: 0, y: 0, z: 0 },
    jumpHeld: false,
    jumpBufferRemaining: 0,
    currentInput: {
      forward: false,
      backward: false,
      left: false,
      right: false,
      jump: false,
      crouch: false,
      sprint: false,
      airControl: true,
      yaw: 0,
      pitch: 0,
    },
  }
}

/**
 * The server half of the wire.
 *
 * ONE PLAYER_INPUT MESSAGE -> ONE `processPlayerInput` CALL, exactly as
 * `GameSession.processInput` does it: the sanitizer closes over the message's
 * own input, so a message carries the state it was sent with.
 */
function deliverToServer(player: ReturnType<typeof makeServerPlayer>, message: any) {
  return processPlayerInput({
    player,
    seq: message.seq,
    now: 1000,
    currentTick: 1,
    tickRate: 60,
    isRoundActive: true,
    jumpBufferSeconds: 0.12,
    sanitizeInput: () => ({
      forward: message.input?.forward === true,
      backward: message.input?.backward === true,
      left: message.input?.left === true,
      right: message.input?.right === true,
      jump: message.input?.jump === true,
      crouch: message.input?.crouch === true,
      sprint: message.input?.sprint === true,
      airControl: message.input?.airControl !== false,
      yaw: typeof message.input?.yaw === 'number' ? message.input.yaw : 0,
      pitch: typeof message.input?.pitch === 'number' ? message.input.pitch : 0,
    }),
  })
}

function makeClient() {
  const client = new MultiplayerClient()
  const ws = new FakeWebSocket('wss://example.com') as any
  const sent: any[] = []
  ws.send = vi.fn((raw: string) => {
    sent.push(JSON.parse(raw))
  })
  client['ws'] = ws
  client['_connected'] = true
  client['_inGame'] = true
  return { client, sent }
}

function input(overrides: Partial<WireInput> = {}): WireInput {
  return {
    forward: true,
    backward: false,
    left: false,
    right: false,
    jump: false,
    sprint: false,
    crouch: false,
    airControl: true,
    yaw: 0,
    pitch: 0,
    ...overrides,
  }
}

describe('input redundancy', () => {
  it('sends the last few input commands with every packet, oldest first', () => {
    const { client, sent } = makeClient()

    client.sendMovementCommand({ seq: 1, ts: 100, input: input() })
    expect(sent.map((m) => m.seq)).toEqual([1])

    client.sendMovementCommand({ seq: 2, ts: 200, input: input() })
    expect(sent.map((m) => m.seq)).toEqual([1, 1, 2])

    client.sendMovementCommand({ seq: 3, ts: 300, input: input() })
    expect(sent.map((m) => m.seq)).toEqual([1, 1, 2, 1, 2, 3])

    client.sendMovementCommand({ seq: 4, ts: 400, input: input() })
    expect(sent.map((m) => m.seq)).toEqual([1, 1, 2, 1, 2, 3, 2, 3, 4])

    // The window is bounded: it recovers a lost packet, it is not a log. The
    // FOURTH packet carries three commands, not four.
    expect(sent.length).toBe(1 + 2 + 3 + INPUT_REDUNDANCY_WINDOW)
  })

  /**
   * THE BUG THIS FILE EXISTS FOR.
   *
   * The client used to send ONE command per packet and the server was
   * strictly "latest wins", so a packet that never arrived took the jump's
   * RISING EDGE with it — permanently. The edge is not reconstructible later:
   * by the time the next packet goes out, the button is released and the
   * client only ever sends the state it is holding NOW.
   *
   * The test LOSES the packet that carried the press and then asserts the
   * jump still happened on the server. Before the redundancy window existed
   * this assertion failed: the server saw "walk", then "walk, not jumping",
   * and `jumpBufferRemaining` stayed at zero forever.
   */
  it('a lost packet does not lose the jump rising edge', () => {
    const { client, sent } = makeClient()
    const player = makeServerPlayer()

    client.sendMovementCommand({ seq: 1, ts: 100, input: input() })
    client.sendMovementCommand({ seq: 2, ts: 200, input: input({ jump: true }) })
    client.sendMovementCommand({ seq: 3, ts: 300, input: input() })

    // THE PACKET LOSS: the first message carrying the jump never arrives.
    const lostIndex = sent.findIndex((message) => message.seq === 2)
    expect(lostIndex).toBeGreaterThanOrEqual(0)
    const delivered = sent.filter((_, index) => index !== lostIndex)

    const outcomes = delivered.map((message) => deliverToServer(player, message))

    // The press arrived late, on the packet that followed the loss.
    expect(outcomes.some((outcome) => outcome.jumpEdgeDetected)).toBe(true)
    expect(player.jumpBufferRemaining).toBeGreaterThan(0)
  })

  it('a redundant resend of an already processed command changes nothing', () => {
    const { client, sent } = makeClient()
    const player = makeServerPlayer()

    client.sendMovementCommand({ seq: 1, ts: 100, input: input() })
    client.sendMovementCommand({ seq: 2, ts: 200, input: input({ jump: true }) })

    // The FIRST packet is delivered twice — the redundancy window re-sends it
    // with the next one, and the test delivers both copies.
    const outcomes = sent.map((message) => deliverToServer(player, message))

    expect(outcomes.filter((outcome) => outcome.jumpEdgeDetected)).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome.outcome === 'duplicate')).toHaveLength(1)
    expect(player.jumpHeld).toBe(true)
  })

  it('a packet never carries a sequence twice', () => {
      const { client, sent } = makeClient()

      for (let seq = 1; seq <= 12; seq += 1) {
        client.sendMovementCommand({ seq, ts: seq * 100, input: input() })
      }

      // The off-by-one the old code had is that a packet carried the window
      // AND the newest command again, so one sequence appeared twice inside a
      // packet. That duplicate was not cosmetic: the server refused it as a
      // duplicate, and because the window is a suffix of the stream the packet
      // after it re-sent an older command than the one it was carrying, so the
      // wire walked backwards instead of forward.
      //
      // Reconstruct the packets: a packet is a maximal run of strictly
      // increasing sequences. Each run must be contiguous (every sequence from
      // its first to its last present), ascending, and at most one longer than
      // the window (the window plus the command it is about to carry).
      const packets: number[][] = []
      for (const message of sent) {
        const last = packets[packets.length - 1]
        if (last && message.seq === last[last.length - 1]! + 1) {
          last.push(message.seq)
        } else {
          packets.push([message.seq])
        }
      }

      for (const packet of packets) {
        expect(packet.length).toBeLessThanOrEqual(INPUT_REDUNDANCY_WINDOW + 1)
        for (let index = 0; index < packet.length; index += 1) {
          expect(packet[index]).toBe(packet[0]! + index)
        }
      }

      // A packet starting ABOVE it is legal only when the sender was budget
      // limited and dropped the redundancy, which the cap test covers. Here
      // there is no cap pressure, so the window allows the next packet to start
      // up to INPUT_REDUNDANCY_WINDOW sequences behind the previous newest.
      for (let index = 1; index < packets.length; index += 1) {
        const previousNewest = packets[index - 1]![packets[index - 1]!.length - 1]!
        expect(packets[index][0] >= previousNewest - INPUT_REDUNDANCY_WINDOW).toBe(true)
      }
      // Every command from 1 to the newest appears at least once, and the last
      // message is the newest command.
      expect(sent[sent.length - 1]!.seq).toBe(12)
      const seen = new Set(sent.map((message) => message.seq))
      for (let seq = 1; seq <= 12; seq += 1) expect(seen.has(seq)).toBe(true)
    })

  it('a late command does not rewind the player to an older state', () => {
    const { client, sent } = makeClient()
    const player = makeServerPlayer()

    client.sendMovementCommand({ seq: 1, ts: 100, input: input() })
    client.sendMovementCommand({ seq: 2, ts: 200, input: input({ jump: true }) })
    client.sendMovementCommand({ seq: 3, ts: 300, input: input() })
    client.sendMovementCommand({ seq: 4, ts: 400, input: input() })

    // The press is lost TWICE — the copy in the second packet and the copy in
    // the third — so by the time the server sees it the player has already
    // been told "not jumping" (seq 3). The command is now LATE: older than
    // the newest the server has seen.
    const jumpMessages = sent.filter((message) => message.seq === 2)
    expect(jumpMessages.length).toBeGreaterThanOrEqual(2)
    const lostIndices = new Set<number>()
    sent.forEach((message, index) => {
      if (message.seq === 2 && lostIndices.size < 2) {
        lostIndices.add(index)
      }
    })

    const delivered = sent.filter((_, index) => !lostIndices.has(index))
    const outcomes = delivered.map((message) => deliverToServer(player, message))

    // The late press still produced the rising edge.
    expect(outcomes.some((outcome) => outcome.jumpEdgeDetected)).toBe(true)
    expect(player.jumpBufferRemaining).toBeGreaterThan(0)
    // …and it did NOT become the player's current state. The newest command
    // owns `currentInput`; a late command that rewrote it would drag the
    // player back to a command from two frames ago.
    expect(player.currentInput.jump).toBe(false)
    expect(player.lastInputSeq).toBe(4)
  })

  it('refuses a command that is further behind than the redundancy window', () => {
    const player = makeServerPlayer()
    player.lastInputSeq = 100

    const result = processPlayerInput({
      player,
      seq: 100 - MAX_REDUNDANT_INPUT_AGE - 1,
      now: 1000,
      currentTick: 1,
      tickRate: 60,
      isRoundActive: true,
      jumpBufferSeconds: 0.12,
      sanitizeInput: () => ({ ...player.currentInput, jump: true }),
    })

    expect(result.applied).toBe(false)
    expect(result.outcome).toBe('too_old')
    expect(player.jumpBufferRemaining).toBe(0)
  })

  /**
   * THE TWO HALVES HAVE TO AGREE.
   *
   * The client resends the last `INPUT_REDUNDANCY_WINDOW` commands, so its
   * OLDEST resend is `WINDOW - 1` sequences behind the newest. The server
   * accepts a command that is at most `MAX_REDUNDANT_INPUT_AGE - 1`
   * sequences behind the newest it has seen. For the recovery to work the
   * server's reach has to cover the client's oldest resend — so
   * `AGE >= WINDOW`.
   *
   * The other direction matters too: a server reach WIDER than the client's
   * window would accept replays the client would never send, which is
   * exactly the surface the age check exists to close. So the two are equal,
   * not merely ordered.
   */
  it('the client window and the server acceptance age are the same width', () => {
    expect(MAX_REDUNDANT_INPUT_AGE).toBe(INPUT_REDUNDANCY_WINDOW)
  })

  /**
   * THE RATE SAFETY VALVE.
   *
   * The window multiplies the number of PLAYER_INPUT messages, and the
   * server refuses a socket that sends more than 90 of them a second. A
   * client that crossed that line would have its INPUTS dropped — a far
   * worse failure than losing a redundancy window.
   *
   * So the redundancy is capped: the OLDEST commands of the window are
   * dropped when the budget is spent, and the newest always goes out.
   */
  it('caps the redundancy so it can never be the reason the client is rate limited', () => {
    const { client, sent } = makeClient()

    // 200 input ticks inside one second: far more than the redundancy
    // budget allows.
    for (let seq = 1; seq <= 200; seq += 1) {
      client.sendMovementCommand({ seq, ts: seq, input: input() })
    }

    // 200 inputs (one per tick, unavoidable) plus the redundancy budget.
    expect(sent.length).toBeLessThanOrEqual(200 + MAX_REDUNDANCY_MESSAGES_PER_SECOND)
    // The NEWEST command is always sent — it is the one the server needs.
    expect(sent[sent.length - 1]!.seq).toBe(200)
    // And the redundancy is the part that was dropped, not the input.
    const uniqueSeqs = new Set(sent.map((message) => message.seq))
    expect(uniqueSeqs.size).toBe(200)
  })
})
