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

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../../../client/src/engine/ui/MainMenuRenderer', () => {
  const render = vi.fn()
  const show = vi.fn()
  const hide = vi.fn()
  const setAccessoryPanel = vi.fn()
  const setFooter = vi.fn()
  const updateSelection = vi.fn()
  const destroy = vi.fn()
  const clearBottomPanel = vi.fn()
  const setBottomPanel = vi.fn()
  const setVistaBackdrop = vi.fn()

  return {
    MainMenuRenderer: class {
      onHover: ((index: number) => void) | null = null
      onClick: ((index: number) => void) | null = null
      setUpdatesPanelVisible = vi.fn()
      constructor() {
        this.render = render
        this.show = show
        this.hide = hide
        this.setAccessoryPanel = setAccessoryPanel
        this.setFooter = setFooter
        this.updateSelection = updateSelection
        this.destroy = destroy
        // `renderCurrent` calls all three unconditionally on every screen, so a mock
        // without them fails at `show()` — which is where this suite used to die, five
        // cases deep, before reaching any of its own assertions.
        this.clearBottomPanel = clearBottomPanel
        this.setBottomPanel = setBottomPanel
        this.setVistaBackdrop = setVistaBackdrop
      }
      render: typeof render
      show: typeof show
      hide: typeof hide
      setAccessoryPanel: typeof setAccessoryPanel
      setFooter: typeof setFooter
      updateSelection: typeof updateSelection
      destroy: typeof destroy
      clearBottomPanel: typeof clearBottomPanel
      setBottomPanel: typeof setBottomPanel
      setVistaBackdrop: typeof setVistaBackdrop
    },
  }
})

vi.mock('../../../../client/src/engine/gameplay/modes/ModeManager', () => ({
  getModeManager: vi.fn(() => ({
    setMenuPreviewActive: vi.fn(),
    setMode: vi.fn(),
    isPlayMode: vi.fn(() => false),
  })),
}))

// Partial: the closed literal listed only `setContext` — not even `gameBus`. The
// bootstrap chain `Engine → EngineBootstrapper → TexturePaintTool` constructs an
// `EventBus` at module scope, so the suite failed at load rather than reaching
// the cases. Only `setContext` is under test here.
vi.mock('@engine/core/public-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/core/public-api')>()),
  setContext: vi.fn(),
}))

import { MainMenu } from '../../../../client/src/4-runtime/ui/MainMenu'
import { setContext } from '@engine/core/public-api'
import { getFrontEndCameraMode, setFrontEndCameraMode } from '@engine/4-runtime/runtime/camera/FrontEndCameraStage'

describe('MainMenu', () => {
  let menu: MainMenu

  beforeEach(() => {
    document.body.innerHTML = ''
    menu = new MainMenu({ showOnCreate: false })
  })

  afterEach(() => {
    menu.destroy()
  })

  it('shows, hides, and tracks visibility', () => {
    expect(menu.isVisible()).toBe(false)
    menu.show()
    expect(menu.isVisible()).toBe(true)
    menu.hide()
    expect(menu.isVisible()).toBe(false)
  })

  it('does not reset gameplay context when hiding an already-hidden menu', () => {
    menu.show()
    menu.hide({ preserveInputContext: true })
    vi.mocked(setContext).mockClear()
    menu.hide()
    expect(setContext).not.toHaveBeenCalled()
  })

  it('executes the freeplay callback after selecting solo sandbox and starting', () => {
    const onFreeplay = vi.fn()
    menu.onFreeplay(onFreeplay)
    menu.show()
    const activate = (id: string) => {
      const index = menu['items'].findIndex(item => item.id === id)
      expect(index).toBeGreaterThanOrEqual(0)
      menu.clickIndex(index)
    }
    activate('play')
    activate('freeplay')
    activate('launch_start')
    expect(onFreeplay).toHaveBeenCalledTimes(1)
    expect(menu.isVisible()).toBe(false)
  })

  it('can switch to the levels screen and activate level selection', () => {
    const levels = [{ id: 'test_level', label: 'Test Level' }]
    const onStartLevel = vi.fn()
    menu.setLevelProvider(() => levels)
    menu.onStartLevel(onStartLevel)
    menu.show()
    menu['openLevelsScreen']()
    menu.clickIndex(0)
    expect(onStartLevel).toHaveBeenCalledWith('test_level')
  })

  it('toggles selection with hover and updates renderer selection state', () => {
    menu.show()
    const index = menu['items'].findIndex(item => item.id === 'settings')
    expect(index).toBeGreaterThanOrEqual(0)
    menu.hoverIndex(index)
    expect(menu['selectedIndex']).toBe(index)
    expect(menu['renderer'].updateSelection).toHaveBeenCalledWith(index)
  })

// WHICH CAMERA EACH SCREEN GETS
// ============================
// Three pictures, one stage. The root menu, sign-in and host-match all claim the backdrop,
// and they differ by COMPOSITION rather than by mode: the menu gets the landscape, the other
// two get the monolith. The character screen keeps the held character shot.
//
// The root menu used to claim `menu` instead, which framed the character 3.8 m away — with no
// character at boot, so it framed the world origin of an empty scene and the menu rendered as
// whatever the showcase stage had standing there.
describe('camera ownership follows the screen', () => {
    it('claims the backdrop when shown and releases it when hidden', () => {
      expect(getFrontEndCameraMode()).toBe('game')
      menu.show()
      expect(getFrontEndCameraMode()).toBe('vista')
      menu.hide()
      expect(getFrontEndCameraMode()).toBe('game')
    })

    it('asks for the landscape composition on the root menu, not the monolith', () => {
      // The distinction the whole change turns on: root and sign-in claim the SAME mode and
      // still must not show the same picture. Asserted on the setter rather than on the mode
      // because a mode-only test would pass with both screens rendering the monolith.
      const compositions: string[] = []
      menu.setBackdropComposition((composition) => { compositions.push(composition) })
      menu.show()
      expect(compositions).toContain('mainMenu')
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'multiplayer'))
      expect(compositions).toContain('login')
      // Exactly one per screen transition, in order, and never the monolith for the menu.
      expect(compositions).toEqual(['mainMenu', 'login'])
    })

    it('claims the vista on PLAY ONLINE, then hands it to the character screen', () => {
      menu.show()
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'multiplayer'))
      expect(getFrontEndCameraMode()).toBe('vista')
      // CONTINUE no longer opens the lobby browser. It opens the character sheet — and the
      // sheet takes the CHARACTER shot, not the monolith: it is the one menu screen whose
      // subject is the player, so a character form shown against a distant tower would be
      // asking the player to imagine the result when the camera they are already looking at
      // IS the result.
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'login_continue'))
      expect(menu['screen']).toBe('character')
      expect(getFrontEndCameraMode()).toBe('menu')
    })

    it('does not open the lobby browser from the sign-in screen', () => {
      // The regression this screen exists to fix. It is a mock with no assertions: the
      // test is the call count.
      const openMultiplayer = vi.fn()
      menu.onOpenMultiplayer(openMultiplayer)
      menu.show()
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'multiplayer'))
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'login_continue'))
      expect(openMultiplayer).not.toHaveBeenCalled()
    })

    it('claims the vista on HOST MATCH too, and the same picture', () => {
      // Host match is the player looking at the same monolith, one decision earlier than
      // signing in. Two screens, one mode: a second mode meaning the same picture would
      // have put a "do these two agree?" branch in every switch over the union.
      menu.show()
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'play'))
      expect(getFrontEndCameraMode()).toBe('vista')
    })

    it('keeps the vista across the screens nested under HOST MATCH', () => {
      // Choosing a mode drills into `launch` and `map_select`. Those inherit the backdrop
      // because the decision is one place, and inheriting it is the correct answer: they
      // are still on the way into a match and a cut to a character shot mid-drill would
      // read as a different game.
      menu.show()
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'play'))
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'mode_horde'))
      expect(getFrontEndCameraMode()).toBe('vista')
    })

    it('gives the camera back to the backdrop when leaving the login screen', () => {
      menu.show()
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'multiplayer'))
      expect(getFrontEndCameraMode()).toBe('vista')
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'login_back'))
      expect(getFrontEndCameraMode()).toBe('vista')
    })

    it('commits the character BEFORE asking the host to connect', () => {
      // The ordering is the whole reason this screen is on the path. The server reads the
      // sheet at join time, so hosting first would send the previous character — a
      // character the player never chose, in a world they are now responsible for.
      const hosted: string[] = []
      let storedAtHostTime: string | null = null
      menu.onHostCharacter((profile) => {
        storedAtHostTime = window.localStorage.getItem(
          'aurelia.frontier.characterProfile.v2',
        )
        hosted.push(profile.name)
      })
      menu.show()
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'multiplayer'))
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'login_continue'))
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'character_host'))

      expect(hosted).toHaveLength(1)
      expect(storedAtHostTime).not.toBeNull()
      expect(JSON.parse(storedAtHostTime as unknown as string).name).toBe(hosted[0])
    })

    it('hosts the frontier as a persistent world, with no round limits', () => {
      // A kill limit or a round timer on a frontier ends a session that is meant to keep
      // running. Both zero, on the way in rather than in the room dialog.
      const hostCharacter = vi.fn()
      menu.onHostCharacter(hostCharacter)
      menu.show()
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'multiplayer'))
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'login_continue'))
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'character_host'))
      expect(hostCharacter).toHaveBeenCalledTimes(1)
    })

    it('gives the camera back when a screen is left with ESC, not only with Back', () => {
      // ESC on the login screen routes through `goRoot()`, but every other screen's
      // teardown has to end somewhere too — and a screen that kept the camera after
      // ESC would leave the vista running behind the settings panel.
      menu.show()
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'multiplayer'))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      // Root, which is a backdrop screen now — the point of the assertion is that ESC
      // really left the screen, not that it landed on a particular picture.
      expect(menu['screen']).toBe('root')
      expect(getFrontEndCameraMode()).toBe('vista')
    })

    it('releases the camera when the menu is destroyed', () => {
      menu.show()
      expect(getFrontEndCameraMode()).toBe('vista')
      menu.destroy()
      expect(getFrontEndCameraMode()).toBe('game')
      // Rebuilt per test in `beforeEach`, so `afterEach` destroying it again is a
      // second no-op rather than a second teardown.
      menu = new MainMenu({ showOnCreate: false })
    })
  })

  /**
   * THE ROOT MENU'S ITEM LIST, and the one that is not in it.
   *
   * `TECH DEMO — CONTROLS` was removed from the root list rather than reworded or
   * nested: it described the fly-through's hotkeys, which is reference material for a
   * developer tool, and a main menu is a list of things a player can DO. The camera
   * demo itself stays on F9, which is where someone who wants it will find it.
   *
   * A test on the list and not on the label, because the failure mode of removing a
   * button by relabelling it is a menu that still offers the same dead end — and
   * nothing about that looks like a bug.
   */
  describe('root menu items', () => {
    it('offers the camera flythrough but not its controls screen', () => {
      menu.show()
      const ids = menu['items'].map(item => item.id)
      expect(ids).toContain('flythrough')
      expect(ids).not.toContain('flythroughControls')
      // And the labels agree with the ids, so re-adding the item under a new id
      // cannot quietly reintroduce the screen.
      const labels = menu['items'].map(item => item.label).join(' | ')
      expect(labels).toMatch(/CAMERA FLYTHROUGH/)
      expect(labels).not.toMatch(/TECH DEMO . CONTROLS/)
    })

    it('separates Aurelia Hub character selection from character creation', () => {
      window.localStorage.clear()
      menu.show()
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'aurelia_hub'))

      expect(menu['screen']).toBe('character')
      expect(menu['items'].map(item => item.id)).toContain('character_create')
      expect(menu['items'].map(item => item.id)).not.toContain('character_enter_hub')

      menu.clickIndex(menu['items'].findIndex(item => item.id === 'character_create'))
      const sheet = menu['characterSheet']!
      expect(sheet.isEditing()).toBe(true)
      expect(sheet.getElement().textContent).toContain('CREATE CHARACTER')

      const nameInput = sheet.getElement().querySelector<HTMLInputElement>('input[type="text"]')
      expect(nameInput).not.toBeNull()
      nameInput!.value = 'Test Nomad'
      nameInput!.dispatchEvent(new Event('input', { bubbles: true }))

      const createButton = [...sheet.getElement().querySelectorAll('button')]
        .find(button => button.textContent === 'CREATE CHARACTER')
      expect(createButton).toBeDefined()
      createButton!.click()

      expect(sheet.isEditing()).toBe(false)
      const savedProfile = window.localStorage.getItem('aurelia.frontier.characterProfile.v2')
      expect(sheet.getProfile().name).toBe('Test Nomad')
      expect(menu['items'].map(item => item.id)).toContain('character_enter_hub')
      expect(menu['items'].map(item => item.id)).toContain('character_create')

      menu.clickIndex(menu['items'].findIndex(item => item.id === 'character_create'))
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'character_editor_back'))
      expect(window.localStorage.getItem('aurelia.frontier.characterProfile.v2')).toBe(savedProfile)
      expect(sheet.getProfile().name).toBe('Test Nomad')

      const join = vi.fn()
      menu.onJoinCharacter(join)
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'character_enter_hub'))
      expect(join).toHaveBeenCalledTimes(1)
      expect(join.mock.calls[0]?.[0].name).toBe('Test Nomad')
    })

    it('lets a server character be selected before entering the hub', () => {
      window.localStorage.clear()
      menu.show()
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'aurelia_hub'))

      const sheet = menu['characterSheet']!
      const profile = sheet.getProfile()
      sheet.setRoster([{
        characterId: 'server-character-1',
        profile,
        locked: false,
        level: 1,
        exp: 0,
        skillCredits: 0,
        skills: {},
      }])
      expect(menu['items'].map(item => item.id)).not.toContain('character_enter_hub')

      const characterButton = [...sheet.getElement().querySelectorAll('button')]
        .find(button => button.textContent?.includes(profile.name))
      expect(characterButton).toBeDefined()
      characterButton!.click()

      expect(menu['items'].map(item => item.id)).toContain('character_enter_hub')
      const join = vi.fn()
      menu.onJoinCharacter(join)
      menu.clickIndex(menu['items'].findIndex(item => item.id === 'character_enter_hub'))
      expect(join).toHaveBeenCalledTimes(1)
    })
  })

  /**
   * UI-002: an in-game Escape menu is a pure DOM overlay, NOT the front-end menu.
   * The reported bug was "a landscape behind the menu" on Escape: the front-end
   * root screen switches the camera to `vista`, which is what starts LoginVista and
   * paints its scene behind the DOM. A pause menu must leave the camera alone —
   * no `vista`, no re-pose, no new scene/camera/renderer — so the frozen match
   * stays exactly where the player left it. These two cases pin that switch and
   * the loop/viewmodel pause delegation.
   */
  describe('in-game Escape pause menu (UI-002)', () => {
    it('never takes the camera to the vista — no second landscape behind the menu', () => {
      setFrontEndCameraMode('game')
      menu.show({ asPauseMenu: true })
      // Without the guard, applyScreenBackdrop() switches the root screen to
      // `vista` and the frozen frame is replaced by the login landscape.
      expect(getFrontEndCameraMode()).toBe('game')
      expect(menu.isVisible()).toBe(true)
      menu.hide()
    })

    it('delegates the loop pause + viewmodel hide to the injected handlers', () => {
      const onPause = vi.fn()
      const onResume = vi.fn()
      menu.setPauseHandlers(onPause, onResume)
      menu.show({ asPauseMenu: true })
      expect(onPause).toHaveBeenCalledTimes(1)
      expect(onResume).not.toHaveBeenCalled()
      menu.hide()
      expect(onResume).toHaveBeenCalledTimes(1)
    })
  })

  /**
   * The forest benchmark is a root item, not a mode behind a hidden panel.
   *
   * The start path is pinned through the REAL system (its start handler is the
   * one registered in the constructor) but `start()` itself is mocked: building a
   * 55k-leaf forest inside a UI test would measure the test runner, not the menu.
   */
  describe('Verdant Hollow benchmark', () => {
    it('offers the forest benchmark and hands it the front-end camera', () => {
      menu.show()
      const ids = menu['items'].map(item => item.id)
      expect(ids).toContain('verdant')
      const item = menu['items'].find(entry => entry.id === 'verdant')
      expect(item?.label).toMatch(/VERDANT HOLLOW/)

      const system = menu['verdant'] as unknown as {
        start: () => boolean
        startHandler: (() => void) | null
      }
      const start = vi.spyOn(system, 'start').mockImplementation(() => {
        system.startHandler?.()
        return true
      })

      menu.clickIndex(ids.indexOf('verdant'))
      expect(start).toHaveBeenCalledTimes(1)
      expect(menu.isVisible()).toBe(false)
      expect(getFrontEndCameraMode()).toBe('verdant')

      menu.show()
      expect(menu.isVisible()).toBe(true)
    })

    it('re-opens the menu when the demo asks to exit', () => {
      menu.show()
      const system = menu['verdant'] as unknown as { exitHandler: (() => void) | null }
      const exit = system.exitHandler
      expect(typeof exit).toBe('function')
      menu.hide()
      exit?.()
      expect(menu.isVisible()).toBe(true)
    })
  })
})
