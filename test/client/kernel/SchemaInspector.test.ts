// @vitest-environment happy-dom
//
// Milestone 6 — schema-driven inspector: build/intersect schema, mixed values,
// relative offset. Pure.

import { describe, expect, it } from 'vitest';
import { buildSchema, commonSchema, isMixed, offsetValues, type ComponentMeta } from '@engine/1-kernel/core/public-api';

const speedMeta: ComponentMeta = { speed: { key: 'speed', type: 'number', min: 0, max: 10, step: 0.1 } };
const damageMeta: ComponentMeta = { damage: { key: 'damage', type: 'number' }, element: { key: 'element', type: 'string' } };

describe('SchemaInspector', () => {
  it('builds a field list from metadata', () => {
    const schema = buildSchema(speedMeta);
    expect(schema[0]).toMatchObject({ key: 'speed', type: 'number', max: 10 });
  });

  it('intersects schemas for heterogeneous multi-selection (common fields only)', () => {
    const common = commonSchema([speedMeta, damageMeta]);
    expect(common.map((f) => f.key)).toEqual([]); // no shared key
    const shared = commonSchema([speedMeta, { speed: { key: 'speed', type: 'number' } }]);
    expect(shared.map((f) => f.key)).toEqual(['speed']);
  });

  it('detects mixed values and applies relative offsets', () => {
    expect(isMixed([1, 2])).toBe(true);
    expect(isMixed([1, 1])).toBe(false);
    expect(offsetValues([1, 2, 3], 5)).toEqual([6, 7, 8]);
  });
});