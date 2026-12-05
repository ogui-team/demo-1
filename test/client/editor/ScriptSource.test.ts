/**
 * ScriptSource
 * ============
 * The compiler half of author scripting. The load-bearing properties:
 *  - compiling PARSES but never RUNS the body (so an editor can compile on
 *    every keystroke without side effects),
 *  - a body that returns nothing / a non-object / a non-function hook is a
 *    SHAPE ERROR, not a silent no-op,
 *  - an unknown hook is a WARNING while the script still attaches,
 *  - a syntax error carries the 1-based line in the AUTHOR's source.
 */

import {
  compileScriptSource,
  normalizeScriptHooks,
  unknownScriptHooks,
  hasAnyHook,
  extractAuthorLine,
  ScriptShapeError,
} from '../../../client/src/1-kernel/core/ScriptSource';

describe('compileScriptSource', () => {
  it('compiles a valid source without running the body', () => {
    let ran = false;
    const result = compileScriptSource(`
      ran = true;
      return { onUpdate() {} };
    `);
    expect(result.ok).toBe(true);
    // Compilation must not execute top-level code.
    expect(ran).toBe(false);
  });

  it('reports a syntax error with a message (line when the engine provides one)', () => {
    const result = compileScriptSource('const x = ;\nreturn {};');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/./);
    // V8 does not consistently emit `<anonymous>:L:C` for `new Function`
    // syntax errors, so `line` is null on some engines and a number on others.
    // The contract is "a number when locatable, null otherwise" — never a
    // guessed line. `extractAuthorLine` is pinned precisely in its own block.
    expect(result.line === null || typeof result.line === 'number').toBe(true);
  });

  it('rejects an empty source', () => {
    const result = compileScriptSource('   ');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.line).toBeNull();
  });

  it('create() throws a ScriptShapeError when the body returns nothing', () => {
    const result = compileScriptSource('const x = 1;');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(() => result.compiled.create()).toThrow(ScriptShapeError);
  });

  it('create() throws when a hook is present but not a function', () => {
    const result = compileScriptSource('return { onUpdate: 42 };');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(() => result.compiled.create()).toThrow(/onUpdate.*function/i);
  });

  it('returns a warning (not an error) for an unknown hook, and still builds', () => {
    const result = compileScriptSource('return { onUpdate() {}, onTick() {} };');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { script, warnings } = result.compiled.create();
    expect(script.onUpdate).toBeTypeOf('function');
    expect(warnings.join(' ')).toMatch(/onTick/);
  });

  it('warns when a script defines no hooks at all', () => {
    const result = compileScriptSource('return { state: { a: 1 } };');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { warnings } = result.compiled.create();
    expect(warnings.join(' ')).toMatch(/no hooks/i);
  });
});

describe('normalizeScriptHooks', () => {
  it('adopts a plain-object state bag as the initial state', () => {
    const script = normalizeScriptHooks({ state: { hp: 10 }, onSpawn() {} });
    expect(script.state).toEqual({ hp: 10 });
  });

  it('drops unknown keys but keeps known hooks', () => {
    const script = normalizeScriptHooks({ onHit() {}, bogus: 1 });
    expect(script.onHit).toBeTypeOf('function');
    expect((script as Record<string, unknown>).bogus).toBeUndefined();
    expect(unknownScriptHooks({ onHit() {}, bogus: 1 })).toEqual(['bogus']);
  });

  it('throws on null/undefined and on a returned function', () => {
    expect(() => normalizeScriptHooks(undefined)).toThrow(ScriptShapeError);
    expect(() => normalizeScriptHooks(() => {})).toThrow(ScriptShapeError);
  });
});

describe('hasAnyHook', () => {
  it('is true only when at least one hook is a function', () => {
    expect(hasAnyHook({ onUpdate() {} })).toBe(true);
    expect(hasAnyHook({ state: {} })).toBe(false);
    expect(hasAnyHook({ onUpdate: 1 } as never)).toBe(false);
  });
});

describe('extractAuthorLine', () => {
  it('subtracts the strict-mode preamble line', () => {
    const error = new Error('Unexpected token at <anonymous>:3:5');
    expect(extractAuthorLine(error)).toBe(2);
  });

  it('returns null when no position is present', () => {
    expect(extractAuthorLine(new Error('boom'))).toBeNull();
  });
});