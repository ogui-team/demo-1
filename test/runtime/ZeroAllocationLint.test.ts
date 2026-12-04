import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  collectZeroAllocationFindings,
  maskComments,
// @ts-ignore -- the validator is plain ESM JavaScript with no declarations.
} from '../../scripts/validate-zero-allocation.mjs'

const file = 'client/src/2-systems/gameplay/systems/FooSystem.ts'

function findingsFor(content: string) {
  return collectZeroAllocationFindings(file, content)
}

describe('validate-zero-allocation', () => {
  it('flags allocation in update method', () => {
    const source = [
      'class FooSystem {',
      '  update() {',
      '    const v = new THREE.Vector3();',
      '  }',
      '}',
    ].join('\n')
    expect(findingsFor(source).length).toBeGreaterThan(0)
  })

  it('allows allocation with allow comment', () => {
    const source = [
      'class FooSystem {',
      '  update() {',
      '    const v = new THREE.Vector3(); // zero-alloc-allow: test',
      '  }',
      '}',
    ].join('\n')
    expect(findingsFor(source).length).toBe(0)
  })

  it('does not flag outside update/tick/render', () => {
    const source = [
      'class FooSystem {',
      '  build() {',
      '    const v = new THREE.Vector3();',
      '  }',
      '}',
    ].join('\n')
    expect(findingsFor(source).length).toBe(0)
  })

  it('flags generic scratchpad const', () => {
    const source = 'const _v1 = new THREE.Vector3();'
    expect(findingsFor(source).length).toBeGreaterThan(0)
  })

  /**
   * THE WIRING CASE, and it is the one that was missing.
   *
   * This linter shipped complete -- rules, suppressions, a self-test -- and was
   * referenced by NOTHING: not `validate:architecture`, not `validate:hardening`,
   * not `test`, not ci.yml. Every case above passed the whole time it was dead,
   * because a gate nobody invokes cannot fail. That is "constructed is not
   * wired" from AGENTS.md §3, and it is invisible from inside the linter's own
   * suite.
   *
   * So this asserts the chain that actually runs in CI contains it. It fails if
   * the step is removed, renamed, or if the architecture gate is rebuilt without
   * it -- which is the change that silently un-wires the gate.
   *
   * The chain is FLATTENED first (an `npm run X` step is expanded to X's own
   * body) rather than matched as one literal, because the question is "does this
   * gate get executed", not "which spelling did the author use". Matching the
   * literal `validate:zero-allocation` would pass while the step sat behind a
   * renamed sub-script, and fail on the equivalent `node scripts/...` form --
   * it would test the spelling, not the wiring.
   */
  it('is part of the validate:architecture chain that CI runs', () => {
    const pkgPath = path.resolve(__dirname, '../../package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts: Record<string, string> }

    function flatten(script: string, depth = 0): string {
      if (depth > 6) return script
      return script
        .split('&&')
        .map((step) => {
          const trimmed = step.trim()
          const nested = /^npm run ([\w:-]+)$/.exec(trimmed)
          if (nested && pkg.scripts[nested[1]]) return flatten(pkg.scripts[nested[1]], depth + 1)
          return trimmed
        })
        .join(' && ')
    }

    const architecture = flatten(pkg.scripts['validate:architecture'] ?? '')
    expect(architecture).toContain('validate-zero-allocation')
    // The step must survive flattening as an executed command, not a comment.
    expect(architecture.split('&&').some((step) => /validate-zero-allocation/.test(step))).toBe(true)
  })
})
