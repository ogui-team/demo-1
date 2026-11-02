import { describe, it, expect, beforeEach } from 'vitest'
import { EngineIntegrityValidator } from '../../../client/src/4-runtime/runtime/EngineIntegrityScript'
import { registerSystem, resetKernelRegistry } from '../../../client/src/1-kernel/core/public-api'

describe('EngineIntegrityScript honesty', () => {
  beforeEach(() => resetKernelRegistry())

  it('does not claim an interface whose methods are missing', () => {
    registerSystem('NetworkReplicator', { applySnapshot() {} }, {})
    const v = new EngineIntegrityValidator()
    const r = v.validate()
    const d = r.details.find((x) => x.systemName === 'NetworkReplicator')!
    expect(d.interfacesImplemented).not.toContain('INetworkReplicator')
    expect(d.interfacesMissing).toContain('INetworkReplicator')
  })

  it('claims an interface only when all its methods exist', () => {
    registerSystem('NetworkReplicator', { applySnapshot() {}, getState() { return {} } }, {})
    const v = new EngineIntegrityValidator()
    const r = v.validate()
    const d = r.details.find((x) => x.systemName === 'NetworkReplicator')!
    expect(d.interfacesImplemented).toContain('INetworkReplicator')
    expect(d.interfacesMissing).not.toContain('INetworkReplicator')
  })

  it('claims ISystem.update() only when update is a function', () => {
    registerSystem('NoUpdate', {}, {})
    const v = new EngineIntegrityValidator()
    const r = v.validate()
    const d = r.details.find((x) => x.systemName === 'NoUpdate')!
    expect(d.interfacesImplemented).not.toContain('ISystem.update()')
    expect(d.interfacesMissing).toContain('ISystem.update()')
  })
})
