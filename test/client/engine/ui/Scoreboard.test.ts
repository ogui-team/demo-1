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

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { Scoreboard, scoreboardWheelScroll } from '../../../../client/src/4-runtime/ui/Scoreboard'

describe('scoreboardWheelScroll (mousewheel over a held Tab board)', () => {
  it('scrolls by the wheel delta when the roster overflows', () => {
    const el = { scrollTop: 0, scrollHeight: 1000, clientHeight: 200 }
    expect(scoreboardWheelScroll(el, 120)).toBe(true)
    expect(el.scrollTop).toBe(120)
  })

  it('clamps at the bottom and never overscrolls', () => {
    const el = { scrollTop: 780, scrollHeight: 1000, clientHeight: 200 } // maxScroll 800
    expect(scoreboardWheelScroll(el, 120)).toBe(true)
    expect(el.scrollTop).toBe(800)
  })

  it('clamps to zero on an upward wheel at the top', () => {
    const el = { scrollTop: 40, scrollHeight: 1000, clientHeight: 200 }
    scoreboardWheelScroll(el, -120)
    expect(el.scrollTop).toBe(0)
  })

  it('reports no scroll (passes the wheel through) when the board fits', () => {
    const el = { scrollTop: 0, scrollHeight: 200, clientHeight: 200 } // maxScroll 0
    expect(scoreboardWheelScroll(el, 120)).toBe(false)
    expect(el.scrollTop).toBe(0)
  })
})

describe('Scoreboard', () => {
  let root: HTMLElement | null = null

  beforeEach(() => {
    document.body.innerHTML = ''
    root = null
  })

  afterEach(() => {
    root = null
  })

  class FakeStateManager {
    private listeners = new Map<string, ((next: unknown) => void)[]>()
    private state: Record<string, unknown>

    constructor(state: Record<string, unknown>) {
      this.state = state
    }

    get(path: string): unknown {
      return this.state[path]
    }

    subscribe(path: string, callback: (next: unknown) => void): () => void {
      const subscribers = this.listeners.get(path) ?? []
      subscribers.push(callback)
      this.listeners.set(path, subscribers)
      return () => {
        this.listeners.set(path, subscribers.filter((cb) => cb !== callback))
      }
    }

    set(path: string, value: unknown): void {
      this.state[path] = value
      this.listeners.get(path)?.forEach((callback) => callback(value))
    }
  }

  it('renders scores and responds to Tab key for show/hide', () => {
    const state = new FakeStateManager({
      'game.players': [
        {
          id: 'p1',
          name: 'Alice',
          kills: 3,
          deaths: 1,
          ping: 20,
          level: 5,
          health: 80,
          equipment: ['pistol'],
          dead: false,
        },
      ],
      'game.round': {
        roundNumber: 1,
        status: 'active',
        killLimit: 10,
        timeRemainingMs: 5400,
      },
    })

    const scoreboard = new Scoreboard(state as any)
    expect(document.body.contains((scoreboard as any).root)).toBe(true)
    expect((scoreboard as any).root.style.display).toBe('none')

    scoreboard.show()
    expect((scoreboard as any).root.style.display).toBe('flex')
    // Mixed case: the meta line reads `FFA · Round 1 · active · …`, matching the
    // consolidation of the UI labels (ServerBrowser, TopActionBar). Only the
    // table HEADER is uppercased, and that is CSS, not text content.
    expect(document.body.textContent).toContain('Round 1')
    expect(document.body.textContent).toContain('Alice')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    expect((scoreboard as any).root.style.display).toBe('flex')

    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab' }))
    expect((scoreboard as any).root.style.display).toBe('none')

    scoreboard.destroy()
    expect(document.body.contains((scoreboard as any).root)).toBe(false)
  })

  it('HUD-004: labels the meta with the live mode, not a hardcoded FFA', () => {
    const state = new FakeStateManager({
      'game.mode': 'aurelia_frontier_coop',
      'game.players': [
        { id: 'p1', name: 'Scout', kills: 0, deaths: 0, ping: 10, level: 3, health: 100, equipment: [], dead: false },
      ],
      'game.round': null,
    })

    const scoreboard = new Scoreboard(state as any)
    scoreboard.show()
    const text = document.body.textContent ?? ''
    // The frontier co-op session must not read as the FFA competitive placeholder.
    expect(text).not.toContain('FFA')
    expect(text).toContain('Aurelia Frontier Coop')
    scoreboard.destroy()
  })

  it('HUD-004: never surfaces a raw id; the local row shows the persisted session name', () => {
    const state = new FakeStateManager({
      'game.players': [
        // Local player still carrying the upstream id-fallback name (name === id).
        { id: 'guest_ab12', name: 'guest_ab12', kills: 1, deaths: 0, ping: 5, level: 2, health: 100, equipment: [], dead: false },
        // A remote player with the same id-fallback shape.
        { id: 'player_9999', name: 'player_9999', kills: 0, deaths: 1, ping: 40, level: 1, health: 0, equipment: [], dead: true },
      ],
      'players.local.id': 'guest_ab12',
      'players.local.name': 'Rook',
      'game.round': null,
    })

    const scoreboard = new Scoreboard(state as any)
    scoreboard.show()
    const table = (scoreboard as any).tableEl as HTMLElement
    const text = table.textContent ?? ''
    // The minted `guest_…`/`freeplay…` ids the player never typed must not appear.
    expect(text).not.toContain('guest_ab12')
    expect(text).not.toContain('player_9999')
    // The LOCAL id-fallback row falls back to the persisted session name.
    expect(text).toContain('Rook')
    scoreboard.destroy()
  })

  it('HUD-004: shows the local player even with an empty roster (solo/offline)', () => {
    const state = new FakeStateManager({
      'game.players': [],
      'players.local.id': 'guest_solo',
      'players.local.name': 'Wanderer',
      'game.round': null,
    })

    const scoreboard = new Scoreboard(state as any)
    scoreboard.show()
    const table = (scoreboard as any).tableEl as HTMLElement
    // Tab is never a blank frame: the local row is synthesised from the session.
    expect(table.textContent).toContain('Wanderer')
    scoreboard.destroy()
  })
})
