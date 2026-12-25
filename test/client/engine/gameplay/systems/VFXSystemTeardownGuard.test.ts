import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '../../../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const BOOTSTRAP = 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts'

describe('VFXSystem teardown registration guard', () => {
  it('reads the live bootstrap at all, so the scans below mean something', () => {
    const source = read(BOOTSTRAP)
    expect(source.length, 'bootstrapClientRuntime.ts read as empty').toBeGreaterThan(10000)
  })

  it('registers weatherVFX.dispose on teardown', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'weatherVFX.dispose() registration is gone from bootstrapClientRuntime.ts',
    ).toContain("runtimeTeardownRegistry.register(() => weatherVFX.dispose())")
  })

  it('registers vfxSystem.dispose on teardown', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'vfxSystem.dispose() registration is gone — spawned effect meshes and per-effect materials leak across teardown',
    ).toContain("runtimeTeardownRegistry.register(() => vfxSystem.dispose())")
  })

  it('orders vfxSystem dispose after weatherVFX dispose', () => {
    const source = read(BOOTSTRAP)
    const weather = source.indexOf("runtimeTeardownRegistry.register(() => weatherVFX.dispose())")
    const vfx = source.indexOf("runtimeTeardownRegistry.register(() => vfxSystem.dispose())")
    expect(weather).toBeGreaterThan(-1)
    expect(vfx).toBeGreaterThan(-1)
    expect(vfx, 'vfxSystem.dispose registration order is wrong').toBeGreaterThan(weather)
  })
})
