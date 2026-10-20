import { InputContextManager } from '../../client/src/1-kernel/core/InputContextManager'

describe('InputContextManager', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    if ('exitPointerLock' in document) {
      ;(document as any).exitPointerLock = vi.fn()
    }
  })

  it('switches active context and resolves waiting promises', async () => {
    const manager = new InputContextManager()
    const promise = manager.waitForContext('game')

    manager.setActiveContext('game')
    await expect(promise).resolves.toBeUndefined()
    expect(manager.getActiveContext()).toBe('game')
    expect(manager.getDiagnostics().activeContext).toBe('game')
  })

  it('does not request pointer lock when no active play context exists', () => {
    const manager = new InputContextManager()
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)

    expect(manager.requestPointerLock(canvas)).toBe(false)
    expect(manager.tryLock(canvas)).toBe(false)
  })

  it('tries to lock pointer when play context is active', () => {
    const manager = new InputContextManager()
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)
    const requestLock = vi.fn()
    ;(canvas as any).requestPointerLock = requestLock
    Object.defineProperty(navigator, 'webdriver', { configurable: true, value: false })

    manager.setActiveContext('game')
    expect(manager.tryLock(canvas)).toBe(true)
    expect(requestLock).toHaveBeenCalled()
  })

  it('cleans up pending wait promises with rejection', async () => {
    const manager = new InputContextManager()
    const promise = manager.waitForContext('ui')

    manager.cleanup()
    await expect(promise).rejects.toThrow('InputContextManager cleaned up')
    expect(manager.getDiagnostics().pendingContextWaits).toBe(0)
  })
})
