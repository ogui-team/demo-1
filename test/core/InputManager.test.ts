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

import { InputManager } from '../../client/src/1-kernel/core/InputManager'
import { InputRouter } from '../../client/src/1-kernel/core/InputRouter'

// InputRouter is a class with private state, so a fake cannot `implements` it.
// Pick the public surface InputManager actually drives: that keeps the
// "the fake covers the interface" guarantee without inheriting the real one.
type FakeRouterSurface = Pick<
  InputRouter,
  | 'handleKeyDown'
  | 'handleKeyUp'
  | 'handlePointerDown'
  | 'handlePointerMove'
  | 'handlePointerUp'
  | 'handleDoubleClick'
  | 'handleWheel'
  | 'handlePointerLockChange'
>

class FakeRouter implements FakeRouterSurface {
  handleKeyDown = vi.fn(() => true)
  handleKeyUp = vi.fn(() => true)
  handlePointerDown = vi.fn(() => true)
  handlePointerMove = vi.fn(() => true)
  handlePointerUp = vi.fn(() => true)
  handleDoubleClick = vi.fn(() => true)
  handleWheel = vi.fn(() => true)
  handlePointerLockChange = vi.fn()
}

describe('InputManager', () => {
  let router: any
  let manager: InputManager

  beforeEach(() => {
    document.body.innerHTML = ''
    router = new FakeRouter()
    manager = new InputManager(router)
  })

  it('enables and disables correctly and emits diagnostics', () => {
    manager.enable()
    expect(manager.getDiagnostics().active).toBe(true)

    manager.disable()
    expect(manager.getDiagnostics().active).toBe(false)
  })

  it('dispatches events through the router when enabled', () => {
    manager.enable()
    const keydown = new KeyboardEvent('keydown')
    window.dispatchEvent(keydown)
    expect(router.handleKeyDown).toHaveBeenCalled()

    const mouseDown = new MouseEvent('mousedown', { bubbles: true })
    window.dispatchEvent(mouseDown)
    expect(router.handlePointerDown).toHaveBeenCalled()

    manager.dispose()
    expect(manager.getDiagnostics().active).toBe(false)
  })

  it('rebinds safely after disable without duplicating listeners', () => {
    manager.enable()
    manager.disable()
    manager.enable()

    window.dispatchEvent(new KeyboardEvent('keydown'))
    expect(router.handleKeyDown).toHaveBeenCalledTimes(1)

    manager.dispose()
    manager.enable()
    window.dispatchEvent(new KeyboardEvent('keydown'))
    expect(router.handleKeyDown).toHaveBeenCalledTimes(1)
  })
})
