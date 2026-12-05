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

import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'

import { MultiplayerRuntimeCoordinator } from '../../../../../client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator'
import { MultiplayerClient } from '../../../../../client/src/3-network/network/MultiplayerClient'

/**
 * A refusal is not an absence.
 *
 * THE BUG
 * -------
 * `reportLobbyConnectionFailure` had ONE terminal message for every failed lobby attempt:
 *
 *   "Could not host: no server at ws://localhost:8080. Start the backend, then retry."
 *
 * and it was reached from the client's `error` event. That event does not mean "the server is
 * absent" — `MultiplayerClient._handleMessage`'s `ERROR` case emits it for any frame the server
 * SENT (`{ type: 'ERROR', code, message }`), which proves the opposite: the TCP connection was
 * established, the upgrade completed, and the server chose to answer.
 *
 * So the two states collapsed into one, and the survivor was the wrong one:
 *
 *   · transport failed (nothing listening)  -> "no server, start the backend"   CORRECT
 *   · server refused (AUTH_EXPIRED, ROOM_UNAVAILABLE, ...) -> same sentence     FALSE
 *
 * The diagnostic tell is in the console line the user already had: the detail argument read
 * `Auth token expired. ... (ws://localhost:8080)` — a sentence the SERVER wrote, about a token
 * the SERVER had already inspected, pasted underneath a headline claiming the server was not
 * there. The server was running the whole time and answering on `/auth/refresh`.
 *
 * This is the §3 shape with the polarity inverted: a correct answer was produced by a layer that
 * had it, and discarded by the layer that formatted it. `MultiplayerClient` parses `msg.code`
 * off the frame and emits `{ message, code }`. The coordinator's handler read only `payload.message`
 * and threw the code away — the one field that distinguishes the two cases.
 *
 * WHY IT IS WORTH A TEST RATHER THAN A WORDING TWEAK
 * --------------------------------------------------
 * The message was not merely inaccurate, it was actionable-in-the-wrong-DIRECTION: it told a
 * developer to go start a backend that was already running, and said nothing about the expired
 * credential that was actually refusing the socket. Every future server-sent rejection inherits
 * the same lie, so the fix has to be structural — the report has to be told WHAT failed, not
 * guess.
 */

/** The server-sent codes `MultiplayerClient._handleMessage`'s `ERROR` case can forward. */
const SERVER_SENT_CODES = ['AUTH_EXPIRED', 'AUTH_INVALID', 'ROOM_UNAVAILABLE', 'NO_ROOMS_AVAILABLE']

describe('a server-sent refusal is not reported as an absent server', () => {
  const makeCoordinator = (showNotification: ReturnType<typeof vi.fn>, mpClient: Record<string, unknown>) => {
    const baseConfig = {
      engineController: { is: vi.fn(() => false), transition: vi.fn(() => true), setAppState: vi.fn(() => true), state: 'boot' },
      mpClient,
      networkSyncSystem: { clearLiveLocalInput: vi.fn(), setReplicatedStateFactory: vi.fn() },
      playerModelSystem: { syncFromPayload: vi.fn(), getLocalAppearance: vi.fn(() => ({ modelVariant: 'default', bodyColor: 0 })), setLocalPlayerId: vi.fn() },
      weaponSystem: {},
      healthSystem: {},
      gameModeManager: { on: vi.fn(), off: vi.fn() },
      gameHUD: { getPlayerMode: vi.fn(() => 'menu'), showNotification },
      worldRuntime: { getLocalPlayerBootstrapCoordinator: vi.fn(() => ({ isAwaitingAuthoritativeSpawn: vi.fn(() => false), isLocalPlayerDead: vi.fn(() => false) })) },
      runtimeDiagnosticsCoordinator: {},
      liveCullingSystem: { getDiagnostics: vi.fn(() => ({ active: true })) },
      hitFeedback: { showHitMarker: vi.fn(), showDamageTaken: vi.fn(), showKillConfirm: vi.fn(), showDeathScreen: vi.fn() },
      overlayRuntime: { setInGameMode: vi.fn(), attachInGameModePanelClient: vi.fn(), showServerBrowser: vi.fn(), reopenServerBrowserToList: vi.fn(), prewarmPersistedServerBrowser: vi.fn(), buildRuntimeIssueSnapshot: vi.fn(() => ({ ok: true })) },
    }
    return new MultiplayerRuntimeCoordinator({ ...baseConfig } as never)
  }

  /** Capture the handler `wire()` registered for `event` on the stubbed client. */
  const handlerFor = (mpClient: { on: ReturnType<typeof vi.fn> }, event: string) =>
    (mpClient.on as ReturnType<typeof vi.fn>).mock.calls.find((call) => call[0] === event)?.[1] as ((payload: unknown) => void) | undefined

  /**
   * `wire()` refuses to run without a lifecycle coordinator (`MultiplayerRuntimeCoordinator.ts:697`),
   * so attaching one is a prerequisite of reaching the `error` registration at all.
   */
  const wireWithErrorHandler = (showNotification: ReturnType<typeof vi.fn>) => {
    const mpClient = { connected: false, inGame: false, playerId: null, on: vi.fn(), off: vi.fn() }
    const coordinator = makeCoordinator(showNotification, mpClient)
    coordinator.setSessionLifecycleCoordinator({
      handleLocalPlayerActualized: vi.fn(),
      handleConnected: vi.fn(),
      handleDisconnected: vi.fn(),
      handleLocalPlayerDeath: vi.fn(),
      handlePlayerRespawn: vi.fn(),
      handleRoundEnd: vi.fn(),
      handleInitializeRound: vi.fn(),
      setRuntimeMetricsSession: vi.fn(),
      getRuntimeMetricsSessionId: vi.fn(() => null),
      shouldCaptureRuntimeMetrics: vi.fn(() => false),
    })
    coordinator.wire()
    return { mpClient, coordinator, onError: handlerFor(mpClient, 'error') }
  }

  it.each(SERVER_SENT_CODES)('does not claim "no server" when the server sends %s', (code) => {
    const showNotification = vi.fn()
    const { coordinator, onError } = wireWithErrorHandler(showNotification)

    // A lobby attempt is in flight — this is what makes a failure reportable at all.
    ;(coordinator as unknown as { pendingLobbyAttempt: unknown }).pendingLobbyAttempt = { kind: 'host', wsUrl: 'ws://localhost:8080' }

    expect(onError, 'wire() must register an error listener').toBeTypeOf('function')

    // A frame the SERVER wrote, so `code` is present. `MultiplayerClient._handleMessage`'s
    // `ERROR` case emits exactly this shape, and `ws.onerror` emits the same event with no
    // `code` at all — which is why `code` is the discriminator and not a new boolean flag.
    onError?.({ message: 'Auth token expired. The client will discard it and continue as a guest.', code })

    const notification = showNotification.mock.calls[0]?.[0] as string | undefined
    expect(notification, 'a refusal must still be reported').toBeTypeOf('string')
    expect(notification).not.toMatch(/no server at/i)
    expect(notification).not.toMatch(/start the backend/i)
    // The server's own code is the actionable half, so it must survive into the report.
    expect(notification).toContain(code)
  })

  it('still says "no server" for a transport failure, where nothing ever answered', () => {
    const showNotification = vi.fn()
    const { coordinator, onError } = wireWithErrorHandler(showNotification)

    ;(coordinator as unknown as { pendingLobbyAttempt: unknown }).pendingLobbyAttempt = { kind: 'host', wsUrl: 'ws://localhost:8080' }

    // No `code`: this is `ws.onerror`, which fires only when the socket never came up.
    onError?.({ message: 'WebSocket error' })

    const notification = showNotification.mock.calls[0]?.[0] as string | undefined
    // THE LEGITIMATE CASE THAT MUST STAY CLEAN. Nothing listening on the port really is the
    // common cause, and telling the developer to start the backend is the right advice there.
    expect(notification).toMatch(/no server at ws:\/\/localhost:8080/i)
    expect(notification).toMatch(/start the backend/i)
  })
})

describe('AUTH_EXPIRED is a recoverable signal, and something has to act on it', () => {
  class FakeWebSocket {
    static OPEN = 1
    public readyState = FakeWebSocket.OPEN
    public onopen: (() => void) | null = null
    public onmessage: ((event: { data: string }) => void) | null = null
    public onclose: ((event: { code?: number; reason?: string; wasClean?: boolean }) => void) | null = null
    public onerror: (() => void) | null = null
    public send = vi.fn()
    public close = vi.fn()
    public url: string
    static instances: FakeWebSocket[] = []
    constructor(url: string) {
      this.url = url
      FakeWebSocket.instances.push(this)
    }
  }

  const KEY = 'sdk.auth.jwt'
  let client: MultiplayerClient

  /**
   * `_doConnect` parks a connect behind a `Promise.resolve()` turn
   * (`MultiplayerClient.ts:1377-1381`), so the socket does not exist on the same tick as the
   * `joinRoom` call. Asserting immediately would measure the test's scheduling, not the code.
   *
   * The turn budget also has to cover `_requestMqttCredential`: the connect path now probes
   * `POST /auth/mqtt-credential` (a real fetch with a round trip) before falling back to
    // the WebSocket, and 4 turns was tuned for a path without the probe — the socket
    // exists a few turns later and the assertion read a half-built connect.
   */
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 50; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }

  beforeEach(() => {
    FakeWebSocket.instances = []
    // Installed BEFORE any client is constructed or connects, because `_connectWhenJwtReady`
    // reads the bare `WebSocket` global inside a microtask that outlives `afterEach`'s cleanup.
    ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket
    // The connect path probes `POST /auth/mqtt-credential` before falling back to the
    // WebSocket. Left real, that is a round trip to whatever listens on the URL's port:
    // with a dev server up it answered slowly enough under load that 50 settle turns
    // elapsed before the socket existed, and the assertion failed on scheduling rather
    // than on the behaviour it names. 503 is the endpoint's documented "no MQTT" answer,
    // so the fallback runs immediately and nothing here depends on a live server.
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 503,
      headers: { get: () => '' },
    })))
    window.localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    window.localStorage.clear()
  })

  it('drops the token the server refused, rather than re-presenting it', async () => {
    client = new MultiplayerClient()
    ;(client as unknown as { _serverUrl: string })._serverUrl = 'ws://localhost:8080'

    // Locally UNEXPIRED, so `_ensureFreshJwtBeforeConnect` returns false without asking the
    // server anything and the socket opens on the first turn. That is deliberate: an
    // already-expired token is caught by the pre-connect check and discarded BEFORE a socket
    // exists, which would mask the defect under test. The refusal this reproduces is the one
    // that survives that check — the client's clock and `exp` disagree with the server's, or
    // the token was minted by a server whose secret has since rotated. Either way the server
    // is the authority that just said `expired`, and the client is holding the credential it
    // refused.
    const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
    const refused = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: 'usr_x', exp: Math.floor(Date.now() / 1000) + 300 })}.sig`
    window.localStorage.setItem(KEY, refused)

    client.joinRoom('ws://localhost:8080', 'Alice', 'room-1')
    await settle()

    const socket = FakeWebSocket.instances[0]
    expect(socket, 'the attempt must actually open a socket').toBeDefined()
    socket.onopen?.()

    // The server's refusal, verbatim in shape.
    socket.onmessage?.({
      data: JSON.stringify({ type: 'ERROR', code: 'AUTH_EXPIRED', message: 'Auth token expired.' }),
    })

    // THE ASSERTION. `socketRejectionFor` exists so the two codes get different client
    // responses — `request-auth.ts` says so in as many words: "AUTH_EXPIRED means fetch a new
    // token and try once more, AUTH_INVALID means stop." Before this, the client's `ERROR`
    // case implemented NEITHER: no branch matched `AUTH_EXPIRED`, so the refused credential
    // stayed in localStorage and the reconnect loop re-presented it until the budget ran out.
    // A correct answer to a question nobody asked: the server distinguished the two codes and
    // no client code read either one.
    expect(window.localStorage.getItem(KEY)).not.toBe(refused)
  })
})