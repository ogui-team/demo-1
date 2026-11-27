// @vitest-environment happy-dom
/**
 * ScriptLibrary
 * =============
 * The acceptance test the library's own docblock promises: every built-in
 * template COMPILES, and every transform verb a template calls exists on the
 * script API. A template that calls a verb the API does not expose is a
 * template that looks shipped and does nothing — the `spin_delta` shape.
 *
 * The rest pins the persistence contract: built-ins are read-only, a user
 * script shadows one without rewriting it, corrupt storage degrades to the
 * built-ins, and an empty name is refused rather than stored as an unreachable
 * row.
 */

import {
  ScriptLibrary,
  BUILT_IN_SCRIPTS,
  SCRIPT_LIBRARY_STORAGE_KEY,
} from '../../../client/src/4-runtime/editor/ScriptLibrary';
import { compileScriptSource } from '../../../client/src/1-kernel/core/ScriptSource';

describe('ScriptLibrary', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('ships built-ins that all compile and return hooks', () => {
    const library = new ScriptLibrary();
    const builtIns = library.list().filter((entry) => entry.builtIn);
    expect(builtIns.length).toBe(BUILT_IN_SCRIPTS.length);

    for (const entry of builtIns) {
      const result = compileScriptSource(entry.source);
      expect(result.ok, `"${entry.name}" should compile: ${result.ok ? '' : result.error}`).toBe(true);
      if (!result.ok) continue;
      // create() runs the body once; a template that throws while building its
      // hooks is broken even though it parses.
      expect(() => result.compiled.create()).not.toThrow();
    }
  });

  it('every built-in defines at least one hook that will run', () => {
    for (const entry of BUILT_IN_SCRIPTS) {
      const result = compileScriptSource(entry.source);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const { script, warnings } = result.compiled.create();
      // "no hooks" is a warning, not an error — but a shipped template must not
      // produce it, or it is documentation of a script that does nothing.
      expect(warnings, `"${entry.name}" should not warn`).toEqual([]);
      expect(Object.keys(script).length).toBeGreaterThan(0);
    }
  });

  it('lists built-ins first, then user scripts, each group alphabetical', () => {
    const library = new ScriptLibrary();
    library.save('zzz-user', 'return { onUpdate() {} };');
    library.save('aaa-user', 'return { onUpdate() {} };');
    const names = library.list().map((entry) => entry.name);

    const firstUser = names.findIndex((name) => !library.isBuiltIn(name));
    expect(firstUser).toBeGreaterThanOrEqual(0);
    // Everything before the first user script is a built-in.
    for (let i = 0; i < firstUser; i += 1) {
      expect(library.isBuiltIn(names[i])).toBe(true);
    }
    // The two user scripts are alphabetical relative to each other.
    const userNames = names.filter((name) => !library.isBuiltIn(name));
    expect(userNames).toEqual(['aaa-user', 'zzz-user']);
  });

  it('a user script shadows a built-in without rewriting the template', () => {
    const library = new ScriptLibrary();
    const original = library.get('spin')!.source;
    library.save('spin', 'return { onUpdate() {} };');

    // get() now returns the user source, but isBuiltIn still answers true and
    // resetToBuiltIn restores the shipped source.
    expect(library.get('spin')!.source).toBe('return { onUpdate() {} };');
    expect(library.isBuiltIn('spin')).toBe(true);
    expect(library.resetToBuiltIn('spin')).toBe(true);
    expect(library.get('spin')!.source).toBe(original);
  });

  it('persists user scripts across instances and refuses an empty name', () => {
    const library = new ScriptLibrary();
    library.save('persisted', 'return { onSpawn() {} };');
    expect(localStorage.getItem(SCRIPT_LIBRARY_STORAGE_KEY)).toContain('persisted');

    const reopened = new ScriptLibrary();
    expect(reopened.has('persisted')).toBe(true);

    expect(() => library.save('   ', 'return {};')).toThrow(/name cannot be empty/i);
  });

  it('degrades to built-ins when storage is corrupt', () => {
    localStorage.setItem(SCRIPT_LIBRARY_STORAGE_KEY, '{ not valid json');
    const library = new ScriptLibrary();
    // Built-ins are always present; the corrupt user store is ignored.
    expect(library.list().some((entry) => entry.builtIn)).toBe(true);
    expect(library.list().every((entry) => entry.builtIn)).toBe(true);
  });

  it('delete removes a user script but reports false for a pure built-in', () => {
    const library = new ScriptLibrary();
    expect(library.delete('spin')).toBe(false); // built-in, no user copy
    library.save('mine', 'return {};');
    expect(library.delete('mine')).toBe(true);
    expect(library.has('mine')).toBe(false);
  });
});