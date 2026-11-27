/**
 * ScriptSource
 * ============
 * Turns author-written JavaScript TEXT into a `Script` the `ScriptingSystem`
 * can run.
 *
 * WHY THIS EXISTS
 * ───────────────
 * `ScriptingSystem` already had a full lifecycle (onSpawn / onUpdate / onHit /
 * onDestroy / onEvent), a per-instance state bag and a sandbox API. What it did
 * not have was a way for an author to WRITE a script: the only scripts that
 * could ever run were the three object literals hard-coded in `EditorMenu`.
 * That is a correct answer to a question nobody asked — the machinery was
 * complete and had no input.
 *
 * THE CONVENTION (one, and only one)
 * ──────────────────────────────────
 * A script source is the BODY of a function. It must RETURN an object of hooks:
 *
 *     // spin.js
 *     let t = 0;
 *     return {
 *       onSpawn(api) { api.log('spinning up'); },
 *       onUpdate(api, dt) {
 *         t += dt;
 *         api.rotate(0, dt * 1.5, 0);
 *       },
 *     };
 *
 * The body runs ONCE PER ATTACHED ENTITY, so `let t = 0` is per-instance state
 * and two entities running the same script do not share a counter. That is the
 * single most important property of this file: `create()` is called per attach,
 * never once at compile time.
 *
 * COMPILING IS NOT RUNNING
 * ────────────────────────
 * `compileScriptSource` only proves the text PARSES. It does not execute the
 * body, so an editor can compile on every keystroke without side effects. The
 * first execution happens at `create()` time (attach), and shape problems are
 * reported there as thrown `ScriptShapeError`s rather than being swallowed.
 *
 * WHAT THE SANDBOX IS AND IS NOT
 * ──────────────────────────────
 * The compiled body receives the shadowing names in `SCRIPT_SHADOWED_GLOBALS`
 * as `undefined` parameters, and runs under `'use strict'` so an accidental
 * assignment to an undeclared name throws instead of creating a global.
 *
 * This is a CAPABILITY GUARD, not a security boundary. `this.constructor
 * .constructor` still reaches `Function`, and no amount of name shadowing in a
 * same-realm `new Function` closes that. The trust model is the one every
 * engine with a scripting language uses — Unity C#, Godot GDScript, UE5
 * Blueprints — namely that a script runs with the privileges of whoever
 * authored the map it ships in. Shadowing exists so that a typo (`document.`
 * instead of `api.`) fails loudly and locally instead of reaching the page.
 *
 * Do not describe this as "safe to run untrusted scripts". It is not.
 */

import type { Script } from './ScriptingSystem';

/**
 * The hook names a script may define.
 *
 * Single source of truth: `normalizeScriptHooks` accepts exactly these, and
 * anything else is reported as a warning rather than silently ignored. A typo
 * like `onUpdate:` → `onupdate:` must be visible, because a hook that never
 * fires looks exactly like a script that does nothing.
 */
export const SCRIPT_HOOK_NAMES = ['onSpawn', 'onUpdate', 'onHit', 'onDestroy', 'onEvent'] as const;

export type ScriptHookName = (typeof SCRIPT_HOOK_NAMES)[number];

/**
 * Names shadowed out of a script's scope.
 *
 * `eval` and `arguments` are deliberately absent: both are syntax errors as
 * parameter names under strict mode, so including them would make every
 * compile fail. `eval` is still reachable through a function's constructor
 * chain — see the file header.
 */
export const SCRIPT_SHADOWED_GLOBALS = [
  'window',
  'document',
  'globalThis',
  'self',
  'parent',
  'top',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'Function',
  'importScripts',
  'Worker',
  'SharedWorker',
  'navigator',
  'location',
  'history',
  'alert',
  'confirm',
  'prompt',
  'require',
  'module',
  'exports',
  'process',
] as const;

/** Thrown by `create()` when the body ran but did not produce usable hooks. */
export class ScriptShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScriptShapeError';
  }
}

/** A source that parsed, plus the factory that builds one hooks object per attach. */
export interface CompiledScript {
  /**
   * Build a fresh hooks object. Call once per attached entity so closure state
   * is per-instance. Throws `ScriptShapeError` when the body returns something
   * that is not an object of hooks.
   *
   * Returns warnings alongside the script rather than logging them: the caller
   * is the editor, and it has somewhere to put them. A warning printed to a
   * console nobody is watching is indistinguishable from no warning.
   */
  create(): { script: Script; warnings: string[] };
}

export type ScriptCompileResult =
  | { ok: true; compiled: CompiledScript }
  | { ok: false; error: string; line: number | null };

/**
 * Parse script text. Never executes the body.
 *
 * Returns the compiled factory on success, or a human-readable error with the
 * 1-based line in the AUTHOR'S source (the strict-mode preamble is subtracted).
 */
export function compileScriptSource(source: string): ScriptCompileResult {
  if (typeof source !== 'string' || source.trim().length === 0) {
    return { ok: false, error: 'Script is empty. It must return an object of hooks.', line: null };
  }

  // `'use strict';` occupies body line 1, so author line N is body line N + 1.
  const preamble = "'use strict';\n";
  let factory: (...args: unknown[]) => unknown;
  try {
    // eslint-disable-next-line no-new-func
    factory = new Function(...SCRIPT_SHADOWED_GLOBALS, preamble + source) as (...args: unknown[]) => unknown;
  } catch (error) {
    return { ok: false, error: describeError(error), line: extractAuthorLine(error) };
  }

  return {
    ok: true,
    compiled: {
      create(): { script: Script; warnings: string[] } {
        let raw: unknown;
        try {
          raw = factory(...SCRIPT_SHADOWED_GLOBALS.map(() => undefined));
        } catch (error) {
          // A throw from top-level code is the author's bug, and it is the
          // author's message — pass it through rather than replacing it.
          throw new ScriptShapeError(`Script threw while building its hooks: ${describeError(error)}`);
        }
        const warnings: string[] = [];
        for (const key of unknownScriptHooks(raw)) {
          warnings.push(`Unknown hook "${key}" ignored. Known hooks: ${SCRIPT_HOOK_NAMES.join(', ')}.`);
        }
        const script = normalizeScriptHooks(raw);
        if (!hasAnyHook(script)) {
          warnings.push('Script defines no hooks, so it will never run.');
        }
        return { script, warnings };
      },
    },
  };
}

/**
 * Validate and adopt a hooks object.
 *
 * Rules, in the order they are checked:
 *  - `undefined`/`null` is an error, not an empty script. A body with no
 *    `return` is the single most common authoring mistake and must say so.
 *  - Non-objects and functions are errors (one convention, not two).
 *  - A hook that is present but not a function is an error — a hook that can
 *    never fire is the silent shape this repo keeps re-learning.
 *  - Unknown keys are DROPPED but reported as warnings by the caller. They are
 *    almost always typos, and the caller needs them observable.
 *  - `state` is adopted as the initial state bag when it is a plain object.
 */
/**
 * Read a script's declared `params` defaults without keeping the instance.
 *
 * The editor needs the default tunables of an attached script to render a
 * control per key (merged with the per-instance overrides). Compiling + running
 * `create()` is side-effect-free by design (the body only declares and returns),
 * so this is safe to call from the inspector on selection change. Returns null
 * when the source does not compile, throws, or declares no `params` object.
 */
export function readScriptParamDefaults(source: string): Record<string, unknown> | null {
  const compiled = compileScriptSource(source);
  if (!compiled.ok) return null;
  try {
    const { script } = compiled.compiled.create();
    const params = (script as { params?: unknown }).params;
    if (params && typeof params === 'object' && !Array.isArray(params)) {
      return { ...(params as Record<string, unknown>) };
    }
    return null;
  } catch {
    return null;
  }
}

export function normalizeScriptHooks(raw: unknown): Script {
  if (raw === undefined || raw === null) {
    throw new ScriptShapeError(
      'Script returned nothing. It must return an object of hooks, e.g. ' +
        '`return { onUpdate(api, dt) { /* … */ } };`',
    );
  }
  if (typeof raw === 'function') {
    throw new ScriptShapeError(
      'Script returned a function. Return an OBJECT of hooks instead, e.g. ' +
        '`return { onUpdate(api, dt) { /* … */ } };`',
    );
  }
  if (typeof raw !== 'object') {
    throw new ScriptShapeError(
      `Script returned ${typeof raw}. It must return an object of hooks, e.g. ` +
        '`return { onUpdate(api, dt) { /* … */ } };`',
    );
  }

  const record = raw as Record<string, unknown>;
  const script: Script = {};

  for (const hook of SCRIPT_HOOK_NAMES) {
    if (!(hook in record)) continue;
    const value = record[hook];
    if (typeof value !== 'function') {
      throw new ScriptShapeError(
        `Hook "${hook}" must be a function, but it is ${value === null ? 'null' : typeof value}.`,
      );
    }
    (script as Record<string, unknown>)[hook] = value;
  }

  if (record.state && typeof record.state === 'object' && !Array.isArray(record.state)) {
    script.state = { ...(record.state as Record<string, unknown>) };
  }

  // Per-instance tunables. Adopted (not dropped) so `readScriptParamDefaults`
  // and `attach(..., overrides)` can see the defaults the body declared.
  if (record.params && typeof record.params === 'object' && !Array.isArray(record.params)) {
    script.params = { ...(record.params as Record<string, unknown>) };
  }

  return script;
}

/**
 * Keys present on a hooks object that are neither a hook nor `state`.
 *
 * The caller (editor, attach path) reports these. Kept as a pure function so a
 * test can assert the typo case without a DOM.
 */
export function unknownScriptHooks(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object') return [];
  const known = new Set<string>([...SCRIPT_HOOK_NAMES, 'state', 'params']);
  return Object.keys(raw as Record<string, unknown>).filter((key) => !known.has(key));
}

/** True when the hooks object defines at least one hook that will ever run. */
export function hasAnyHook(script: Script): boolean {
  return SCRIPT_HOOK_NAMES.some((hook) => typeof script[hook] === 'function');
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Pull the author-facing line number out of a V8 syntax error.
 *
 * V8 reports `new Function` syntax errors against the WRAPPED body, so the
 * first author line is body line 2. The position can appear in the message or
 * only in the stack depending on the engine, so both are checked, and `null` is
 * returned rather than a guessed number when neither carries one.
 */
export function extractAuthorLine(error: unknown): number | null {
  const candidates: string[] = [];
  if (error instanceof Error) {
    candidates.push(error.message);
    if (typeof error.stack === 'string') candidates.push(error.stack);
  } else {
    candidates.push(String(error));
  }
  for (const text of candidates) {
    const match = /<anonymous>:(\d+):(\d+)/.exec(text);
    if (match) {
      const bodyLine = Number(match[1]);
      if (!Number.isFinite(bodyLine)) continue;
      return Math.max(1, bodyLine - 1);
    }
  }
  return null;
}
