/**
 * World-placed, respawnable loot containers.
 *
 * THE GUARD THIS FILE IS
 * ------------------------
 * A container that can be opened, then respaws after `respawnMs`, with a
 * cooldown that refuses a double-loot. The chest visual is the single
 * `loot-drop-render` mapping, and the payout id resolves against the item
 * catalog — none of these may silently drift.
 */

import { describe, expect, it } from 'vitest';
import {
  attemptOpen,
  buildLootChestRenderData,
  canOpen,
  containerRenderData,
  type LootContainerState,
  type WorldLootContainer,
} from '@shared/contracts';
import { ITEM_CATALOG } from '../../server/src/data/itemCatalog';

const SERVER_IDS = new Set(ITEM_CATALOG.map((item) => item.id));

const container: WorldLootContainer = {
  id: 'loot_chest_willowmere',
  x: -318,
  z: 268,
  respawnMs: 600_000,
  lootTableId: 'material_tempering_shard',
};

const now = () => 1_000_000_000_000;

describe('open / cooldown', () => {
  it('opens a never-opened container and stamps state', () => {
    const result = attemptOpen(container, null, now());
    expect(result.ok).toBe(true);
    expect(result.lootTableId).toBe('material_tempering_shard');
    expect(result.nextState).toMatchObject({
      openedAt: now(),
      availableAt: now() + container.respawnMs,
    });
  });

  it('refuses during cooldown and returns the state unchanged', () => {
    const opened = attemptOpen(container, null, now());
    const again = attemptOpen(container, opened.nextState, now() + 100);
    expect(again.ok).toBe(false);
    expect(again.reason).toBe('on-cooldown');
    expect(again.nextState).toBe(opened.nextState);
  });

  it('reopens after respawnMs has elapsed', () => {
    const opened = attemptOpen(container, null, now());
    const ready = attemptOpen(container, opened.nextState, now() + container.respawnMs);
    expect(ready.ok).toBe(true);
    expect(ready.nextState?.openedAt).toBe(now() + container.respawnMs);
  });

  it('is still locked one millisecond before respawn', () => {
    const opened = attemptOpen(container, null, now());
    const notYet = attemptOpen(container, opened.nextState, now() + container.respawnMs - 1);
    expect(notYet.ok).toBe(false);
  });
});

describe('canOpen', () => {
  it('answers true for a fresh container and false mid-cooldown', () => {
    expect(canOpen(container, null, now())).toBe(true);
    const opened = attemptOpen(container, null, now());
    expect(canOpen(container, opened.nextState, now() + 1)).toBe(false);
    expect(canOpen(container, opened.nextState, now() + container.respawnMs)).toBe(true);
  });
});

describe('shared chest rendering', () => {
  it('renders the same chest as the loot-drop mapping, not a second copy', () => {
    expect(containerRenderData()).toEqual(buildLootChestRenderData());
  });
});

describe('payout id resolves in the item catalog', () => {
  it('refs a real catalog id so a payout can actually be granted', () => {
    expect(SERVER_IDS.has(container.lootTableId)).toBe(true);
  });

  it('rejects a loot table id that names nothing', () => {
    expect(SERVER_IDS.has('loot_table_that_does_not_exist')).toBe(false);
  });
});
