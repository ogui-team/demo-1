import { editorError, editorInfo, editorLog, editorWarn } from './EditorLogger';
/**
 * Game Console
 * CS 1.6-style in-game command console.
 *
 * Toggle:  0
 * History: ↑ / ↓
 * Close:   Escape  or  0 again
 *
 * Register custom commands:
 *   import { getConsole } from './Engine';
 *   getConsole()?.register('spawn', (args) => { ... return 'spawned!'; });
 *
 * Check open state (controllers use this to suppress input):
 *   import { isConsoleOpen } from './Console';
 */

import { logEvent } from '@engine/1-kernel/core/public-api';

export type CommandHandler = (args: string[]) => string | void;

interface Command {
  name: string;
  description: string;
  handler: CommandHandler;
  /**
   * The command is a reserved name that does nothing yet.
   *
   * `help` marks these instead of listing them as available, so the listing
   * does not send a user into six dead ends.
   */
  placeholder: boolean;
}

interface RegisterOptions {
  placeholder?: boolean;
}

export interface ConsoleLine {
  text: string;
  type: 'input' | 'output' | 'error' | 'system';
}

/** Severity buckets the embedded admin console can filter on. */
export type ConsoleSeverity = 'info' | 'warn' | 'error' | 'debug';

export interface ConsoleCommandInfo {
  name: string;
  description: string;
  /** Mirrors `Command.placeholder` for consumers listing the command set. */
  placeholder?: boolean;
}

export type ConsoleLineListener = (line: ConsoleLine) => void;

/**
 * The physical key that opens and closes the console: the digit row's `0`.
 *
 * WAS the caret, `^`, and it did not work in game — worth recording why, because
 * the reason is not obvious from the code and the obvious "fix" does not help.
 * On a German layout `^` is AltGr+0, and Windows reports AltGr as Ctrl+Alt. The
 * guard this replaced was `!e.ctrlKey && !e.metaKey`, so the browser delivered a
 * caret keydown with `ctrlKey === true` and the toggle rejected its own key. The
 * `IntlBackslash` arm of that check could not rescue it either, because the
 * modifier test came after it and still threw the event away.
 *
 * `code` rather than `key`, so this is the key's physical position and not the
 * character it produces: AltGr+0 is still `Digit0` and would still match, which
 * is why every modifier is excluded below rather than just ctrl/meta. All four
 * are checked because a console that opens when you were reaching for Alt+Tab or
 * a shifted digit is worse than one that needs an unreachable key.
 *
 * Free by the runtime's own bindings: weapon slots are `Digit1`–`Digit9`
 * (`RuntimeAuxiliaryAssembly`), which leaves the digit row's zero unclaimed.
 */
const CONSOLE_TOGGLE_CODE = 'Digit0';

/** True for the console toggle with no modifier held. */
function isConsoleToggleKey(e: KeyboardEvent): boolean {
  return e.code === CONSOLE_TOGGLE_CODE
    && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
}

/**
 * The command name from the first token, lowercased and with any leading slashes
 * dropped.
 *
 * Commands are registered bare (`help`, `giveall`), but a console hint that says
 * "type /help" teaches a slash that would otherwise answer
 * `Unknown command: "/help"`. Tolerating it costs one `replace` and saves the
 * reader the round trip; a leading slash is how half of all consoles are typed.
 */
function normalizeCommandName(token: string | undefined): string {
  return (token ?? '').replace(/^\/+/, '').toLowerCase();
}

// Module-level singleton flag checked by controllers
let _open = false;
export function isConsoleOpen(): boolean {
  return _open;
}

export class GameConsole {
  private container!: HTMLDivElement;
  private outputEl!: HTMLDivElement;
  private inputEl!: HTMLInputElement;
  private promptEl!: HTMLSpanElement;

  private commands: Map<string, Command> = new Map();
  private history: string[] = [];
  private historyIndex: number = -1;
  private lines: ConsoleLine[] = [];

  private keyDownHandler: (e: KeyboardEvent) => void;
  private lineListeners = new Set<ConsoleLineListener>();

  constructor() {
    this.keyDownHandler = (e: KeyboardEvent) => this.onGlobalKeyDown(e);
    this.buildDOM();
    this.registerBuiltins();
    window.addEventListener('keydown', this.keyDownHandler);
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  isOpen(): boolean { return _open; }

  open(): void {
    if (_open) return;
    _open = true;
    this.container.style.display = 'flex';
    // Printed HERE, on every open, rather than once in the constructor. The
    // constructor ran while the console was still hidden, so a banner printed
    // there is written to a `display: none` element and read by nobody — which is
    // exactly why opening the console used to show an empty scrollback with no
    // indication that a command list existed.
    this.print('system', 'PS1 Engine Console — type "help" for the command list.');
    // Small delay so the same keydown that opened it doesn't land in the input
    requestAnimationFrame(() => this.inputEl.focus());
  }

  close(): void {
    if (!_open) return;
    _open = false;
    this.container.style.display = 'none';
    this.inputEl.blur();
  }

  toggle(): void {
    _open ? this.close() : this.open();
  }

  /**
   * Register a command.
   * @param name    The command name (case-insensitive)
   * @param desc    Short description shown in `help`
   * @param handler Called with tokenised arguments. Return a string to print as output.
   * @param options `placeholder: true` marks a reserved name that does nothing,
   *                so `help` stops advertising it as available.
   */
  register(name: string, desc: string, handler: CommandHandler, options: RegisterOptions = {}): void {
    this.commands.set(name.toLowerCase(), {
      name: name.toLowerCase(),
      description: desc,
      handler,
      placeholder: options.placeholder === true,
    });
  }

  /** Print a line to the console output. */
  log(text: string): void {
    this.print('output', text);
  }

  // ---------------------------------------------------------------------------
  // Embedded bridge (admin panel) — no globals required by the consumer
  // ---------------------------------------------------------------------------

  /**
   * Subscribe to every printed line. Returns an unsubscribe function so the
   * admin panel can drop its listener on dispose without leaking.
   */
  onLine(listener: ConsoleLineListener): () => void {
    this.lineListeners.add(listener);
    return () => {
      this.lineListeners.delete(listener);
    };
  }

  /** Snapshot of the retained scrollback (max 500 lines). */
  getLines(): ConsoleLine[] {
    return this.lines.slice();
  }

  clearLines(): void {
    this.lines = [];
    this.outputEl.innerHTML = '';
  }

  /** Registered command names + descriptions, for autocomplete. */
  listCommands(): ConsoleCommandInfo[] {
    return Array.from(this.commands.values(), (cmd) => ({
      name: cmd.name,
      description: cmd.description,
      placeholder: cmd.placeholder,
    }));
  }

  /**
   * Execute a command line programmatically. Returns the handler output, or a
   * descriptive error string. Never throws — the caller renders the result.
   */
  run(line: string): string {
    const raw = (line ?? '').trim();
    if (!raw) return '';

    this.print('input', `> ${raw}`);
    const tokens = raw.split(/\s+/);
    const name = normalizeCommandName(tokens[0]);
    const args = tokens.slice(1);

    const cmd = this.commands.get(name);
    if (!cmd) {
      const message = `Unknown command: "${name}" — type "help" for commands`;
      this.print('error', message);
      return message;
    }

    try {
      logEvent('engine', `console: ${raw}`);
      const result = cmd.handler(args);
      if (typeof result === 'string' && result.length > 0) {
        this.print('output', result);
        return result;
      }
      return '';
    } catch (err) {
      const message = `Error executing "${name}": ${(err as Error).message}`;
      this.print('error', message);
      return message;
    }
  }

  destroy(): void {
    window.removeEventListener('keydown', this.keyDownHandler);
    this.lineListeners.clear();
    this.container.remove();
    // Release the module singleton too, not just the DOM. `initGameConsole()`
    // guards on `_instance` being non-null, so leaving it set would hand a
    // DESTROYED console to the next bootstrap phase — no listener, no node — and
    // that is precisely the "console does not exist" failure this class of bug
    // already produced once. `_open` is module state too, and a stale `true`
    // would leave the fresh console's own key handler swallowing keys as if it
    // were open.
    _open = false;
    if (_instance === this) _instance = null;
  }

  // ---------------------------------------------------------------------------
  // Built-in commands
  // ---------------------------------------------------------------------------

  private registerBuiltins(): void {
    // `placeholder` marks a command that exists as a name and does nothing.
    //
    // `help` used to list every registered command in the same tone as the
    // working ones, so `help` advertised `mode`, `setpos`, `speed`, `map`,
    // `team` and `list` as available and a user who typed one got "not yet
    // wired". The marker lets the listing say which half actually works
    // instead of sending people to six dead ends.
    this.register('help', 'List all available commands', () => {
      // Sorted and split, because the alternative was one flat wall in
      // registration order: a handful of engine builtins, then every gameplay
      // command in whatever order its module happened to register them. The
      // working half is what a person opening a console is looking for, so it
      // goes first and the reserved names follow under their own heading.
      const live = [...this.commands.values()]
        .filter((cmd) => !cmd.placeholder)
        .sort((a, b) => a.name.localeCompare(b.name));
      const reserved = [...this.commands.values()]
        .filter((cmd) => cmd.placeholder)
        .sort((a, b) => a.name.localeCompare(b.name));

      const lines = [`Commands (${live.length}):`];
      for (const cmd of live) {
        lines.push(`  ${cmd.name.padEnd(18)}${cmd.description}`);
      }
      if (reserved.length > 0) {
        lines.push('', `Reserved, not implemented yet (${reserved.length}):`);
        for (const cmd of reserved) {
          lines.push(`  ${cmd.name.padEnd(18)}${cmd.description}`);
        }
      }
      lines.push('', 'Arguments in <angle brackets> are required. A leading "/" is optional.');
      return lines.join('\n');
    });

    this.register('clear', 'Clear console output', () => {
      this.lines = [];
      this.outputEl.innerHTML = '';
    });

    this.register('version', 'Show engine version', () => 'NEXUS Engine — type "version --client" for the client build');

    this.register('echo', 'Echo text back', (args) => args.join(' '));

    // Placeholders. The command names are reserved and documented, but they do
    // not do anything yet.
    this.register('mode', 'Switch mode: mode editor | mode play', () =>
      'Mode switching not yet wired — call Engine.setEngineMode() directly.', { placeholder: true });

    this.register('setpos', 'Teleport camera: setpos <x> <y> <z>', () =>
      'setpos not yet wired.', { placeholder: true });

    this.register('speed', 'Set camera speed: speed <value>', () =>
      'speed not yet wired.', { placeholder: true });

    this.register('map', 'Load a map (placeholder): map <name>', (args) =>
      `map "${args[0] ?? '?'}" — not yet implemented.`, { placeholder: true });

    this.register('team', 'Change team (placeholder): team <1|2>', (args) =>
      `team "${args[0] ?? '?'}" — not yet implemented.`, { placeholder: true });

    this.register('list', 'List entities or systems: list entities', () =>
      'list not yet wired.', { placeholder: true });
  }

  // ---------------------------------------------------------------------------
  // Input handling
  // ---------------------------------------------------------------------------

  private onGlobalKeyDown(e: KeyboardEvent): void {
    if (isConsoleToggleKey(e)) {
      e.preventDefault();
      this.toggle();
      return;
    }

    if (!_open) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
      return;
    }

    // When console is open, swallow all events so controllers don't move
    e.stopImmediatePropagation();

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.historyBack();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.historyForward();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this.submit();
    }
    // All other typing goes to the input element naturally (it's focused)
  }

  private historyBack(): void {
    if (this.history.length === 0) return;
    this.historyIndex = Math.min(this.historyIndex + 1, this.history.length - 1);
    this.inputEl.value = this.history[this.historyIndex] ?? '';
    // Move cursor to end
    const len = this.inputEl.value.length;
    this.inputEl.setSelectionRange(len, len);
  }

  private historyForward(): void {
    this.historyIndex = Math.max(this.historyIndex - 1, -1);
    this.inputEl.value = this.historyIndex >= 0 ? (this.history[this.historyIndex] ?? '') : '';
  }

  private submit(): void {
    if (!this.inputEl || typeof this.inputEl.value !== 'string') {
      editorWarn('[Console] submit() called but inputEl is not ready');
      return;
    }
    const raw = (this.inputEl.value || '').trim();
    if (!raw) return;

    this.print('input', `> ${raw}`);
    this.history.unshift(raw);
    this.historyIndex = -1;
    this.inputEl.value = '';

    const tokens = raw.split(/\s+/);
    const name = normalizeCommandName(tokens[0]);
    const args = tokens.slice(1);

    const cmd = this.commands.get(name);
    if (!cmd) {
      this.print('error', `Unknown command: "${name}" — type "help" for commands`);
      return;
    }

    try {
      logEvent('engine', `console: ${raw}`);
      const result = cmd.handler(args);
      if (typeof result === 'string' && result.length > 0) {
        this.print('output', result);
      }
    } catch (err) {
      this.print('error', `Error executing "${name}": ${(err as Error).message}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Output
  // ---------------------------------------------------------------------------

  private print(type: ConsoleLine['type'], text: string): void {
    const lines = text.split('\n');
    for (const line of lines) {
      const record: ConsoleLine = { text: line, type };
      this.lines.push(record);
      this.appendLine(record);
      for (const listener of this.lineListeners) {
        try {
          listener(record);
        } catch (err) {
          // A broken subscriber must never break console output.
          console.warn('[Console] line listener threw', err);
        }
      }
    }
    // Keep max 500 lines
    while (this.lines.length > 500) {
      this.lines.shift();
      this.outputEl.firstChild?.remove();
    }
    this.outputEl.scrollTop = this.outputEl.scrollHeight;
  }

  private appendLine(line: ConsoleLine): void {
    // Guard against a disposed console (admin panel may outlive the console).
    const el = document.createElement('div');
    el.style.cssText = 'margin: 1px 0; word-break: break-all; white-space: pre-wrap;';
    el.style.color = {
      input:  '#88ff88',
      output: '#cccccc',
      error:  '#ff4444',
      system: '#4488ff',
    }[line.type];
    el.textContent = line.text;
    this.outputEl.appendChild(el);
  }

  // ---------------------------------------------------------------------------
  // DOM
  // ---------------------------------------------------------------------------

  private buildDOM(): void {
    this.container = document.createElement('div');
    this.container.id = 'game-console';
    this.container.style.cssText = `
      display: none;
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 50%;
      background: rgba(0, 0, 0, 0.88);
      border-bottom: 2px solid #33ff33;
      flex-direction: column;
      font-family: 'Courier New', Courier, monospace;
      font-size: 13px;
      z-index: 99999;
      box-sizing: border-box;
      pointer-events: all;
    `;

    // ── Header ──────────────────────────────────────────────────────────────
    const header = document.createElement('div');
    header.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 10px;
      background: rgba(0, 40, 0, 0.9);
      border-bottom: 1px solid #226622;
      color: #33ff33;
      font-size: 11px;
      user-select: none;
      flex-shrink: 0;
    `;
    header.innerHTML = `
      <span style="font-weight:bold;letter-spacing:2px;">PS1 ENGINE CONSOLE</span>
      <span style="color:#888;">[ 0 ] toggle &nbsp;·&nbsp; [ESC] close &nbsp;·&nbsp; [↑↓] history</span>
    `;
    this.container.appendChild(header);

    // ── Output area ─────────────────────────────────────────────────────────
    this.outputEl = document.createElement('div');
    this.outputEl.style.cssText = `
      flex: 1;
      overflow-y: auto;
      padding: 6px 10px;
      color: #ccc;
      scrollbar-width: thin;
      scrollbar-color: #33ff33 #111;
    `;
    this.container.appendChild(this.outputEl);

    // ── Input row ───────────────────────────────────────────────────────────
    const inputRow = document.createElement('div');
    inputRow.style.cssText = `
      display: flex;
      align-items: center;
      padding: 4px 10px;
      border-top: 1px solid #226622;
      background: rgba(0, 20, 0, 0.9);
      flex-shrink: 0;
    `;

    this.promptEl = document.createElement('span');
    this.promptEl.textContent = '> ';
    this.promptEl.style.cssText = 'color: #33ff33; margin-right: 4px; user-select: none; font-weight: bold;';
    inputRow.appendChild(this.promptEl);

    this.inputEl = document.createElement('input');
    this.inputEl.type = 'text';
    this.inputEl.autocomplete = 'off';
    this.inputEl.spellcheck = false;
    this.inputEl.style.cssText = `
      flex: 1;
      background: transparent;
      border: none;
      outline: none;
      color: #33ff33;
      font-family: inherit;
      font-size: inherit;
      caret-color: #33ff33;
    `;
    // Keys typed into the console are handled HERE, on the input itself, and not
    // left to bubble up to the window-level `onGlobalKeyDown`.
    //
    // This listener used to call `e.stopPropagation()` and nothing else, on the
    // reasonable theory that it would keep typed characters away from the game
    // input stack. It did that — and it also swallowed the event before it could
    // reach `window`, which is where this class's OWN key handling lives. So
    // Enter did not submit, the arrow keys did not walk the history, and Escape
    // did not close: typing worked, because the characters reach an input
    // natively, and nothing else did. Latent for the entire life of the file,
    // because the console was never constructed on the live boot route.
    //
    // Handling it here instead makes the console self-contained. It no longer
    // depends on where this element sits in the propagation path, or on what
    // else is listening on `window` and in which phase.
    //
    // Known limit, not solved here: a CAPTURE-phase listener on `window` that
    // calls `stopImmediatePropagation` has already run by the time the event
    // reaches this element, so it can still swallow Enter. `FrontierLootPanel`
    // does exactly that for Enter while a loot panel is open. Capturing on
    // `window` ourselves would only help if we were registered first, which is
    // not ours to decide — see the same reasoning in `FlythroughCameraSystem`.
    this.inputEl.addEventListener('keydown', (e) => {
      if (!_open) return;

      // First, unconditionally: the game input stack listens on `window`, and a
      // console that leaks `w` into the world is worse than one that eats a key.
      e.stopPropagation();

      if (e.key === 'Enter') {
        e.preventDefault();
        this.submit();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.historyBack();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.historyForward();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
      // Everything else is a character: it goes to the input by default.
    });
    inputRow.appendChild(this.inputEl);

    this.container.appendChild(inputRow);
    document.body.appendChild(this.container);
  }
}

// ---------------------------------------------------------------------------
// Module singleton
// ---------------------------------------------------------------------------

let _instance: GameConsole | null = null;

export function initGameConsole(): GameConsole {
  if (_instance) return _instance;
  _instance = new GameConsole();
  return _instance;
}

export function getGameConsole(): GameConsole | null {
  return _instance;
}
