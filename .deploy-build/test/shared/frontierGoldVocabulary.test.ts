/// <reference types="vitest" />
/**
 * The gold vocabulary must exist in exactly ONE place.
 *
 * WHAT THIS PINS
 * -------------
 * `GOLD_ITEM_IDS`, `GOLD_ITEM_ID` and `isGoldItemId` used to be written out
 * twice — `server/src/data/itemCatalog.ts` and, mirrored,
 * `client/src/4-runtime/runtime/coordinators/AureliaEconomyService.ts` — plus a
 * third copy of the single literal `gold_coin` in `ToolbarSystem.ts`, which
 * could not import the 4-runtime one without breaking the layer order. All three
 * sites carried a paragraph explaining that they had to stay in step and that
 * nothing enforced it. They were in step because the two lists happened to be
 * equal, which is a coincidence with a long life, not a property.
 *
 * They now live in `packages/shared-contracts/src/gameplay/frontier-gold.ts`.
 * This test is what makes that structural rather than another promise.
 *
 * WHY IDENTITY AND NOT EQUALITY
 * -----------------------------
 * The first assertion is `toBe`, not `toEqual`, for the reason the anchor table's
 * test uses the same trick: a hand-copied array passes `toEqual` and fails `toBe`,
 * and a copy is exactly the failure being guarded — two arrays that agree today
 * and diverge the first time somebody edits one.
 *
 * WHY THE STATIC PROBE IS THE PART THAT MATTERS MOST
 * --------------------------------------------------
 * Identity only covers the modules this file imports. It cannot see a copy
 * authored somewhere neither knows about, which is where a duplicate gets born:
 * the pressure that creates one is always "it is awkward to reach the shared
 * module from here". So the probe below greps the client and the server for the
 * authored list and the plain-coin literal.
 *
 * It is deliberately NOT a bare grep for `gold_coin`. That string is legitimately
 * present in five places — the two item catalogues define the coin as a real row
 * with a label and a stack cap, `ItemIconAtlas` maps it to an icon, and
 * `InventoryGridManager` seeds one. Those are references to the denomination, not
 * second vocabularies. The probe therefore looks for the shape that only an
 * authored copy has: an array literal holding several of the ids at once.
 *
 * A probe with false positives gets deleted, and then it protects nothing — the
 * first version of this file grepped for `'willowmere-gate'`-style ids in the
 * anchor test and reported three violations on a tree with no duplicate at all.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  GOLD_ITEM_ID as SHARED_GOLD_ITEM_ID,
  GOLD_ITEM_IDS as SHARED_GOLD_ITEM_IDS,
  isGoldItemId as sharedIsGoldItemId,
} from '@shared/contracts';
import {
  GOLD_ITEM_ID as CLIENT_GOLD_ITEM_ID,
  GOLD_ITEM_IDS as CLIENT_GOLD_ITEM_IDS,
  isGoldItemId as clientIsGoldItemId,
} from '../../client/src/4-runtime/runtime/coordinators/AureliaEconomyService';
import {
  GOLD_ITEM_IDS as SERVER_GOLD_ITEM_IDS,
  ITEM_CATALOG,
  isGoldItemId as serverIsGoldItemId,
} from '../../server/src/data/itemCatalog';

// `import.meta.url` is not a `file:` URL under vitest's module runner, so
// `fileURLToPath` throws. `process.cwd()` is the project root, and the length
// assertion below is what stops a wrong root from making every scan in this file
// pass vacuously — a probe that reads zero files finds zero offenders and reports
// success.
const REPO_ROOT = process.cwd();
const SHARED_MODULE = path.join(
  REPO_ROOT,
  'packages/shared-contracts/src/gameplay/frontier-gold.ts',
);

const SKIP_DIRS = new Set(['node_modules', 'dist', 'archive', 'coverage', '.git', '.typescript_cache']);

function collectSourceFiles(dir: string, found: string[] = []): string[] {
  if (!fs.existsSync(dir)) return found;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectSourceFiles(full, found);
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) found.push(full);
  }
  return found;
}

const SCANNED_FILES = [
  ...collectSourceFiles(path.join(REPO_ROOT, 'client/src')),
  ...collectSourceFiles(path.join(REPO_ROOT, 'server/src')),
].filter((file) => file !== SHARED_MODULE);

/** Ids that must never be mistaken for money, and are not. */
const NOT_GOLD = ['goldsmith_contract', 'golden_key', 'gold', 'gold_coins', 'GOLD_COIN', ''];

describe('the gold vocabulary has one home', () => {
  it('hands the client and the server the same array, not two equal ones', () => {
    expect(CLIENT_GOLD_ITEM_IDS).toBe(SHARED_GOLD_ITEM_IDS);
    expect(SERVER_GOLD_ITEM_IDS).toBe(SHARED_GOLD_ITEM_IDS);
    expect(CLIENT_GOLD_ITEM_ID).toBe(SHARED_GOLD_ITEM_ID);
  });

  it('answers the same way on both sides for every id, in and out', () => {
    // Identity above proves they read the same array. This proves they also agree
    // on the ANSWER, which is what a balance is computed from — a predicate that
    // disagreed while the list matched would reintroduce the same split brain one
    // layer up.
    for (const id of [...SHARED_GOLD_ITEM_IDS, ...NOT_GOLD]) {
      expect(clientIsGoldItemId(id), `client disagrees about ${JSON.stringify(id)}`).toBe(
        sharedIsGoldItemId(id),
      );
      expect(serverIsGoldItemId(id), `server disagrees about ${JSON.stringify(id)}`).toBe(
        sharedIsGoldItemId(id),
      );
    }
  });

  it('keeps the plain coin as the first entry, because the drain order names it', () => {
    // `AureliaEconomyService` drains `gold_coin` FIRST and says so in a comment
    // explaining that a membership list cannot express an order. That only holds
    // while the coin is `GOLD_ITEM_IDS[0]`.
    expect(SHARED_GOLD_ITEM_IDS[0]).toBe(SHARED_GOLD_ITEM_ID);
  });

  it('still resolves to five ids, all of which exist as catalogue rows', () => {
    // The count and the membership are both load-bearing: a sixth denomination
    // added to the vocabulary but not to `ITEM_CATALOG` would read a player
    // holding it as broke, silently. This is the check the old docblock claimed
    // existed.
    const catalogIds = new Set(ITEM_CATALOG.map((item) => item.id));
    for (const id of SHARED_GOLD_ITEM_IDS) {
      expect(catalogIds.has(id), `${id} is in the vocabulary but not in ITEM_CATALOG`).toBe(true);
    }
    expect(SHARED_GOLD_ITEM_IDS).toHaveLength(5);
  });

  it('is authored once: nothing re-declares the list or the predicate', () => {
    // Guards the guard: a wrong root would read zero files and pass. Far below the
    // real count, far above zero.
    expect(
      SCANNED_FILES.length,
      'the scan found almost nothing, so this assertion would pass vacuously',
    ).toBeGreaterThan(700);

    // IT PROBES THE DECLARATION, NOT THE SHAPE, and that is a correction rather
    // than a preference. The earlier version of this case looked for an array
    // literal holding several denomination ids and reported six "duplicates" on a
    // tree that had none: the loot table's four tiered rows, the icon map, the
    // drain-order list, and `ITEM_CATALOG` itself — which legitimately contains a
    // row for every denomination. No shape distinguishes "someone re-declared the
    // vocabulary" from "someone uses gold", because a catalogue IS gold.
    //
    // What is unambiguous is the act of DECLARING it. A second `const
    // GOLD_ITEM_IDS` or `function isGoldItemId` anywhere outside the shared module
    // is a re-authoring, whatever it is called and however it is justified, and
    // this pattern has no false positives on a correct tree — which is the only
    // property that keeps a guard worth having.
    const redeclaration = /(?:^|\n)\s*(?:export\s+)?(?:const|function)\s+(?:GOLD_ITEM_IDS|GOLD_ITEM_ID_SET|isGoldItemId|GOLD_ITEM_ID)\b/;
    const offenders = SCANNED_FILES.filter((file) =>
      redeclaration.test(fs.readFileSync(file, 'utf8')),
    );

    expect(
      offenders.map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/')),
      'the gold vocabulary is declared again. Import it from @shared/contracts — a ' +
        'second copy agrees with the first until somebody adds a denomination.',
    ).toEqual([]);
  });

  it('keeps the shared module free of engine imports, so all three sides can read it', () => {
    // The reason it moved. A `@engine` import here would make the module
    // unreadable from `server/src`, which reinstates the split this file exists to
    // remove — and it would fail silently, as a server author copying the import
    // rather than as a type error.
    const engineImports = fs
      .readFileSync(SHARED_MODULE, 'utf8')
      .split('\n')
      .filter((line) => /^\s*import\b/.test(line))
      .filter((line) => line.includes('@engine') || line.includes('client/src') || line.includes('server/src'));

    expect(engineImports, 'the server cannot follow an engine import').toEqual([]);
  });
});