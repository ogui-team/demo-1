/**
 * TomeEnhancement — the +1..+12 smithing path for frontier tomes.
 *
 * A tome's `enhancementLevel` lives in its grid-item metadata. Raising it
 * consumes a soulstone from the inventory. Level 12 is the cap.
 *
 * WHY THIS IS PURE DATA WITHOUT IMPORTS
 * -------------------------------------
 * The module is imported by both the server (authoritative payout) and the
 * client (preview in the smithy UI). Both must agree on whether an enhance is
 * legal, so the decision lives here, in one place, with no engine dependency.
 *
 * The soulstone stack choice — "consume the largest stack first" — is
 * deliberate: a player with many partial stacks would rather consolidate than
 * fragment, and the test pins this ordering.
 */

import type { GridInventory, GridItem } from '../system/InventoryManager';
import { SOULSTONE_ITEM_ID } from '@shared/contracts';

export const TOME_MAX_ENHANCEMENT = 12;

export interface TomeEnhancePlan {
  ok: boolean;
  instanceId: string;
  previousLevel: number;
  nextLevel: number | null;
  metadata: Record<string, unknown> | null;
  consumeSoulstones: string[] | null;
  refusal: 'already-maxed' | 'no-soulstone' | 'tome-not-found' | null;
}

export interface TomeInstance {
  instanceId: string;
  itemId: string;
  enhancementLevel: number;
  maxEnhancement: number;
  affixes?: string[];
  colorTint?: string;
  minCharacterLevel?: number;
  previousOwner?: string;
  acquiredAt?: number;
}

function readMetadata(item: GridItem | null): Record<string, unknown> {
  return (item && item.metadata) ? (item.metadata as Record<string, unknown>) : {};
}

export function getTomeEnhancementLevel(item: GridItem | null): number {
  if (!item) return 0;
  const level = readMetadata(item).enhancementLevel;
  return typeof level === 'number' ? level : 0;
}

export function toTomeInstance(item: GridItem): TomeInstance {
  const meta = readMetadata(item);
  return {
    instanceId: item.instanceId,
    itemId: item.itemId,
    enhancementLevel: getTomeEnhancementLevel(item),
    maxEnhancement: TOME_MAX_ENHANCEMENT,
    affixes: meta.affixes as string[] | undefined,
    colorTint: meta.colorTint as string | undefined,
    minCharacterLevel: meta.minCharacterLevel as number | undefined,
    previousOwner: meta.previousOwner as string | undefined,
    acquiredAt: meta.acquiredAt as number | undefined,
  };
}

export function planTomeEnhance(
  inventory: GridInventory,
  instanceId: string,
): TomeEnhancePlan {
  const tome = inventory.items.find((item) => item.instanceId === instanceId);
  if (!tome) {
    return {
      ok: false,
      instanceId,
      previousLevel: 0,
      nextLevel: null,
      metadata: null,
      consumeSoulstones: null,
      refusal: 'tome-not-found',
    };
  }

  const level = getTomeEnhancementLevel(tome);
  if (level >= TOME_MAX_ENHANCEMENT) {
    return {
      ok: false,
      instanceId,
      previousLevel: level,
      nextLevel: null,
      metadata: null,
      consumeSoulstones: null,
      refusal: 'already-maxed',
    };
  }

  const soulstones = inventory.items
    .filter((item) => item.itemId === SOULSTONE_ITEM_ID)
    .sort((a, b) => (b.quantity ?? 0) - (a.quantity ?? 0));

  if (soulstones.length === 0) {
    return {
      ok: false,
      instanceId,
      previousLevel: level,
      nextLevel: null,
      metadata: null,
      consumeSoulstones: null,
      refusal: 'no-soulstone',
    };
  }

  const nextLevel = level + 1;
  const metadata = { ...readMetadata(tome), enhancementLevel: nextLevel };

  return {
    ok: true,
    instanceId,
    previousLevel: level,
    nextLevel,
    metadata,
    consumeSoulstones: [soulstones[0].instanceId],
    refusal: null,
  };
}
