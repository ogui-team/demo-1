import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  collectZeroAllocationFindings,
  maskComments,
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
   */
  it('is part of the validate:architecture chain that CI runs', () => {
    const pkgPath = path.resolve(__dirname, '../../package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts: Record<string, string> }
    const architecture = pkg.scripts['validate:architecture'] ?? ''
    expect(architecture).toContain('validate:zero-allocation')
  })
})
