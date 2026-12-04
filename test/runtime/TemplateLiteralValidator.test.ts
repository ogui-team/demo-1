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

import { describe, expect, it } from 'vitest'
import {
  collectUnbalancedCssTemplates,
  collectUnterminatedCssComments,
  looksLikeCss,
  scanTemplateLiterals,
// @ts-ignore -- the validator is plain ESM JavaScript with no declarations.
} from '../../scripts/validate-template-literals.mjs'

describe('validate-template-literals', () => {
  describe('scanning', () => {
    it('finds a simple template literal and reports its line', () => {
      const templates = scanTemplateLiterals('const a = `hello`;\nconst b = `x`;')
      expect(templates).toHaveLength(2)
      expect(templates[0]).toMatchObject({ startLine: 1, closed: true, braceDelta: 0 })
      expect(templates[1]?.startLine).toBe(2)
    })

    it('ignores backticks inside line comments', () => {
      // Documentation backticks in a normal comment are completely fine and
      // must never be treated as template delimiters.
      const templates = scanTemplateLiterals('// see `SomeClass` for details\nconst a = 1;')
      expect(templates).toHaveLength(0)
    })

    it('ignores backticks inside block comments', () => {
      const templates = scanTemplateLiterals('/* `SomeClass` */\nconst a = 1;')
      expect(templates).toHaveLength(0)
    })

    it('ignores backticks inside quoted strings', () => {
      const templates = scanTemplateLiterals(`const a = 'a \` b';`)
      expect(templates).toHaveLength(0)
    })

    it('treats an interpolation as brace-neutral', () => {
      // `${OGUI.textHead}` adds and removes one brace, so a CSS literal built
      // entirely from interpolations still balances.
      const templates = scanTemplateLiterals('const s = `\n  color: ${OGUI.textHead};\n`;')
      expect(templates).toHaveLength(1)
      expect(templates[0]?.braceDelta).toBe(0)
    })

    it('handles a nested template literal inside an interpolation', () => {
      const templates = scanTemplateLiterals('const s = `${`${a}`}`;')
      expect(templates[0]?.braceDelta).toBe(0)
      expect(templates[0]?.closed).toBe(true)
    })
  })

  describe('the InventoryGridUI bug class', () => {
    it('flags a CSS literal cut short by a documentation backtick', () => {
      // The exact defect: a CSS comment quoting an identifier with backticks
      // terminates the template, so the CSS braces no longer balance.
      const source = [
        'const s = document.createElement("style");',
        's.textContent = `',
        '  #inv-satchel {',
        '    flex: 1;',
        '    /* a player has no reason to know that. `ItemInstanceSystem` holds it */',
        '  }',
        '`;',
      ].join('\n')

      const violations = collectUnbalancedCssTemplates(source)
      expect(violations).toHaveLength(1)
      expect(violations[0]).toMatchObject({ startLine: 2, braceDelta: 1 })
      expect(violations[0]?.preview).toContain('ItemInstanceSystem')
    })

    it('does not flag the escaped form that fixed it', () => {
      const source = [
        's.textContent = `',
        '  #inv-satchel {',
        '    /* a player has no reason to know that. \\`ItemInstanceSystem\\` holds it */',
        '  }',
        '`;',
      ].join('\n')

      expect(collectUnbalancedCssTemplates(source)).toHaveLength(0)
    })

    it('reports the prose line, not a selector, as the suspect', () => {
      const source = [
        's.textContent = `',
        '  #inv-satchel {',
        '    flex: 1;',
        '    /* no. `ItemInstanceSystem` here */',
        '  }',
        '`;',
      ].join('\n')

      // The actionable hint must point at the comment, because that is where
      // the fix goes — escaping it or moving it above the literal.
      expect(collectUnbalancedCssTemplates(source)[0]?.preview).toBe('no. `ItemInstanceSystem` here')
    })
  })

  describe('a truncation between two rules', () => {
    // The case the brace-balance rule structurally cannot see.
    //
    // A stylesheet is a run of balanced `{ ... }` blocks, so the running count is
    // zero at every boundary BETWEEN them — and CSS comments live there. A
    // backtick in a comment under a rule therefore closes the literal with the
    // count already back at zero, which is exactly the shape the first rule
    // reports as healthy. This bit three times in one session against
    // `InventoryGridUI._injectCSS` before it was noticed.
    const betweenRules = [
      's.textContent = `',
      '  #inv-a {',
      '    display: none;',
      '  }',
      '  /* Cells keep the `pointer-events: auto` the toolbar gives them. */',
      '  #inv-b {',
      '    flex: 1;',
      '  }',
      '`;',
    ].join('\n')

    it('leaves the brace rule blind to it', () => {
      // Stated as a test so the gap is documented rather than re-discovered: if
      // this ever starts failing, the second rule has become redundant.
      expect(collectUnbalancedCssTemplates(betweenRules)).toHaveLength(0)
    })

    it('is caught by counting the comment that was left open', () => {
      const violations = collectUnterminatedCssComments(betweenRules)
      expect(violations).toHaveLength(1)
      expect(violations[0]).toMatchObject({ kind: 'open-css-comment' })
      expect(violations[0]?.preview).toContain('Cells keep the')
    })

    it('accepts the same stylesheet with the backticks removed', () => {
      const healthy = betweenRules.replace(/`pointer-events: auto`/, 'pointer-events: auto')
      expect(collectUnterminatedCssComments(healthy)).toHaveLength(0)
      expect(collectUnbalancedCssTemplates(healthy)).toHaveLength(0)
    })

    it('does not flag an ordinary template string', () => {
      // The point of counting the open comment instead of inspecting the
      // literal's surroundings: a stylesheet used as an expression is
      // indistinguishable from one cut short on prose, so a neighbour-based rule
      // has to flag it. Counting what is actually broken does not.
      expect(collectUnterminatedCssComments('const msg = `count is ${n} of {total}` + more')).toHaveLength(0)
      expect(collectUnterminatedCssComments('const css = `#a { color: red; }` + rest')).toHaveLength(0)
      expect(collectUnterminatedCssComments('f(`#a { color: red; }`)')).toHaveLength(0)
      expect(collectUnterminatedCssComments('function f() { return `#a { color: red; }`\n}')).toHaveLength(0)
    })

    it('accepts a healthy stylesheet with many comments', () => {
      const healthy = [
        's.textContent = `',
        '  #inv-a { /* one */',
        '    display: none; /* two */',
        '  }',
        '  #inv-b {',
        '    /* three */',
        '    flex: 1;',
        '  }',
        '`;',
      ].join('\n')
      expect(collectUnterminatedCssComments(healthy)).toHaveLength(0)
    })
  })

  describe('false-positive gate', () => {
    it('accepts a healthy CSS literal', () => {
      const source = [
        's.textContent = `',
        '  #inv-panel {',
        '    display: none;',
        '    z-index: 5;',
        '  }',
        '`;',
      ].join('\n')

      expect(collectUnbalancedCssTemplates(source)).toHaveLength(0)
    })

    it('ignores an ordinary TypeScript template string with braces', () => {
      // A plain message template can hold unbalanced braces without being CSS.
      const source = 'const msg = `count is ${n} of {total}`;'
      expect(collectUnbalancedCssTemplates(source)).toHaveLength(0)
    })

    it('recognises a stylesheet body', () => {
      expect(looksLikeCss('#inv-panel {\n  display: none;\n}')).toBe(true)
      expect(looksLikeCss('.a { color: red; }')).toBe(true)
    })

    it('does not treat a prose template as a stylesheet', () => {
      expect(looksLikeCss('Loading ${x} of ${y}...')).toBe(false)
      expect(looksLikeCss('The quick brown fox')).toBe(false)
    })
  })
})