import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@engine/2-systems/gameplay/systems/assets/AssetRegistry', () => ({
  hasAsset: vi.fn((key: string) => key === 'registered_model_key'),
}));

import { buildPrefabRenderData } from '@engine/4-runtime/content/TitanContentPipelineUtils';
import type { PrefabDefinition } from '@engine/2-systems/gameplay/systems/spawning/PrefabSystem';

function makePrefab(overrides: Partial<PrefabDefinition> = {}): PrefabDefinition {
  return {
    id: 'test_prefab',
    name: 'Test Prefab',
    entityType: 'Prefab_Enemy',
    color: 0xffffff,
    networked: true,
    collider: { shape: 'capsule', size: { capsuleRadius: 0.5, capsuleHeight: 1.8 } },
    components: [{ name: 'gameplay', data: { hp: 100, speed: 5, aiType: 'test' } }],
    tags: ['enemy', 'test'],
    ...overrides,
  } as PrefabDefinition;
}

describe('buildPrefabRenderData — uses resolvePrefabVisualSource (single source of truth)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('prefers model over composite when assetKey resolves', () => {
    const data = buildPrefabRenderData(makePrefab({
      assetKey: 'registered_model_key',
      compositeMesh: [{ type: 'box', color: '#000', scale: [1, 1, 1], position: [0, 0, 0] }],
    }));
    expect(data.meshType).toBe('custom');
    expect(data.geometry).toMatchObject({ assetKey: 'registered_model_key' });
  });

  it('falls back to composite when assetKey does not resolve', () => {
    const data = buildPrefabRenderData(makePrefab({
      assetKey: 'unregistered_key',
      compositeMesh: [{ type: 'sphere', color: '#fff', scale: [1, 1, 1], position: [0, 0, 0] }],
    }));
    expect(data.meshType).toBe('composite');
    expect(data.geometry).toMatchObject({ compositeParts: expect.any(Array) });
  });

  it('uses composite when only compositeMesh is present', () => {
    const data = buildPrefabRenderData(makePrefab({
      compositeMesh: [{ type: 'box', color: '#000', scale: [1, 1, 1], position: [0, 0, 0] }],
    }));
    expect(data.meshType).toBe('composite');
  });

  it('falls back to box when neither is present', () => {
    const data = buildPrefabRenderData(makePrefab({}));
    expect(data.meshType).toBe('box');
    expect(data.geometry).toMatchObject({ width: 1, height: 1, depth: 1 });
  });
});
