import { describe, expect, it } from 'vitest';
import {
  TerrainHeightProvider,
  TerrainHeightProviderService,
} from '../../client/src/0-foundation/foundation/TerrainHeightProvider';

describe('TerrainHeightProviderService (P1.3 injectable)', () => {
  it('samples the analytic base provider', () => {
    const s = new TerrainHeightProviderService((x, z) => x + z);
    expect(s.getHeightAt(3, 4)).toBe(7);
    expect(s.getBaseProvider()).not.toBeNull();
  });

  it('falls back to the provided fallback when no provider exists', () => {
    const s = new TerrainHeightProviderService(null);
    expect(s.getHeightAt(1, 2, 42)).toBe(42);
  });

  it('is isolated per instance (no shared global state)', () => {
    const a = new TerrainHeightProviderService(() => 1);
    const b = new TerrainHeightProviderService(() => 2);
    expect(a.getHeightAt(0, 0)).toBe(1);
    expect(b.getHeightAt(0, 0)).toBe(2);
    // mutating one does not affect the other
    a.setBaseProvider(() => 100);
    expect(b.getHeightAt(0, 0)).toBe(2);
  });

  it('the default singleton behaves like a service instance', () => {
    TerrainHeightProvider.setBaseProvider((x) => x * 2);
    expect(TerrainHeightProvider.getHeightAt(5, 0)).toBe(10);
    TerrainHeightProvider.dispose();
    expect(TerrainHeightProvider.getHeightAt(5, 0, -1)).toBe(-1);
  });
});
