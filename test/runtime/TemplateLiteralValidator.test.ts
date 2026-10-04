import { describe, expect, it } from 'vitest'
import {
  collectUnbalancedCssTemplates,
  looksLikeCss,
  scanTemplateLiterals,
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