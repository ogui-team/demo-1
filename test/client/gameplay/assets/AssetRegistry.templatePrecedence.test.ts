import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import {
  createInstance,
  registerModelTemplate,
  invalidateAsset,
} from '@engine/2-systems/gameplay/systems/assets/AssetRegistry'

/**
 * AssetRegistry: template precedence over any procedural/loader fallback.
 *
 * `createInstance` resolves against `templates` first. A registered procedural
 * template wins; a key with no template returns null — it does NOT silently
 * fall through to the GLB loader, which would mask a missing asset as a box.
 */
describe('AssetRegistry template precedence', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    invalidateAsset('registry_prec_crate')
    invalidateAsset('registry_prec_barrel')
  })

  it('returns the registered template, not a loader fallback', () => {
    const factory = () => {
      const group = new THREE.Group()
      group.name = 'registry_prec_crate'
      return group
    }
    registerModelTemplate('registry_prec_crate', factory)

    const instance = createInstance('registry_prec_crate')
    expect(instance).not.toBeNull()
    expect(instance!.name).toBe('registry_prec_crate')
  })

  it('returns null for a key with no template — no silent loader fallback', () => {
    const instance = createInstance('registry_prec_absolutely_absent_key')
    expect(instance).toBeNull()
  })

  it('returns null after invalidation, even if the key was registered', () => {
    registerModelTemplate('registry_prec_barrel', () => {
      const group = new THREE.Group()
      group.name = 'registry_prec_barrel'
      return group
    })

    expect(createInstance('registry_prec_barrel')).not.toBeNull()

    invalidateAsset('registry_prec_barrel')
    expect(createInstance('registry_prec_barrel')).toBeNull()
  })
})
