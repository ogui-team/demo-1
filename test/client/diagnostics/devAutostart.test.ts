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
 * The autostart entry point, and the grey viewport it produced.
 *
 * `?autostart=host` is the only documented way to reach the multiplayer sprint
 * entry point. It hid the main menu and called `hostLobby` directly — and
 * never opened the ServerBrowser overlay, which is the only thing that makes
 * the lobby visible. The manual "Multiplayer" button went through
 * `openMultiplayer()` and worked, which is exactly why this survived: a bug
 * on one of two entry points reads as "flaky", not as "broken".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runAutostartFromQuery, type DevAutostartActions } from '../../../client/src/4-runtime/diagnostics/debug/devAutostart'

function makeActions() {
  const calls: string[] = []
  const presets: Array<Record<string, unknown> | undefined> = []
  const record = (name: string) => () => {
    calls.push(name)
  }

  const actions: DevAutostartActions = {
    hideMenu: record('hideMenu'),
    showMenu: record('showMenu'),
    startLocalFreeplay: record('startLocalFreeplay'),
    startEngineShowcase: record('startEngineShowcase'),
    startScriptedLevel: record('startScriptedLevel'),
    startLaunchMode: record('startLaunchMode'),
    hostMultiplayer: record('hostMultiplayer'),
    joinMultiplayer: record('joinMultiplayer'),
    // Async on purpose: the real `showServerBrowser` lazy-imports the
    // ServerBrowser chunk, so the host action must wait for it.
    showMultiplayerLobby: async (preset) => {
      await Promise.resolve()
      calls.push('showMultiplayerLobby')
      presets.push(preset as Record<string, unknown> | undefined)
    },
    openEditor: record('openEditor'),
  }

  return { actions, calls, presets }
}

/** Let the setTimeout callback AND the async dispatch settle. */
async function settle(): Promise<void> {
  vi.runAllTimers()
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

describe('runAutostartFromQuery — the lobby overlay', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens the host dialog preset INSTEAD of hosting directly', async () => {
    // THE double-room bug. Calling `hostLobby` from autostart connected the
    // socket behind the server list: the room existed on the server, invisible,
    // and the player's next "HOST GAME" click created a SECOND one.
    const { actions, calls, presets } = makeActions()
    runAutostartFromQuery('?autostart=host&map=aurelia_frontier', actions)
    await settle()

    expect(calls).toContain('showMultiplayerLobby')
    expect(calls).not.toContain('hostMultiplayer')
    expect(presets[0]).toBeDefined()
  })

  it('opens the plain lobby for join', async () => {
    const { actions, calls, presets } = makeActions()
    runAutostartFromQuery('?autostart=join&roomId=lobby_1', actions)
    await settle()

    expect(calls).toContain('showMultiplayerLobby')
    // Join connects a known room, so there is nothing to pre-fill.
    expect(presets[0]).toBeUndefined()
    expect(calls.indexOf('showMultiplayerLobby')).toBeLessThan(calls.indexOf('joinMultiplayer'))
  })

  it('does not open the lobby overlay for singleplayer autostarts', async () => {
    // `aurelia` and `aurelia_frontier` look almost identical in the console and
    // are the singleplayer path. Showing a lobby overlay there would cover the
    // world that is still building.
    for (const query of [
      '?autostart=aurelia',
      '?autostart=aurelia_frontier',
      '?autostart=freeplay&map=default',
      '?autostart=horde',
    ]) {
      const { actions, calls } = makeActions()
      runAutostartFromQuery(query, actions)
      await settle()
      expect(calls, query).not.toContain('showMultiplayerLobby')
    }
  })

  it('does not open the lobby overlay without an autostart param', async () => {
    const { actions, calls } = makeActions()
    runAutostartFromQuery('', actions)
    await settle()

    expect(calls).toEqual([])
  })

  it('carries the frontier map into the host dialog preset', async () => {
    // The map is the whole entry point — the frontier is a MAP, not a mode.
    const { actions, presets } = makeActions()
    runAutostartFromQuery(
      '?autostart=host&map=aurelia_frontier&maxPlayers=2&bots=0&mode=horde&room=Frontier',
      actions,
    )
    await settle()

    const preset = presets[0] ?? {}
    expect(preset.map).toBe('aurelia_frontier')
    expect(preset.maxPlayers).toBe(2)
    // bots=0 is what keeps the lobby from auto-starting before the joiner
    // arrives; a dropped query param turns the whole test into a false pass.
    expect(preset.botCount).toBe(0)
    expect(preset.mode).toBe('horde')
    expect(preset.roomName).toBe('Frontier')
  })

  it('defaults the host preset mode to ffa for the frontier', async () => {
    const { actions, presets } = makeActions()
    runAutostartFromQuery('?autostart=host&map=aurelia_frontier', actions)
    await settle()

    // The frontier has no round structure to win, so ffa is the honest mode.
    expect(presets[0]?.mode).toBe('ffa')
  })
})
