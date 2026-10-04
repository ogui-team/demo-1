/**
 * Developer Console Stack Bootstrap (Hazard C topology)
 *
 * `GameConsole` was constructed in exactly one place — `initGameConsole()` at
 * EngineBootstrapper.ts:740, inside `bootstrapEngine()` — and `bootstrapEngine`
 * is reachable only through `Engine.init()`, which has no call site in the app.
 * The live route is `bootstrapMinimalRuntime.ts:26` → `Engine.initCore()` →
 * `bootstrapCoreEngine()`, which binds `gameConsole: null` into the engine
 * context (EngineBootstrapCore.ts:602).
 *
 * So the console did not exist at runtime, in ANY mode. Not a keybinding problem,
 * not a pointer-lock problem, and not specific to horde: there was no `#game-console`
 * element, no `window keydown` listener, and therefore no key — `^`, backquote or
 * anything else — that could have opened it. `registerDeveloperConsoleCommands`
 * made the same dead end visible from the other side: its first statement is
 * `if (!Engine.getConsole()) return;` (registerDeveloperConsoleCommands.ts:116),
 * so not one gameplay command was ever registered. The corroborating string was
 * already in the codebase, unread: "Console unavailable: no GameConsole
 * registered" (AdminPanelController.ts:1621).
 *
 * This module runs during the extended gameplay bootstrap (the mode-aware
 * boundary) and constructs the console.
 *
 * WHY THERE IS NO `bindEngineConsole`
 * ---------------------------------
 * Every sibling stack here binds through an `Engine.bindEngine*Stack` context
 * transition, and this one deliberately does not, because it does not need to:
 * `Engine.getConsole()` is `gameConsole ?? getGameConsole()`
 * (EngineRuntimeApi.ts:1164), so a constructed module singleton is already
 * reachable through the public accessor with the core path's `null` left in
 * place. Adding a binder would be a second source of truth for one object.
 *
 * ORDERING
 * --------
 * Must run before `registerLazyBindings()` (bootstrapClientRuntime.ts:3360),
 * which dynamic-imports `registerDeveloperConsoleCommands`. That import is async,
 * so a console constructed anywhere earlier in `bootstrapRuntime` is in place
 * before the registration's first `Engine.getConsole()` call. Constructing it
 * after that point would silently register nothing, which is the failure this
 * module exists to remove.
 *
 * NOT GATED ON A DEV BUILD — AND THAT IS NOW A DELIBERATE GAP
 * --------------------------------------------------------
 * Unconditional, matching `bootstrapGameplayInputStack`. The command set is cheat
 * commands (`giveall`, `teleport`, `spawnPrefab`), so shipping this to players means
 * shipping a console that can hand out every weapon in the game.
 *
 * The reason it is still unconditional is specific, and it is worth stating precisely so
 * this is a known gap rather than an accident: the console is also the admin panel's
 * console bridge (`executeConsoleCommand`), so gating the OBJECT gates that UI too. The
 * two uses want opposite answers, and separating them is a small piece of work —
 * construct the console unconditionally and gate `registerDeveloperConsoleCommands` on a
 * build flag — which is the fix to apply before a public release, not something to fake
 * here by silently disabling a UI that is currently load-bearing for debugging.
 *
 * WHAT "BEFORE A PUBLIC RELEASE" MEANS HERE: the gate must be an explicit
 * `import.meta.env.DEV`-style check evaluated at registration time, not a URL flag. A
 * runtime flag is a switch the players can flip.
 */

import { GameConsole, initGameConsole } from '@engine/4-runtime/editor/Console';

export interface BootstrapConsoleStackOptions {
  /** Registry that deterministically releases the console's global listeners. */
  teardown: { register: (callback: () => void) => void };
  /**
   * Whether the CHEAT command set may be registered.
   *
   * Separated from constructing the console so the admin panel's console bridge can keep
   * working without also exposing `giveall` and `teleport`. Left unset here, so the
   * current behaviour is unchanged and this is a seam rather than a change.
   */
  allowCheatCommands?: boolean;
}

/**
 * Construct the developer console. Idempotent: `initGameConsole()` returns the
 * existing singleton, so a second call (full bootstrap after this one, or a
 * re-entrant bootstrap phase) reuses the live console instead of attaching a
 * second `#game-console` node and a second `keydown` listener.
 */
export function bootstrapDeveloperConsoleStack(
  options: BootstrapConsoleStackOptions,
): GameConsole {
  const gameConsole = initGameConsole();

  // Constraint 6 — deterministic teardown. `destroy()` releases the window
  // listener and the DOM node, and drops the module singleton so a later
  // bootstrap phase rebuilds a live console instead of handing back the corpse.
  options.teardown.register(() => {
    gameConsole.destroy();
  });

  console.log('[DeveloperConsoleStack] Bound GameConsole at gameplay bootstrap phase');

  return gameConsole;
}
