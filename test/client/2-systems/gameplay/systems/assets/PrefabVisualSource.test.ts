import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@engine/2-systems/gameplay/systems/assets/AssetRegistry', () => ({
  hasAsset: vi.fn((key: string) => key === 'registered_model_key'),
}));

import { resolvePrefabVisualSource } from '@engine/2-systems/gameplay/systems/assets/PrefabVisualSource';

describe('resolvePrefabVisualSource — single source of truth for prefab→visual', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolves model when assetKey exists and resolves through the registry', () => {
    const result = resolvePrefabVisualSource({
      assetKey: 'registered_model_key',
      compositeMesh: [{ type: 'box', color: '#000', scale: [1, 1, 1], position: [0, 0, 0] }],
    });
    expect(result.kind).toBe('model');
    expect(result.assetKey).toBe('registered_model_key');
  });

  it('falls back to composite when assetKey does NOT resolve (black-hole guard)', () => {
    const result = resolvePrefabVisualSource({
      assetKey: 'unregistered_key',
      compositeMesh: [{ type: 'sphere', color: '#fff', scale: [1, 1, 1], position: [0, 0, 0] }],
    });
    expect(result.kind).toBe('composite');
    expect(result.assetKey).toBeNull();
  });

  it('resolves composite when only compositeMesh is present', () => {
    const result = resolvePrefabVisualSource({
      compositeMesh: [{ type: 'box', color: '#000', scale: [1, 1, 1], position: [0, 0, 0] }],
    });
    expect(result.kind).toBe('composite');
    expect(result.assetKey).toBeNull();
  });

  it('resolves primitive when neither assetKey nor compositeMesh is present', () => {
    const result = resolvePrefabVisualSource({});
    expect(result.kind).toBe('primitive');
    expect(result.assetKey).toBeNull();
  });

  it('prefers model even when compositeMesh has more parts (authored size vs rig trap)', () => {
    const result = resolvePrefabVisualSource({
      assetKey: 'registered_model_key',
      compositeMesh: [
        { type: 'box', color: '#4a332d', scale: [0.5, 0.9, 0.3], position: [0, 0.55, 0] },
        { type: 'sphere', color: '#7b6461', scale: [0.28, 0.28, 0.28], position: [0, 1.1, 0] },
      ],
    });
    expect(result.kind).toBe('model');
    expect(result.assetKey).toBe('registered_model_key');
  });
});
