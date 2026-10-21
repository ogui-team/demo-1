// @vitest-environment happy-dom
//
// The panel is DOM. The suite default is `node` because most files never
// touch the document, and a file that needs a browser and forgets the marker
// fails loudly.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

import {
  createCrashDialog,
  createErrorPanel,
  ERROR_PANEL_ID,
} from '../../../../client/src/4-runtime/ui/ErrorPanel'

function findButton(panel: HTMLElement, label: string): HTMLButtonElement | null {
  const buttons = Array.from(panel.querySelectorAll('button'))
  return buttons.find((button) => button.textContent === label) ?? null
}

describe('createErrorPanel', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('does NOT attach itself to the document before it is shown', () => {
    const panel = createErrorPanel({ onRetry: () => undefined, onReturnToMenu: () => undefined })

    // A factory that returns an object proves nothing: the element has to be
    // IN the document for a player to ever see it.
    expect(document.getElementById(ERROR_PANEL_ID)).toBeNull()
    expect(document.body.contains(panel.element)).toBe(false)
    expect(panel.isVisible()).toBe(false)
  })

  it('reaches the DOM when it is shown', () => {
    const panel = createErrorPanel({ onRetry: () => undefined, onReturnToMenu: () => undefined })

    panel.show('the sim exploded')

    const inDocument = document.getElementById(ERROR_PANEL_ID)
    expect(inDocument).not.toBeNull()
    expect(document.body.contains(panel.element)).toBe(true)
    expect(panel.isVisible()).toBe(true)
    expect(panel.element.style.display).not.toBe('none')
  })

  it('shows the player-facing title and both recovery buttons', () => {
    const panel = createErrorPanel({ onRetry: () => undefined, onReturnToMenu: () => undefined })

    panel.show('the sim exploded')

    const root = document.getElementById(ERROR_PANEL_ID)
    expect(root).not.toBeNull()
    expect(root!.textContent).toContain('Something went wrong')
    expect(findButton(root!, 'Retry')).not.toBeNull()
    expect(findButton(root!, 'Return to menu')).not.toBeNull()
  })

  it('puts the error message on screen as TEXT, not as markup', () => {
    const panel = createErrorPanel({ onRetry: () => undefined, onReturnToMenu: () => undefined })

    panel.show('<img src=x onerror="boom()">')

    const root = document.getElementById(ERROR_PANEL_ID)
    expect(root!.querySelector('img')).toBeNull()
    expect(root!.textContent).toContain('<img src=x')
  })

  it('wires the Retry button to the retry action', () => {
    const onRetry = vi.fn()
    const panel = createErrorPanel({ onRetry, onReturnToMenu: () => undefined })

    panel.show('boom')
    const button = findButton(document.getElementById(ERROR_PANEL_ID)!, 'Retry')
    button!.click()

    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('wires the Return to menu button to the return action', () => {
    const onReturnToMenu = vi.fn()
    const panel = createErrorPanel({ onRetry: () => undefined, onReturnToMenu })

    panel.show('boom')
    const button = findButton(document.getElementById(ERROR_PANEL_ID)!, 'Return to menu')
    button!.click()

    expect(onReturnToMenu).toHaveBeenCalledTimes(1)
  })

  it('disables the button while its action runs, so a double click cannot start two recoveries', async () => {
    let release: (() => void) | null = null
    const onRetry = vi.fn(() => new Promise<void>((resolve) => {
      release = resolve
    }))
    const panel = createErrorPanel({ onRetry, onReturnToMenu: () => undefined })

    panel.show('boom')
    const button = findButton(document.getElementById(ERROR_PANEL_ID)!, 'Retry')!
    button.click()

    await Promise.resolve()
    expect(button.disabled).toBe(true)
    expect(button.textContent).toBe('Retrying')

    button.click()
    expect(onRetry).toHaveBeenCalledTimes(1)

    release!()
    await Promise.resolve()
    await Promise.resolve()
  })

  it('re-enables the button and restores its label when the action FAILS', async () => {
    const onRetry = vi.fn(async () => {
      throw new Error('the retry failed')
    })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const panel = createErrorPanel({ onRetry, onReturnToMenu: () => undefined })

    panel.show('boom')
    const button = findButton(document.getElementById(ERROR_PANEL_ID)!, 'Retry')!
    button.click()

    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(button.disabled).toBe(false)
    expect(button.textContent).toBe('Retry')
    errorSpy.mockRestore()
  })

  it('leaves the document when it is hidden', () => {
    const panel = createErrorPanel({ onRetry: () => undefined, onReturnToMenu: () => undefined })

    panel.show('boom')
    expect(document.getElementById(ERROR_PANEL_ID)).not.toBeNull()

    panel.hide()

    expect(document.getElementById(ERROR_PANEL_ID)).toBeNull()
    expect(panel.isVisible()).toBe(false)
  })

  it('leaves the document when it is destroyed', () => {
    const panel = createErrorPanel({ onRetry: () => undefined, onReturnToMenu: () => undefined })

    panel.show('boom')
    panel.destroy()

    expect(document.getElementById(ERROR_PANEL_ID)).toBeNull()
  })

  it('centres against the VIEWPORT, not against a parent that may change', () => {
    const panel = createErrorPanel({ onRetry: () => undefined, onReturnToMenu: () => undefined })

    // `left: 50%` + `translateX(-50%)` centres against the CONTAINING BLOCK,
    // so an overlay that is re-parented lands somewhere else depending on who
    // re-parented it. A fixed overlay with `left/right: 0` cannot.
    expect(panel.element.style.position).toBe('fixed')
    expect(panel.element.style.left).toBe('0px')
    expect(panel.element.style.right).toBe('0px')
    expect(panel.element.style.transform).toBe('')
  })
})

describe('createCrashDialog', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('builds a title, a headline, a detail and the buttons', () => {
    const dialog = createCrashDialog({
      title: 'Boot failed',
      headline: 'The client could not finish starting.',
      detail: 'Canvas element not found in DOM',
      actions: [{ label: 'Retry boot', onSelect: () => undefined }],
    })

    expect(dialog.element.querySelector('h1')!.textContent).toBe('Boot failed')
    expect(dialog.element.textContent).toContain('The client could not finish starting.')
    expect(dialog.element.textContent).toContain('Canvas element not found in DOM')
    expect(dialog.element.querySelectorAll('button')).toHaveLength(1)
  })

  it('does not attach itself to the document', () => {
    const dialog = createCrashDialog({ title: 'Boot failed', headline: 'nope' })

    expect(document.body.contains(dialog.element)).toBe(false)
  })

  it('renders the detail as text, never as markup', () => {
    const dialog = createCrashDialog({
      title: 'Boot failed',
      headline: 'nope',
      detail: '<b>not bold</b>',
    })

    expect(dialog.element.querySelector('b')).toBeNull()
    expect(dialog.element.textContent).toContain('<b>not bold</b>')
  })

  it('builds a button for every action', () => {
    const dialog = createCrashDialog({
      title: 'Something went wrong',
      headline: 'nope',
      actions: [
        { label: 'Retry', onSelect: () => undefined },
        { label: 'Return to menu', onSelect: () => undefined },
      ],
    })

    const labels = Array.from(dialog.element.querySelectorAll('button')).map((button) => button.textContent)
    expect(labels).toEqual(['Retry', 'Return to menu'])
  })
})
