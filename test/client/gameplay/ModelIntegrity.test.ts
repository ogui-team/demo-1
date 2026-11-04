import { describe, expect, it, vi } from 'vitest';
import { registerBuiltinModelAssets } from '@engine/assets/models';
import * as AssetRegistry from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';
import { validateModelIntegrity } from '@engine/2-systems/gameplay/systems/assets/ModelIntegrity';

registerBuiltinModelAssets();

describe('ModelIntegrity.validateModelIntegrity', () => {
  it('reports an unresolvable assetKey', () => {
    const issues = validateModelIntegrity([
      { name: 'broken_prefab', assetKey: 'model_definitely_does_not_exist_xyz' },
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ prefab: 'broken_prefab', field: 'assetKey', key: 'model_definitely_does_not_exist_xyz' });
  });

  it('passes a resolvable assetKey', () => {
    const issues = validateModelIntegrity([
      { name: 'good_prefab', assetKey: 'model_crate_supply' },
    ]);
    expect(issues).toHaveLength(0);
  });

  it('passes when assetKey is missing but compositeMesh is present', () => {
    const issues = validateModelIntegrity([
      { name: 'composite_prefab', compositeMesh: [{ type: 'box' }] },
    ]);
    expect(issues).toHaveLength(0);
  });

  it('passes when both assetKey and modelKey are missing (primitive)', () => {
    const issues = validateModelIntegrity([
      { name: 'primitive_prefab' },
    ]);
    expect(issues).toHaveLength(0);
  });

  it('reports an unresolvable modelKey', () => {
    const issues = validateModelIntegrity([
      { name: 'broken_modelkey', modelKey: 'model_also_missing_xyz' },
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ field: 'modelKey' });
  });

  it('accepts a prefabSystem-like object', () => {
    const ps = {
      listPrefabs: () => ['p1'],
      getPrefab: () => ({ assetKey: 'model_crate_supply' }),
    };
    const issues = validateModelIntegrity(ps);
    expect(issues).toHaveLength(0);
  });
});
