/**
 * StatusTagSystem.test.ts
 *
 * Guards the closed status-tag vocabulary: unknown tags are rejected,
 * add/remove/has are O(1) and idempotent, change callbacks fire exactly on
 * real transitions, and GAS tag sync translates effect tags into status tags.
 */
import { describe, expect, it } from 'vitest';
import { statusTagSystem, StatusTag } from '@engine/2-systems/gameplay/systems/combat/StatusTagSystem';

describe('StatusTagSystem — closed vocabulary', () => {
  it('rejects unknown tags at the boundary', () => {
    const eid = 'entity_1';
    // @ts-expect-error — 'toast' is not a StatusTag; the boundary must reject it.
    statusTagSystem.addTag(eid, 'toast' as StatusTag);
    expect(statusTagSystem.hasTag(eid, StatusTag.BURNING)).toBe(false);
    expect(statusTagSystem.getTags(eid)).toEqual([]);
    expect(statusTagSystem.getTagCount(StatusTag.BURNING)).toBe(0);
  });

  it('hasTag is false for a clean entity', () => {
    expect(statusTagSystem.hasTag('clean_entity', StatusTag.BURNING)).toBe(false);
  });
});

describe('StatusTagSystem — add/remove/has', () => {
  afterEach(() => {
    statusTagSystem.dispose();
  });

  it('addTag then hasTag returns true, twice is idempotent', () => {
    const eid = 'e_add';
    statusTagSystem.addTag(eid, StatusTag.BURNING);
    expect(statusTagSystem.hasTag(eid, StatusTag.BURNING)).toBe(true);
    expect(statusTagSystem.getTags(eid)).toEqual([StatusTag.BURNING]);
    expect(statusTagSystem.getTagCount(StatusTag.BURNING)).toBe(1);

    statusTagSystem.addTag(eid, StatusTag.BURNING);
    expect(statusTagSystem.getTagCount(StatusTag.BURNING)).toBe(1);
  });

  it('multiple tags coexist', () => {
    const eid = 'e_multi';
    statusTagSystem.addTag(eid, StatusTag.BURNING);
    statusTagSystem.addTag(eid, StatusTag.POISON);
    statusTagSystem.addTag(eid, StatusTag.SLOW);
    expect(statusTagSystem.hasTag(eid, StatusTag.BURNING)).toBe(true);
    expect(statusTagSystem.hasTag(eid, StatusTag.POISON)).toBe(true);
    expect(statusTagSystem.hasTag(eid, StatusTag.SLOW)).toBe(true);
    expect(statusTagSystem.hasTag(eid, StatusTag.ROOT)).toBe(false);
    expect(statusTagSystem.getTags(eid).sort()).toEqual([
      StatusTag.BURNING,
      StatusTag.POISON,
      StatusTag.SLOW,
    ]);
    expect(statusTagSystem.getTaggedEntityCount()).toBe(1);
  });

  it('removeTag removes only the named tag', () => {
    const eid = 'e_rem';
    statusTagSystem.addTag(eid, StatusTag.BURNING);
    statusTagSystem.addTag(eid, StatusTag.POISON);
    statusTagSystem.removeTag(eid, StatusTag.BURNING);
    expect(statusTagSystem.hasTag(eid, StatusTag.BURNING)).toBe(false);
    expect(statusTagSystem.hasTag(eid, StatusTag.POISON)).toBe(true);
    expect(statusTagSystem.getTagCount(StatusTag.BURNING)).toBe(0);
    expect(statusTagSystem.getTagCount(StatusTag.POISON)).toBe(1);
  });

  it('removeTag on absent tag is a no-op', () => {
    const eid = 'e_noop';
    statusTagSystem.addTag(eid, StatusTag.BURNING);
    statusTagSystem.removeTag(eid, StatusTag.ROOT);
    expect(statusTagSystem.hasTag(eid, StatusTag.BURNING)).toBe(true);
    expect(statusTagSystem.getTagCount(StatusTag.BURNING)).toBe(1);
  });

  it('setTags replaces the whole set', () => {
    const eid = 'e_set';
    statusTagSystem.addTag(eid, StatusTag.BURNING);
    statusTagSystem.setTags(eid, [StatusTag.POISON, StatusTag.ROOT]);
    expect(statusTagSystem.getTags(eid).sort()).toEqual([StatusTag.POISON, StatusTag.ROOT]);
    expect(statusTagSystem.hasTag(eid, StatusTag.BURNING)).toBe(false);
  });

  it('clearTags empties the entity', () => {
    const eid = 'e_clr';
    statusTagSystem.addTag(eid, StatusTag.BURNING);
    statusTagSystem.addTag(eid, StatusTag.SLOW);
    statusTagSystem.clearTags(eid);
    expect(statusTagSystem.getTags(eid)).toEqual([]);
    expect(statusTagSystem.hasAnyTag(eid)).toBe(false);
    expect(statusTagSystem.getTaggedEntityCount()).toBe(0);
  });
});

describe('StatusTagSystem — change callbacks', () => {
  afterEach(() => {
    statusTagSystem.dispose();
  });

  it('fires on add and on remove, not on idempotent ops', () => {
    const eid = 'e_cb';
    const calls: Array<[string, StatusTag, boolean]> = [];
    statusTagSystem.onChange((entityId, tag, added) => calls.push([entityId, tag, added]));

    statusTagSystem.addTag(eid, StatusTag.BURNING);
    statusTagSystem.addTag(eid, StatusTag.BURNING); // idempotent: no second callback
    statusTagSystem.removeTag(eid, StatusTag.BURNING);
    statusTagSystem.removeTag(eid, StatusTag.BURNING); // idempotent: no second callback

    expect(calls).toEqual([
      [eid, StatusTag.BURNING, true],
      [eid, StatusTag.BURNING, false],
    ]);
  });
});

describe('StatusTagSystem — GAS tag sync', () => {
  afterEach(() => {
    statusTagSystem.dispose();
  });

  const GAS_TO_STATUS: Record<string, StatusTag> = {
    OnFire: StatusTag.BURNING,
    Poisoned: StatusTag.POISON,
    Rooted: StatusTag.ROOT,
    Chilled: StatusTag.SLOW,
    Slowed: StatusTag.SLOW,
  };

  it('translates known GAS tags into status tags', () => {
    const eid = 'e_gas';
    for (const [gasTag, statusTag] of Object.entries(GAS_TO_STATUS)) {
      statusTagSystem.syncGasTag(eid, gasTag, true);
      expect(statusTagSystem.hasTag(eid, statusTag)).toBe(true);
    }
  });

  it('removes status tag when GAS tag expires', () => {
    const eid = 'e_gas_rem';
    statusTagSystem.syncGasTag(eid, 'OnFire', true);
    expect(statusTagSystem.hasTag(eid, StatusTag.BURNING)).toBe(true);
    statusTagSystem.syncGasTag(eid, 'OnFire', false);
    expect(statusTagSystem.hasTag(eid, StatusTag.BURNING)).toBe(false);
  });

  it('ignores unknown GAS tags', () => {
    const eid = 'e_gas_unk';
    statusTagSystem.syncGasTag(eid, 'NotARealTag', true);
    expect(statusTagSystem.hasAnyTag(eid)).toBe(false);
  });
});
