// THE OFFLINE-FALLBACK KICK — the regression test the 2026-12-06 handover asked
// for and that did not exist (`hasEverConnected` had no coverage at all).
//
// WHAT WENT WRONG: the frontier launches OFFLINE when no backend is reachable,
// but `MultiplayerClient`'s reconnect loop keeps opening sockets that fail and
// every failure emits `disconnected`. That is a FAILED ATTEMPT, not a session
// that went away — yet `handleDisconnected` tore the world down and opened the
// ServerBrowser, so a player happily standing in the offline world was kicked
// to the lobby browser every few seconds. Worse, the ServerBrowser overlay
// covers the canvas, so the pointer lock never engaged and the world behind it
// was unreachable: "can't move".
//
// THE GUARD is the first line of `handleDisconnected`: without a session there
// is no session end, so it returns before touching anything. These cases pin
// BOTH directions, because a guard that suppressed everything would also be
// broken — a real disconnect still has to tear down and open the browser.
import { describe, expect, it } from 'vitest'
import { gameBus } from '@engine/1-kernel/core/public-api'
import {
  SessionLifecycleCoordinator,
  type SessionLifecycleCoordinatorConfig,
} from '../../../client/src/2-systems/gameplay/game/SessionLifecycleCoordinator'

interface Recorded {
  method: string
  args: unknown[]
}

/**
 * Values the coordinator READS rather than calls through.
 *
 * Everything else returns `undefined`, which is what a `void` config method
 * should give back. `isState` returning false keeps the state machine out of
 * the assertions: the teardown path's `transitionEngineState` is a separate
 * concern from "did we tear down at all".
 */
const READS: Record<string, unknown> = {
  getLifecycleState: 'lobby',
  getRoundNumber: 0,
  getActiveRuntimePlayerId: null,
  isState: false,
  isInputGateReady: false,
  getLocalPlayerActualizationState: 'idle',
  getLocalTransform: null,
  isDebugEnabled: false,
  isGameplaySessionActive: false,
  getRuntimeAppStateLabel: 'lobby',
  isConnected: false,
}

/**
 * A config that records every call instead of implementing 51 methods by hand.
 *
 * A hand-written stub would silently omit a method the coordinator starts
 * calling, and the omission would read as "no teardown happened" — the exact
 * false pass this file exists to prevent. A Proxy records whatever is touched,
 * so a new call site shows up as a new row rather than as a hole.
 */
function makeConfig(calls: Recorded[]): SessionLifecycleCoordinatorConfig {
  return new Proxy({} as Record<string, unknown>, {
    get(_target, property) {
      const method = String(property)
      return (...args: unknown[]) => {
        calls.push({ method, args })
        return Object.prototype.hasOwnProperty.call(READS, method) ? READS[method] : undefined
      }
    },
  }) as unknown as SessionLifecycleCoordinatorConfig
}

function methodsOf(calls: Recorded[]): string[] {
  return calls.map((entry) => entry.method)
}

describe('SessionLifecycleCoordinator — the offline-fallback kick', () => {
  it('a failed connection attempt touches nothing at all', () => {
    const calls: Recorded[] = []
    const coordinator = new SessionLifecycleCoordinator(makeConfig(calls))

    coordinator.handleDisconnected()

    // Not one call: no world reset, no ServerBrowser, no input teardown. The
    // player is still standing in the offline world they launched into.
    expect(methodsOf(calls)).toEqual([])
  })

  it('stays quiet across a reconnect loop of repeated failures', () => {
    // The real symptom was a LOOP: one failure per socket attempt, each one
    // reopening the browser over the live world. A guard that only held for the
    // first call would not have fixed anything.
    const calls: Recorded[] = []
    const coordinator = new SessionLifecycleCoordinator(makeConfig(calls))

    for (let attempt = 0; attempt < 8; attempt += 1) coordinator.handleDisconnected()

    expect(methodsOf(calls)).toEqual([])
  })

  it('a real session ending still tears down and opens the ServerBrowser', () => {
    const calls: Recorded[] = []
    const coordinator = new SessionLifecycleCoordinator(makeConfig(calls))
    const resets: unknown[] = []
    const off = gameBus.on('ENGINE_RESET', (payload) => resets.push(payload))

    try {
      coordinator.handleConnected({ playerId: 'guest_42', roomId: 'lobby_1' })
      expect(methodsOf(calls)).toContain('setRuntimePlayerId')
      calls.length = 0

      coordinator.handleDisconnected()

      const methods = methodsOf(calls)
      // The guard must not swallow a genuine disconnect: every half of the
      // teardown has to run, and the browser has to come back so the player can
      // pick another server.
      expect(methods).toContain('showServerBrowser')
      expect(methods).toContain('refreshServerList')
      expect(methods).toContain('resetGameplayWorld')
      expect(methods).toContain('stopInputSending')
      expect(methods).toContain('clearRemotePlayers')
      expect(resets).toHaveLength(1)
    } finally {
      off()
    }
  })

  it('ignores a deliberate relaunch disconnect even after a real session', () => {
    // `prepareMultiplayerLobby` disconnects the previous socket BY DESIGN
    // before every host/join/playOnline, and `MultiplayerClient.disconnect()`
    // reports it as `disconnected_by_client`. When `hasEverConnected` was
    // already armed (e.g. a login-time connection earlier in the page load),
    // forwarding that event tore the world down and opened the ServerBrowser
    // over the launch that was just starting: "I log in, then I have to
    // connect again."
    const calls: Recorded[] = []
    const coordinator = new SessionLifecycleCoordinator(makeConfig(calls))

    coordinator.handleConnected({ playerId: 'guest_44', roomId: 'lobby_1' })
    calls.length = 0

    coordinator.handleDisconnected('disconnected_by_client')
    expect(methodsOf(calls)).toEqual([])

    // The deliberate disconnect must not disarm the guard either: a genuine
    // terminal disconnect afterwards still tears down and reopens the browser.
    coordinator.handleDisconnected('connection_lost')
    expect(methodsOf(calls)).toContain('showServerBrowser')
  })

  it('arms the guard only on a CONNECT, never on a disconnect', () => {
    // The flag is set in exactly one place. If it were ever set from
    // `handleDisconnected` (or from a failed attempt's error path), the first
    // kick would re-enable every later one and the loop would return.
    const calls: Recorded[] = []
    const coordinator = new SessionLifecycleCoordinator(makeConfig(calls))

    coordinator.handleDisconnected()
    coordinator.handleDisconnected()
    expect(methodsOf(calls)).toEqual([])

    coordinator.handleConnected({ playerId: 'guest_43', roomId: 'lobby_1' })
    calls.length = 0
    coordinator.handleDisconnected()
    expect(methodsOf(calls)).toContain('showServerBrowser')
  })
})
