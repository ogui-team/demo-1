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

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { bootstrapDeveloperConsoleStack } from '@engine/4-runtime/runtime/bootstrap/bootstrapConsoleStack'
import { getGameConsole, isConsoleOpen } from '@engine/4-runtime/editor/Console'
import { getConsole } from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi'

/**
 * `getConsole` is imported from `EngineRuntimeApi` rather than the `Engine`
 * facade, but it is the same function: `Engine.ts` re-exports
 * `EngineRuntimeApi` wholesale (`export * from './EngineRuntimeApi'`), and
 * `registerDeveloperConsoleCommands.ts:2` calls `Engine.getConsole()` — the
 * exact call whose null return value silently unregistered every command.
 */

/**
 * The console did not exist at runtime, in any mode.
 *
 * `GameConsole` was only ever constructed on the never-called full bootstrap path
 * (`EngineBootstrapper.ts:740`, reachable only via `Engine.init()`), and the live
 * route binds `gameConsole: null` (`EngineBootstrapCore.ts:602`). With no console
 * there was no DOM node, no `keydown` listener, and no key that could open one —
 * and `registerDeveloperConsoleCommands` bailed on its first line, so not one
 * gameplay command (`giveall`, `teleport`, `gas_*`) was ever registered either.
 *
 * These tests pin the wiring that fixes it, because every part of it is
 * individually invisible: the console being absent fails silently, the command
 * registration bails silently, and the symptom is a keypress that does nothing.
 */

const teardown: { register: (cb: () => void) => void; callbacks: (() => void)[] } = {
  register: (cb) => { teardown.callbacks.push(cb) },
  callbacks: [],
}

/** Fire a keydown the way the browser does, on the window the console listens on. */
function press(code: string, init: KeyboardEventInit = {}): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, ...init }))
}

/**
 * Fire a keydown on the console's text input, the way a real keystroke arrives:
 * targeted at the focused element and BUBBLING.
 *
 * `bubbles: true` is the whole point. The bug this reproduces only exists in the
 * bubbling path — an input handler that stopped propagation kept the event from
 * ever reaching the console's own window-level key handling, so Enter did nothing.
 * A non-bubbling event would sail through both the old and the new code and the
 * test would pass without testing anything.
 */
function typeInConsoleInput(key: string, value?: string): void {
  const input = document.querySelector<HTMLInputElement>('#game-console input')
  expect(input).not.toBeNull()
  if (value !== undefined) input!.value = value
  input!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

/** Run teardown the way `Engine.stop()` / `__reloadPhase` does. */
function runTeardown(): void {
  for (const cb of teardown.callbacks.splice(0)) cb()
}

describe('developer console bootstrap', () => {
  beforeEach(() => { teardown.callbacks = [] })

  afterEach(() => {
    runTeardown()
    // Belt and braces: a test that failed mid-assertion must not leave a live
    // window listener behind for the next file in the run.
    getGameConsole()?.destroy()
  })

  it('constructs a console and attaches it to the document', () => {
    expect(getGameConsole()).toBeNull()

    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })

    expect(gameConsole).not.toBeNull()
    expect(document.querySelector('#game-console')).not.toBeNull()
  })

  it('makes the console reachable through Engine.getConsole()', () => {
    // THE load-bearing assertion. The live boot route binds `gameConsole: null`
    // into the engine context, and `registerDeveloperConsoleCommands` opens with
    // `if (!Engine.getConsole()) return;` — so this fallback
    // (`gameConsole ?? getGameConsole()`) is the only reason the command
    // registration can see a console at all. A bootstrap module that constructed
    // the console without binding it would pass every other test here and still
    // register nothing.
    expect(getConsole()).toBeNull()

    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })

    expect(getConsole()).toBe(gameConsole)
  })

  it('is idempotent, so a re-entrant bootstrap does not double-attach', () => {
    const first = bootstrapDeveloperConsoleStack({ teardown })
    const second = bootstrapDeveloperConsoleStack({ teardown })

    expect(second).toBe(first)
    // Two nodes here would mean two keydown listeners toggling each other, which
    // reads as a console that opens and instantly closes again.
    expect(document.querySelectorAll('#game-console')).toHaveLength(1)
  })

  it('opens on Digit0 and prints the hint that names the help command', () => {
    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })
    expect(gameConsole.isOpen()).toBe(false)

    press('Digit0')

    expect(isConsoleOpen()).toBe(true)
    const printed = gameConsole.getLines().map((line) => line.text).join('\n')
    expect(printed).toContain('help')
  })

  it('ignores Digit0 with a modifier, so AltGr+0 does not toggle it', () => {
    // On a German layout `^` is AltGr+0, which Windows reports as Ctrl+Alt.
    // Matching the physical code without excluding modifiers would make every
    // AltGr digit combination open the console.
    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })

    press('Digit0', { ctrlKey: true })
    press('Digit0', { altKey: true })
    press('Digit0', { shiftKey: true })

    expect(gameConsole.isOpen()).toBe(false)
  })

  it('submits on Enter typed into the input', () => {
    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })
    press('Digit0')

    typeInConsoleInput('g', 'gas_list')
    typeInConsoleInput('Enter')

    const printed = gameConsole.getLines().map((line) => line.text)
    expect(printed).toContain('> gas_list')
    // Submitted, so the field is cleared for the next command.
    const input = document.querySelector<HTMLInputElement>('#game-console input')
    expect(input!.value).toBe('')
  })

  it('reports unknown commands typed into the input rather than swallowing them', () => {
    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })
    press('Digit0')

    typeInConsoleInput('n', 'no_such_command')
    typeInConsoleInput('Enter')

    const printed = gameConsole.getLines().map((line) => line.text).join('\n')
    expect(printed).toContain('Unknown command: "no_such_command"')
  })

  it('walks the command history with the arrow keys from the input', () => {
    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })
    press('Digit0')
    const input = document.querySelector<HTMLInputElement>('#game-console input')!

    typeInConsoleInput('Enter') // empty: records nothing
    typeInConsoleInput('v', 'version')
    typeInConsoleInput('Enter')
    expect(gameConsole.run('help')).toContain('help')
    gameConsole.clearLines()

    typeInConsoleInput('ArrowUp')
    expect(input.value).toBe('version')
    typeInConsoleInput('ArrowDown')
    expect(input.value).toBe('')
  })

  it('closes on Escape from the input', () => {
    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })
    press('Digit0')
    expect(gameConsole.isOpen()).toBe(true)

    typeInConsoleInput('Escape')

    expect(gameConsole.isOpen()).toBe(false)
  })

  it('does not leak typed characters to the game input stack', () => {
    bootstrapDeveloperConsoleStack({ teardown })
    press('Digit0')

    // The game input stack listens on `window`. A console that let a `w` through
    // would move the player while they are typing a command.
    //
    // BOTH PHASES, because this test previously only registered a bubble listener and
    // therefore only proved half the claim. The half it missed is the half that broke:
    // a CAPTURE-phase `window` listener runs before the event reaches the input, so the
    // console's own `stopPropagation()` cannot stop it. The `P` play/editor toggle is
    // registered that way, and typing `p` tore the player out of the horde and into
    // the editor. What protects against that is not anything the console does — it is
    // `isTextEntryTarget()` being asked by each global handler, so the capture case is
    // covered in `TextEntryTargetGuard.test.ts`. This test records the phase here so a
    // future reader does not mistake the console for the thing that fixed it.
    const leakedBubble = vi.fn()
    const leakedCapture = vi.fn()
    window.addEventListener('keydown', leakedBubble)
    window.addEventListener('keydown', leakedCapture, true)
    try {
      typeInConsoleInput('w')
    } finally {
      window.removeEventListener('keydown', leakedBubble)
      window.removeEventListener('keydown', leakedCapture, true)
    }

    expect(leakedBubble).not.toHaveBeenCalled()
    // Expected to HAVE fired: this is the phase the console cannot block, and the
    // assertion exists so that the reason it is harmless is a visible fact rather than
    // an assumption — the capture handler asks `isTextEntryTarget` and returns.
    expect(leakedCapture).toHaveBeenCalled()
  })

  it('leaves the weapon-slot digits to the combat system', () => {
    // Digit1-9 are inventory slots (`RuntimeAuxiliaryAssembly`); the console must
    // not have quietly claimed one.
    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })

    press('Digit1')
    press('Digit9')

    expect(gameConsole.isOpen()).toBe(false)
  })

  it('lists registered commands under help, and accepts a leading slash', () => {
    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })
    gameConsole.register('giveall', 'Give every weapon and item: giveall [playerId]', () => 'gave everything')

    const bare = gameConsole.run('help')
    const slashed = gameConsole.run('/help')

    // `giveall` must appear in the listing, and `/help` must resolve to the same
    // command: the hint tells people to type "help", but a slash is how half of
    // all consoles are typed, and it used to answer `Unknown command: "/help"`.
    expect(bare).toContain('giveall')
    expect(slashed).toContain('giveall')
  })

  it('reports unknown commands rather than failing silently', () => {
    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })
    expect(gameConsole.run('giveall')).toContain('Unknown command')
  })

  it('separates reserved names from working ones in the listing', () => {
    const gameConsole = bootstrapDeveloperConsoleStack({ teardown })
    const listing = gameConsole.run('help')

    // `list`/`mode`/`setpos` are reserved placeholders. Listing them in the same
    // tone as working commands is what used to send people into dead ends.
    expect(listing).toContain('Reserved, not implemented yet')
    expect(listing).toContain('setpos')
  })

  it('releases the singleton on teardown so the next boot rebuilds a live console', () => {
    const first = bootstrapDeveloperConsoleStack({ teardown })
    runTeardown()

    expect(first.isOpen()).toBe(false)
    expect(getGameConsole()).toBeNull()
    expect(document.querySelector('#game-console')).toBeNull()

    // The hot-reload path re-runs the bootstrap phases. Without the singleton
    // release, `initGameConsole()` would hand back the destroyed instance and the
    // console would be silently dead again — the original bug, one reload later.
    const second = bootstrapDeveloperConsoleStack({ teardown })
    press('Digit0')
    expect(second.isOpen()).toBe(true)
  })
})
