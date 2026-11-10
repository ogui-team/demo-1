import { describe, expect, it } from 'vitest';
import {
  FRONTIER_METADATA_VERSION,
  createFrontierItemMetadata,
  createRolledFrontierItemMetadata,
  isRolledFrontierInstance,
  readFrontierItemMetadata,
} from '@engine/2-systems/gameplay/systems/frontier/FrontierLootContract';

describe('FrontierLootContract metadata v1+v2 compat', () => {
  it('reads legacy v1 metadata and rejects unsupported/malformed shapes', () => {
    const v1 = {
      version: 1,
      enhancementLevel: 3,
      isCorrupted: false,
      affixes: { ids: ['of_the_ox'] },
      baseItemId: 'weapon_knife',
      soulbound: false,
    };
    const meta = readFrontierItemMetadata(v1);
    expect(meta).not.toBeNull();
    expect(meta?.version).toBe(1);
    expect(meta?.enhancementLevel).toBe(3);
    expect(meta?.affixes.ids).toEqual(['of_the_ox']);
    expect(isRolledFrontierInstance(meta)).toBe(false);

    expect(readFrontierItemMetadata(null)).toBeNull();
    expect(readFrontierItemMetadata({ version: 99, enhancementLevel: 0, isCorrupted: false, soulbound: false, baseItemId: 'x', affixes: { ids: [] } })).toBeNull();
  });

  it('roundtrips rolled v2 metadata including GAS affix tier names and identity', () => {
    const rolled = createRolledFrontierItemMetadata({
      baseItemId: 'weapon_knife',
      affixes: { ids: ['of_the_falcon'] },
      enhancementLevel: 7,
      isCorrupted: true,
      instanceId: 'inst-123',
      seed: 424242,
      rarity: 'Rare',
      gasAffixes: [{ templateId: 'affix_savage', tier: 'Major', rollMultiplier: 1.05 }],
      sourceTableId: 'loot_elite',
    });
    expect(rolled.version).toBe(FRONTIER_METADATA_VERSION);
    expect(rolled.instanceId).toBe('inst-123');

    const read = readFrontierItemMetadata(rolled);
    expect(read).not.toBeNull();
    expect(read?.version).toBe(FRONTIER_METADATA_VERSION);
    expect(read?.instanceId).toBe('inst-123');
    expect(read?.seed).toBe(424242);
    expect(read?.rarity).toBe('Rare');
    expect(read?.enhancementLevel).toBe(7);
    expect(read?.isCorrupted).toBe(true);
    expect(read?.sourceTableId).toBe('loot_elite');
    expect(read?.gasAffixes?.[0]?.templateId).toBe('affix_savage');
    expect(read?.gasAffixes?.[0]?.tier).toBe('Major');
    expect(isRolledFrontierInstance(read)).toBe(true);
  });

  it('accepts numeric GAS tiers and sanitizes unknown affix entries without invalidating the item', () => {
    const read = readFrontierItemMetadata({
      version: 2,
      enhancementLevel: 1,
      isCorrupted: false,
      affixes: { ids: [] },
      baseItemId: 'weapon_bow',
      soulbound: false,
      instanceId: 'i',
      gasAffixes: [
        { templateId: 'affix_swift', tier: 2, rollMultiplier: 1.0 },
        { nope: true },
        { templateId: 'affix_piercing', tier: 'Exalted', rollMultiplier: 1.2 },
      ],
    });
    expect(read?.gasAffixes).toHaveLength(2);
    expect(read?.gasAffixes?.[0]?.tier).toBe(2);
    expect(read?.gasAffixes?.[1]?.tier).toBe('Exalted');
  });

  it('createFrontierItemMetadata remains v1-compatible in shape semantics but uses current version', () => {
    const meta = createFrontierItemMetadata('weapon_knife', { ids: [] });
    expect(meta.baseItemId).toBe('weapon_knife');
    expect(typeof meta.version).toBe('number');
  });
});
