// @vitest-environment happy-dom
//
// The minigame browser is real DOM and the launch path builds a real three.js
// scene, so this file needs both a document and an engine scene it can inspect.
// The renderer is mocked because the real one owns a canvas; everything else on
// the path (catalogue, registry, harness, games) is the production code.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'

vi.mock('../../../../client/src/4-runtime/ui/MainMenuRenderer', () => ({
  MainMenuRenderer: class {
    onHover: ((index: number) => void) | null = null
    onClick: ((index: number) => void) | null = null
    onClose: (() => void) | null = null
    setUpdatesPanelVisible = vi.fn()
    setAccessoryPanel = vi.fn()
    setFooter = vi.fn()
    setVistaBackdrop = vi.fn()
    clearBottomPanel = vi.fn()
    setBottomPanel = vi.fn()
    updateSelection = vi.fn()
    render = vi.fn()
    show = vi.fn()
    hide = vi.fn()
    destroy = vi.fn()
  },
}))

vi.mock('../../../../client/src/2-systems/gameplay/modes/ModeManager', () => ({
  getModeManager: vi.fn(() => ({
    setMenuPreviewActive: vi.fn(),
    setMode: vi.fn(),
    isPlayMode: vi.fn(() => false),
  })),
}))

const engineRefs = vi.hoisted(() => ({
  scene: null as unknown,
  camera: null as unknown,
}))

vi.mock('@engine/4-runtime/runtime/foundation/EngineRuntimeApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/EngineRuntimeApi')>()),
  getEngineScene: () => engineRefs.scene,
  getEngineCamera: () => engineRefs.camera,
}))

vi.mock('@engine/core/public-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/core/public-api')>()),
  setContext: vi.fn(),
}))

import { MainMenu } from '../../../../client/src/4-runtime/ui/MainMenu'
import { OGUI } from '@engine/2-systems/render/ui/OGUITheme'
import * as EngineRuntimeApi from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi'
import { ALL_ACTION_52_GAMES } from '@engine/2-systems/minigames/ALL_ACTION_52_GAMES'
import { requireFeature } from '@engine/2-systems/minigames/ENGINE_FEATURES'
import { MINIGAME_STAGE_LAYER } from '../../../../client/src/4-runtime/ui/MinigameStage'
import type { MinigameHarness } from '@engine/2-systems/minigames/MinigameHarness'

function browserOverlays(): NodeListOf<HTMLElement> {
  return document.querySelectorAll<HTMLElement>('#minibrowser-close')
}

function gameCards(): NodeListOf<HTMLElement> {
  return document.querySelectorAll<HTMLElement>('[data-game-id]')
}

describe('MainMenu minigames', () => {
  let menu: MainMenu
  let scene: THREE.Scene
  let camera: THREE.PerspectiveCamera

  beforeEach(() => {
    document.body.innerHTML = ''
    scene = new THREE.Scene()
    camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
    engineRefs.scene = scene
    engineRefs.camera = camera
    menu = new MainMenu({ showOnCreate: false })
    menu.show()
  })

  afterEach(() => {
    menu.destroy()
    engineRefs.scene = null
    engineRefs.camera = null
  })

  function openBrowser(): void {
    const index = menu['items'].findIndex((item) => item.id === 'minigames')
    expect(index).toBeGreaterThanOrEqual(0)
    menu.clickIndex(index)
    const browse = menu['items'].findIndex((item) => item.id === 'minigames_browse')
    expect(browse).toBeGreaterThanOrEqual(0)
    menu.clickIndex(browse)
  }

  it('browses the whole 52-game catalogue, not a hand-written subset', () => {
    openBrowser()
    // The catalogue is the owner. The menu's old list had 51 entries (no
    // Cheetahmen) while the screen claimed 52.
    expect(menu['_minigameBrowserRows']).toHaveLength(ALL_ACTION_52_GAMES.length)
    expect(menu['_minigameBrowserRows']).toHaveLength(52)
    // All 52 games are visible on one page — no pagination.
    expect(gameCards()).toHaveLength(52)
  })

  it('replaces the browser overlay when paging instead of stacking a new one', () => {
    openBrowser()
    menu['_renderMinigameBrowserPage'](1)
    menu['_renderMinigameBrowserPage'](2)
    // The old implementation appended a full-screen container per page and never
    // removed the previous one, so this count grew with every page press.
    expect(browserOverlays()).toHaveLength(1)
    expect(menu['_minigameBrowserEl']).not.toBeNull()
  })

  it('sits above the menu chrome, so a card is the element a click lands on', () => {
    openBrowser()
    const overlay = menu['_minigameBrowserEl']
    expect(overlay).not.toBeNull()

    // THE BUG THIS PINS: the overlay was `zIndex: 1000` while the menu root is
    // `OGUI.zMenu` (9000) and paints an opaque full-viewport scrim. The browser
    // rendered visibly UNDERNEATH the menu and every pointer press hit the scrim,
    // so not one of the 52 cards could be clicked. The `.click()` calls elsewhere
    // in this file dispatch straight to the listener and cannot see stacking.
    //
    // happy-dom has no hit testing, so the relationship is asserted against the
    // token that owns the menu's layer. A real browser check is the only proof of
    // the stack itself; this is the guard that keeps the numbers ordered.
    expect(Number(overlay!.style.zIndex)).toBeGreaterThan(OGUI.zMenu)
  })

  it('does not let the menu answer keys behind the open browser', () => {
    openBrowser()
    expect(browserOverlays()).toHaveLength(1)

    // ArrowDown + Enter used to reach the hidden menu: the selection moved to
    // QUICK START and Enter launched a game, tearing the menu and the overlay
    // down from under the player.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))

    expect(menu.isVisible()).toBe(true)
    expect(menu['_minigameActive']).toBe(false)
    expect(browserOverlays()).toHaveLength(1)

    // Escape belongs to the browser while it is open. Without the modal guard it
    // fell through to the menu, which hid the whole front end.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(browserOverlays()).toHaveLength(0)
    expect(menu.isVisible()).toBe(true)
    expect(menu['items'].map((item) => item.id)).toContain('minigames_browse')
  })

  it('reaches every one of the 52 games by paging', () => {
    openBrowser()
    const seen = new Set<string>()
    for (let page = 0; page < menu['_minigameTotalPages']; page++) {
      menu['_renderMinigameBrowserPage'](page)
      for (const card of gameCards()) {
        seen.add(card.dataset.gameId as string)
      }
    }
    expect([...seen].sort()).toEqual(ALL_ACTION_52_GAMES.map((entry) => entry.id).sort())
  })

  it('launches a game into the scene, ticks it, and gives the menu back on Escape', () => {
    openBrowser()
    const card = document.querySelector<HTMLElement>('[data-game-id="q1_fire_breathers"]')
    expect(card).not.toBeNull()
    card!.click()

    const stage = scene.children.find((child) => child.name === 'minigame_stage')
    expect(stage).toBeDefined()
    expect(stage!.children.length).toBeGreaterThan(0)
    // The menu is out of the way and the game is a real active harness session.
    expect(menu.isVisible()).toBe(false)
    const harness = menu['_minigameHarness'] as MinigameHarness | null
    expect(harness).not.toBeNull()
    expect(harness!.getActiveId()).toBe('q1_fire_breathers')
    expect(menu['_minigameActive']).toBe(true)
    expect(menu['renderer'].setFooter).toHaveBeenCalledWith(
      expect.stringContaining('Fire Breathers'),
    )
    // The menu is hidden for the whole session, so the footer is invisible: the
    // hint that actually tells the player the way out has to be its own element.
    const hint = document.querySelector('#minigame-hint')
    expect(hint).not.toBeNull()
    expect(hint!.textContent).toContain('ESC')
    const entry = ALL_ACTION_52_GAMES.find((game) => game.id === 'q1_fire_breathers')
    expect(entry).toBeDefined()
    expect(document.querySelector('#minigame-feature')?.textContent)
      .toBe(requireFeature(entry!.feature).summary)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(menu['_minigameActive']).toBe(false)
    expect(menu['_minigameHarness']).toBeNull()
    expect(scene.children.find((child) => child.name === 'minigame_stage')).toBeUndefined()
    expect(menu.isVisible()).toBe(true)
    expect(document.querySelector('#minigame-hint')).toBeNull()
  })

  it('renders minigames while freezing and then restoring the engine loop', () => {
    const loopWasRunning = EngineRuntimeApi.isEngineLoopRunning()
    const previousTimeScale = EngineRuntimeApi.getEngineTimeScale()
    expect(loopWasRunning).toBe(false)

    openBrowser()
    document.querySelector<HTMLElement>('[data-game-id="q1_fire_breathers"]')!.click()

    expect(EngineRuntimeApi.isEngineLoopRunning()).toBe(true)
    expect(EngineRuntimeApi.getEngineTimeScale()).toBe(0)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(EngineRuntimeApi.isEngineLoopRunning()).toBe(loopWasRunning)
    expect(EngineRuntimeApi.getEngineTimeScale()).toBe(previousTimeScale)
  })

  it('tears the live game down when the menu is hidden or destroyed', () => {
    openBrowser()
    document.querySelector<HTMLElement>('[data-game-id="q2_chill_out"]')!.click()
    expect(menu['_minigameActive']).toBe(true)

    menu.hide()
    menu.show()
    expect(menu['_minigameActive']).toBe(false)
    expect(scene.children.find((child) => child.name === 'minigame_stage')).toBeUndefined()

    // And a destroyed menu leaves neither a scene group nor an overlay behind.
    openBrowser()
    menu.destroy()
    expect(browserOverlays()).toHaveLength(0)
    expect(scene.children.find((child) => child.name === 'minigame_stage')).toBeUndefined()
  })

  it('mounts the stage on the real launch path and gives the camera and the fog back', () => {
    // "Constructed" is not "wired": the stage class is correct on its own, and
    // the way it was useless before was that no live path called `mount()`. This
    // asserts against the menu's own launch, not the class.
    const fog = new THREE.FogExp2(0x223344, 0.02)
    scene.fog = fog
    const maskBefore = camera.layers.mask
    const fovBefore = camera.fov

    openBrowser()
    document.querySelector<HTMLElement>('[data-game-id="q1_fire_breathers"]')!.click()

    expect(camera.layers.mask).toBe(1 << MINIGAME_STAGE_LAYER)
    // The world's fog is rewritten every frame by the day/night pass, so the
    // stage suspends it and bakes the fade into the apron instead.
    expect(scene.fog).toBeNull()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(camera.layers.mask).toBe(maskBefore)
    expect(camera.fov).toBe(fovBefore)
    // The very same instance: the world owns that fog object and both
    // `FogEffects` and the editor hold references to it.
    expect(scene.fog).toBe(fog)
  })

  it('stamps the stage layer from the frame loop, so a mesh a game spawns mid-game is drawable', () => {
    // "Wired" is not "ticked". The camera is on layer 9 only, so anything born on
    // layer 0 is invisible; several games create meshes inside `tick` (Fire
    // Breathers respawns every target it destroys). Stamping once at mount would
    // leave those invisible with no error anywhere.
    const frames: FrameRequestCallback[] = []
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => undefined)

    openBrowser()
    document.querySelector<HTMLElement>('[data-game-id="q1_fire_breathers"]')!.click()

    const stage = scene.children.find((child) => child.name === 'minigame_stage')!
    const spawned = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    stage.add(spawned)
    expect(spawned.layers.mask & (1 << MINIGAME_STAGE_LAYER)).toBe(0)

    expect(frames.length).toBeGreaterThan(0)
    frames[frames.length - 1](16)

    expect(spawned.layers.mask & (1 << MINIGAME_STAGE_LAYER)).toBe(1 << MINIGAME_STAGE_LAYER)
  })
})
