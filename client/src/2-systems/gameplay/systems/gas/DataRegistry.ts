/**
 * DataRegistry.ts
 *
 * The single read-only registry of all item templates, ability templates,
 * and effect templates.  This is the "data layer" — no runtime state lives
 * here.  In production, each sub-registry can be loaded from a JSON file
 * fetched over HTTP so a GUI editor can write it without touching source code.
 *
 * Structure:
 *   DATA_REGISTRY.abilities   — AbilityTemplate[]
 *   DATA_REGISTRY.effects     — EffectTemplate[]
 *   DATA_REGISTRY.items       — ItemTemplate[]
 *
 * A companion `DataRegistry` class wraps the arrays in O(1) lookup maps and
 * supports hot-patching individual entries (useful for mod support / the GUI).
 */

import type {
  AbilityTemplate,
  EffectTemplate,
  ItemTemplate,
  ItemInstance,
  ItemAffix,
  AffixTier,
  Rarity,
} from './CombatTypes';

import { EFFECTS } from './data/effects';



import { ABILITIES } from './data/abilities';



import { ITEMS } from './data/items';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

// ─────────────────────────────────────────────────────────────────────────────
// 4.  RAW REGISTRY OBJECT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Flat, JSON-serialisable registry.  Can be replaced wholesale by loading a
 * JSON config file from a server / editor tool.
 */
export const DATA_REGISTRY = {
  abilities: ABILITIES as readonly AbilityTemplate[],
  effects:   EFFECTS   as readonly EffectTemplate[],
  items:     ITEMS     as readonly ItemTemplate[],
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// 5.  DataRegistry CLASS  — O(1) lookup  +  hot-patch support
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Runtime wrapper around DATA_REGISTRY.
 *
 * Creates O(1) lookup Maps at construction.  Call `patch*()` methods to add
 * or override individual entries at runtime (e.g. from a mod or live editor).
 */
export class DataRegistry {
  private readonly abilities = new Map<string, AbilityTemplate>();
  private readonly effects   = new Map<string, EffectTemplate>();
  private readonly items     = new Map<string, ItemTemplate>();

  constructor(raw = DATA_REGISTRY) {
    for (const a of raw.abilities) this.abilities.set(a.id, a);
    for (const e of raw.effects)   this.effects.set(e.id, e);
    for (const i of raw.items)     this.items.set(i.id, i);
  }

  // ── Lookups ───────────────────────────────────────────────────────────────

  getAbility(id: string): AbilityTemplate | undefined {
    return this.abilities.get(id);
  }

  getEffect(id: string): EffectTemplate | undefined {
    return this.effects.get(id);
  }

  getItem(id: string): ItemTemplate | undefined {
    return this.items.get(id);
  }

  listAbilities(): AbilityTemplate[]  { return [...this.abilities.values()]; }
  listEffects():   EffectTemplate[]   { return [...this.effects.values()]; }
  listItems():     ItemTemplate[]     { return [...this.items.values()]; }

  // ── Hot-patching ──────────────────────────────────────────────────────────

  /** Register or override a single ability template at runtime. */
  patchAbility(template: AbilityTemplate): void { this.abilities.set(template.id, template); }
  patchEffect(template: EffectTemplate):   void { this.effects.set(template.id, template); }
  patchItem(template: ItemTemplate):       void { this.items.set(template.id, template); }

  /**
   * Bulk-load all entries from a JSON-compatible plain object.
   * Useful for loading a server-provided data pack.
   */
  loadPack(pack: Partial<typeof DATA_REGISTRY>): void {
    for (const a of pack.abilities ?? []) this.patchAbility(a);
    for (const e of pack.effects   ?? []) this.patchEffect(e);
    for (const i of pack.items     ?? []) this.patchItem(i);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 6.  ARCHITECTURE DEMO — "Level 5 Savage Pistol"
// ─────────────────────────────────────────────────────────────────────────────

/**
 * This function is purely documentary: it shows how the systems compose to
 * generate a named item instance and compute its final stats.
 *
 * Call it from the browser console with `import { demonstrateGAS } from '…'`
 * to see the log output.
 */
export function demonstrateGAS(): void {
  const registry = new DataRegistry();

  // ── Step 1: look up the base template ─────────────────────────────────────
  const pistolTemplate = registry.getItem('base_pistol')!;

  // ── Step 2: build the "Savage" affix (rolled at Major tier, 1.0× value) ──
  const savageAffix: ItemAffix = {
    templateId:     'affix_savage',
    tier:           'Major' as AffixTier,
    rollMultiplier: 1.0,   // exact base value of the affix
  };

  // ── Step 3: create the ItemInstance (UUID normally from crypto.randomUUID)─
  const savagePistol: ItemInstance = {
    uuid:         'demo-uuid-savage-pistol-lvl5',
    templateId:   pistolTemplate.id,
    level:        5,
    rarity:       'Magic' as Rarity,
    affixes:      [savageAffix],
    currentAmmo:  pistolTemplate.magazineSize,
    reserveAmmo:  pistolTemplate.reserveAmmoCap,
    lastModified: Engine.time.now(),
  };

  getEngineLogger().group('GAS Demo', 'Level 5 Savage Pistol');
  getEngineLogger().debug('GAS Demo', 'Instance:', savagePistol);

  // ── Step 4: resolve all passive effects this item contributes ─────────────
  const baseEffects   = pistolTemplate.passiveEffectIds.map((id) => registry.getEffect(id)!);
  const affixEffects  = savagePistol.affixes.map((a) => {
    const tpl = registry.getEffect(a.templateId)!;
    return { affix: a, template: tpl };
  });

  getEngineLogger().debug('GAS Demo', 'Base passive effects:', baseEffects.map((e) => e.label));
  getEngineLogger().debug('GAS Demo', 'Affix effects:', affixEffects.map(({ template, affix }) =>
    `${template.label} ×${affix.rollMultiplier} [${affix.tier}]`
  ));

  // ── Step 5: calculate the final DamageMultiplier ──────────────────────────
  //   Base value = 1.0
  //   stat_pistol_accuracy  → MultiplyBase ×1.05  → 1.0 × 1.05  = 1.05
  //   affix_savage          → MultiplyBase ×1.15  → 1.05 × 1.15 = 1.2075  (approx)
  let dmgMul = 1.0;
  for (const e of baseEffects) {
    for (const m of e.modifiers) {
      if (m.attribute !== 'DamageMultiplier') continue;
      if (m.op === 'MultiplyBase')  dmgMul *= m.value;
      if (m.op === 'Add')           dmgMul += m.value;
    }
  }
  for (const { template, affix } of affixEffects) {
    for (const m of template.modifiers) {
      if (m.attribute !== 'DamageMultiplier') continue;
      const effectiveValue = m.op === 'Add'
        ? m.value * affix.rollMultiplier
        : m.value;   // multiplicative mods snap to discrete tiers
      if (m.op === 'MultiplyBase')   dmgMul *= effectiveValue;
      if (m.op === 'MultiplyTotal')  dmgMul *= effectiveValue;
      if (m.op === 'Add')            dmgMul += effectiveValue;
    }
  }

  // ── Step 6: resolve the active ability and apply multiplier ───────────────
  const abilityId = savagePistol.abilityIdOverride ?? pistolTemplate.activeAbilityId;
  if (abilityId === null) {
    throw new Error('pistol template has no active ability — a weapon must fire one');
  }
  const ability    = registry.getAbility(abilityId)!;
  const finalDmg   = Math.round(ability.damage * dmgMul);

  getEngineLogger().debug('GAS Demo', `Active ability: ${ability.label} (base ${ability.damage} damage)`);
  getEngineLogger().debug('GAS Demo', `Final DamageMultiplier: ${dmgMul.toFixed(4)}`);
  getEngineLogger().debug('GAS Demo', `→ Effective damage per shot: ${finalDmg}`);
  getEngineLogger().groupEnd();
}
