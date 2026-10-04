import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../../../client/src/engine/ui/MainMenuRenderer', () => {
  const render = vi.fn()
  const show = vi.fn()
  const hide = vi.fn()
  const setAccessoryPanel = vi.fn()
  const setFooter = vi.fn()
  const updateSelection = vi.fn()
  const destroy = vi.fn()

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
      }
      render: typeof render
      show: typeof show
      hide: typeof hide
      setAccessoryPanel: typeof setAccessoryPanel
      setFooter: typeof setFooter
      updateSelection: typeof updateSelection
      destroy: typeof destroy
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

import { MainMenu } from '../../../../client/src/engine/ui/MainMenu'
import { setContext } from '@engine/core/public-api'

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
})
