/**
 * FrontierLootCatalogSuite — in-browser data-integrity suite for the loot tables.
 *
 * WHY THIS EXISTS
 * ---------------
 * `FrontierLootContract` documents, at length, one failure mode it has already
 * been bitten by: a drop-table `itemId` that `addItemLocal` cannot resolve is a
 * SILENT NO-OP. The elite pays its gold, the affix roll is spent, the item never
 * appears, and the service reports success. It bit five melee rows before anyone
 * noticed, and the file now says "every id below is verified against the
 * catalog" — verified by hand, once.
 *
 * That is the whole problem. A hand-run check does not survive the next row
 * somebody adds, and `FrontierLootEntry.itemId` is a bare `string`, so the type
 * checker cannot help either: nothing in the type system connects a row to the
 * catalog. This suite makes the connection a runtime assertion instead, which is
 * the only level at which it can be made at all.
 *
 * WHY IT ALSO CHECKS THE AFFIX TABLES
 * -----------------------------------
 * The brief behind this work was "an affix id without an implementation produces
 * an elite that claims to be something it is not". For BOTH affix tables that is
 * already impossible: they are `Readonly<Record<AffixId, Definition>>` over a
 * closed union, so omitting a definition is a compile error. What the type system
 * does NOT catch is the next step down — a definition that exists, satisfies the
 * type, and declares no behaviour at all. `auraColor` and `healthMultiplier` are
 * present on every elite regardless of affix, so an id carrying only those is
 * typed, total, and a lie. Check `E` is the one that can still fail.
 *
 * It runs inside the real application bundle, like `FrontierCrowdSystem`'s suite,
 * because the CLI is unavailable and vitest's `include` does not reach
 * `client/src`. It is NOT auto-triggered by a query parameter — wiring that lives
 * in `bootstrapClientRuntime.ts`, which is a multiplayer file this agent does not
 * touch. It is exposed on `window` by `AureliaFrontierRuntimeDirector` instead.
 *
 * USAGE
 *   From F12:  __frontierLootSuite()
 *   Expect:    [LOOT_SUITE: PASS] 8/8 ...
 */

import {
  FRONTIER_CONSUMABLE_DROP_TABLE,
  FRONTIER_ELITE_DROP_TABLE,
  FRONTIER_LOOT_AFFIXES,
  FRONTIER_LOOT_AFFIX_IDS,
  rollConsumableId,
  rollEliteDropItemId,
  rollLootAffixes,
  type FrontierLootEntry,
} from '../FrontierLootContract';
import {
  FRONTIER_ELITE_AFFIXES,
  type FrontierEliteAffixDefinition,
} from '../FrontierEliteModifierSystem';
import { FALLBACK_ITEM_CATALOG } from '../../inventory/InventoryGridManager';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

interface Check {
  readonly name: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface FrontierLootSuiteResult {
  readonly passed: boolean;
  readonly checks: readonly Check[];
  readonly durationMs: number;
}

/** Deterministic sweep generator. No engine import — the suite must be pure. */
function sweep(steps: number): () => number {
  let index = 0;
  return () => {
    const value = index / steps;
    index += 1;
    // Includes the endpoints, so both "always picks the first row" and "always
    // picks the last row" are exercised — the two places a weighted walk is
    // most likely to fall off its end.
    return value > 1 ? 1 : value;
  };
}

function catalogIds(): Set<string> {
  return new Set(FALLBACK_ITEM_CATALOG.map((item) => item.id));
}

/**
 * Fields that constitute actual behaviour.
 *
 * Deliberately excludes `auraColor` and `healthMultiplier`: every elite has
 * those, so an affix declaring only them modifies nothing an affix is supposed
 * to modify.
 */
function behaviourFieldCount(definition: FrontierEliteAffixDefinition): number {
  let count = 0;
  if (typeof definition.chillStrength === 'number') count += 1;
  if (typeof definition.moveSpeedMultiplier === 'number') count += 1;
  if (typeof definition.recoveryMultiplier === 'number') count += 1;
  if (typeof definition.boltsPerHit === 'number') count += 1;
  return count;
}

/** Shared shape for the two "every row resolves" checks. */
function checkTableResolves(
  tableName: string,
  table: readonly FrontierLootEntry[],
  catalog: Set<string>,
): Check {
  const missing: string[] = [];
  for (const entry of table) {
    if (!catalog.has(entry.itemId)) missing.push(entry.itemId);
  }
  return {
    name: tableName,
    passed: missing.length === 0,
    detail: missing.length === 0
      ? `${table.length} rows, all resolve in FALLBACK_ITEM_CATALOG`
      : `${missing.length}/${table.length} unresolvable: ${missing.join(', ')}`,
  };
}

export function runFrontierLootSuite(): FrontierLootSuiteResult {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : 0;
  const checks: Check[] = [];
  const catalog = catalogIds();

  // ── A / B: the failure that has already happened once, twice over. ──────
  checks.push(checkTableResolves('A elite table ids resolve', FRONTIER_ELITE_DROP_TABLE, catalog));
  checks.push(checkTableResolves('B consumable table ids resolve', FRONTIER_CONSUMABLE_DROP_TABLE, catalog));

  // ── C: a non-positive weight is a row that can never roll, which reads as
  //     "the pool is smaller than it looks" and skews every other weight. ──
  const deadRows: string[] = [];
  for (const table of [FRONTIER_ELITE_DROP_TABLE, FRONTIER_CONSUMABLE_DROP_TABLE]) {
    for (const entry of table) {
      if (!(entry.weight > 0)) deadRows.push(`${entry.itemId}(${entry.weight})`);
    }
  }
  checks.push({
    name: 'C every row has a positive weight',
    passed: deadRows.length === 0,
    detail: deadRows.length === 0 ? 'no unrollable rows' : `unrollable: ${deadRows.join(', ')}`,
  });

  // ── D: `rollWeightedLootEntry` returns null on exhaustion, and null is the
  //     "elite dropped nothing, and reported success" case. A healthy table
  //     must answer for EVERY rng in [0,1]. ────────────────────────────────
  const STEPS = 1000;
  const emptyRolls: string[] = [];
  const eliteRng = sweep(STEPS);
  const consumableRng = sweep(STEPS);
  for (let i = 0; i <= STEPS; i += 1) {
    if (rollEliteDropItemId(eliteRng) === null) emptyRolls.push('elite');
    if (rollConsumableId(consumableRng) === null) emptyRolls.push('consumable');
  }
  checks.push({
    name: 'D both tables answer for every rng',
    passed: emptyRolls.length === 0,
    detail: emptyRolls.length === 0
      ? `${STEPS + 1} rng values per table, no null rolls`
      : `${emptyRolls.length} null rolls (${emptyRolls.slice(0, 4).join(', ')})`,
  });

  // ── E: the one affix gap the type system cannot close. ──────────────────
  const inertElites: string[] = [];
  for (const [id, definition] of Object.entries(FRONTIER_ELITE_AFFIXES)) {
    if (behaviourFieldCount(definition) === 0) inertElites.push(id);
  }
  checks.push({
    name: 'E every elite affix declares behaviour',
    passed: inertElites.length === 0,
    detail: inertElites.length === 0
      ? `all ${Object.keys(FRONTIER_ELITE_AFFIXES).length} affixes change how the elite fights`
      : `tinted and re-bodied but behaviourally identical to a trash mob: ${inertElites.join(', ')}`,
  });

  // ── F: total in both directions. A definition missing from the id list is
  //     unreachable; an id without a definition is a compile error, which is
  //     the one half of this problem TypeScript already has. ──────────────
  const orphanAffixes = Object.keys(FRONTIER_LOOT_AFFIXES).filter(
    (id) => !FRONTIER_LOOT_AFFIX_IDS.includes(id as never),
  );
  checks.push({
    name: 'F loot affix table is total both ways',
    passed: orphanAffixes.length === 0,
    detail: orphanAffixes.length === 0
      ? `${FRONTIER_LOOT_AFFIX_IDS.length} ids, every definition reachable`
      : `defined but never rolled: ${orphanAffixes.join(', ')}`,
  });

  // ── G: the roll path itself must never produce a dangling id. ──────────
  //      Covers the pool-drift case: an id appended to the table but not to
  //      `FRONTIER_LOOT_AFFIX_IDS`, or an `ids` array hand-built with junk.
  let danglingRolls = 0;
  const affixRng = sweep(600);
  for (let i = 0; i < 600; i += 1) {
    for (const id of rollLootAffixes(affixRng).ids) {
      if (!(id in FRONTIER_LOOT_AFFIXES)) danglingRolls += 1;
    }
  }
  checks.push({
    name: 'G rolled affix ids always resolve',
    passed: danglingRolls === 0,
    detail: danglingRolls === 0 ? '600 rolls, every id resolvable' : `${danglingRolls} dangling ids`,
  });

  // ── H: a duplicate catalog id means `catalog.get` silently picks one of
  //     two different definitions, so the pass above proves less than it
  //     looks. ────────────────────────────────────────────────────────────
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const item of FALLBACK_ITEM_CATALOG) {
    if (seen.has(item.id)) duplicates.push(item.id);
    seen.add(item.id);
  }
  checks.push({
    name: 'H catalog has no duplicate ids',
    passed: duplicates.length === 0,
    detail: duplicates.length === 0
      ? `${FALLBACK_ITEM_CATALOG.length} unique ids`
      : `duplicated: ${duplicates.join(', ')}`,
  });

  const passed = checks.every((check) => check.passed);
  const durationMs = (typeof performance !== 'undefined' ? performance.now() : 0) - startedAt;

  if (typeof console !== 'undefined') {
    for (const check of checks) {
      const mark = check.passed ? 'PASS' : 'FAIL';
      const line = `[LOOT_SUITE: ${mark}] ${check.name} — ${check.detail}`;
      if (check.passed) getEngineLogger().debug('LOOT_SUITE', line);
      else getEngineLogger().error('LOOT_SUITE', line);
    }
    const summary = `[LOOT_SUITE: ${passed ? 'PASS' : 'FAIL'}] ${checks.filter((c) => c.passed).length}/${checks.length} checks in ${durationMs.toFixed(1)}ms`;
    if (passed) getEngineLogger().debug('LOOT_SUITE', summary);
    else getEngineLogger().error('LOOT_SUITE', summary);
  }

  return { passed, checks, durationMs };
}
