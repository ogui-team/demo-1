import { describe, expect, it } from 'vitest'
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
})
