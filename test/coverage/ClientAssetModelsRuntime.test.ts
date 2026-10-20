import { clearRegistry, createInstance, listRegisteredAssets } from '../../client/src/2-systems/gameplay/systems/assets/AssetRegistry'
import { registerBuiltinModelAssets } from '../../client/src/assets/models'

describe('client asset model runtime', () => {
  beforeEach(() => {
    clearRegistry()
  })

  it('registers builtin model assets and exposes registered keys', () => {
    registerBuiltinModelAssets()
    const assets = listRegisteredAssets()
    expect(assets.length).toBeGreaterThan(5)
    expect(assets.some((item) => item.key === 'model_crate_supply')).toBe(true)
  })

  it('can create an instance for a registered model asset', () => {
    registerBuiltinModelAssets()
    const instance = createInstance('model_crate_supply')
    expect(instance).not.toBeNull()
    if (instance) {
      expect(instance.userData.assetRegistryKey).toBe('model_crate_supply')
      expect(instance.userData.sharedAssetInstance).toBe(true)
    }
  })
})


