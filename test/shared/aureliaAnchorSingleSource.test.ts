/// <reference types="vitest" />
/**
 * The frontier anchor table must exist in exactly ONE place.
 *
 * WHAT THIS PINS
 * --------------
 * `AURELIA_ANCHORS` and `AURELIA_RESPAWN_ANCHORS` are the positions players are
 * placed at and returned to. They moved out of
 * `client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain.ts` into
 * `packages/shared-contracts/src/world/aurelia-anchors.ts`, because the server
 * cannot import `client/src/4-runtime` and a spawn position it cannot read is a
 * position the client decides.
 *
 * That relocation is the kind of change that succeeds and then quietly stops
 * being true. Nothing at runtime breaks if a second copy appears: the client
 * keeps working off its own table, the server keeps working off the shared one,
 * and the two agree right up until somebody moves a settlement — at which point
 * the client respawns players in the old spot and the server, if it ever reads
 * the table at all, disagrees with the screen. No type error, no failing test,
 * no log line. This is the `duplicate-mapping-ownership` shape from AGENTS.md,
 * and the whole reason it is a test rather than a note in the moved file.
 *
 * WHY IDENTITY AND NOT EQUALITY
 * -----------------------------
 * The first assertion is `toBe`, not `toEqual`. A copy passes `toEqual` and
 * fails `toBe`, and a copy is precisely the failure being guarded: equal arrays
 * are indistinguishable to every consumer until one of them is edited. Identity
 * is the only property that distinguishes "one table with two import paths" from
 * "two tables that agree today".
 *
 * The static probe is the part that matters most
 * ----------------------------------------------
 * Identity only covers the two modules this file imports. It cannot see a third
 * copy authored somewhere neither of them knows about — which is exactly where a
 * duplicate would be born, because the whole pressure that creates one is "the
 * shared module is awkward to reach from here". So the literal probe below greps
 * the client and the server for a string that only the authored table contains.
 *
 * It is a data literal rather than a symbol name on purpose, for the reason
 * `validate-domain-leakage.mjs` counts comments: a rename cannot dodge a grep
 * for the data.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AURELIA_ANCHORS as SHARED_ANCHORS,
  AURELIA_RESPAWN_ANCHORS as SHARED_RESPAWN_ANCHORS,
  AURELIA_STARTING_SPAWN,
} from '@shared/contracts';
import {
  AURELIA_ANCHORS,
  AURELIA_RESPAWN_ANCHORS,
} from '../../client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain';

// `import.meta.url` is not a `file:` URL under vitest's module runner, so
// `fileURLToPath` throws. `process.cwd()` is the project root here, and the
// sanity check below is what stops a wrong root from turning every scan in this
// file into a vacuous pass — a probe that reads zero files finds zero offenders
// and reports success, which is the failure mode this repo has already paid for
// once.
const REPO_ROOT = process.cwd();
const SHARED_MODULE = path.join(
  REPO_ROOT,
  'packages/shared-contracts/src/world/aurelia-anchors.ts',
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

/**
 * The scanned roots, resolved once.
 *
 * The length assertion is load-bearing rather than defensive. Every scan in this
 * file reports success when it finds nothing, so "found nothing" and "looked in
 * the wrong place" are otherwise indistinguishable — and the second one is what a
 * renamed directory or a changed vitest root would produce, silently, on a run
 * that reports all green.
 */
const SCANNED_FILES = [
  ...collectSourceFiles(path.join(REPO_ROOT, 'client/src')),
  ...collectSourceFiles(path.join(REPO_ROOT, 'server/src')),
];

function scanClientAndServer(): string[] {
  return SCANNED_FILES.filter((file) => file !== SHARED_MODULE);
}

/**
 * A string that appears in exactly one place in the entire source tree: the
 * `label` of the anchor table's first row.
 *
 * The ID (`'willowmere-gate'`) was the first choice and it was WRONG, which is
 * worth recording. Three client files legitimately compare against that id — the
 * compass filters on it and the mode tracks it as a discovered region — so the
 * probe reported three violations on a tree that had no duplicate table at all. A
 * probe with false positives gets deleted or ignored, and then it protects
 * nothing. The label is the right probe because nothing outside the table needs
 * to name a settlement: an id is a lookup key that callers hold, a label is
 * display data only the table itself carries.
 */
const PROBE_ANCHOR_LABEL = 'Willowmere Gate';

describe('the frontier anchor table has one home', () => {
  it('hands the client the same array the server reads, not an equal copy', () => {
    expect(AURELIA_ANCHORS).toBe(SHARED_ANCHORS);
    expect(AURELIA_RESPAWN_ANCHORS).toBe(SHARED_RESPAWN_ANCHORS);
  });

  it('derives the starting respawn anchor from the spawn point instead of restating it', () => {
    // These two were the same number once. A restatement is the failure mode: the
    // spawn point moves when the zone table is retuned, the anchor does not, and
    // a player who dies in the opening minutes is sent somewhere they never
    // started. Reading the one value is what makes that impossible.
    const start = AURELIA_RESPAWN_ANCHORS.find((anchor) => anchor.id === 'aurelia-start');
    expect(start, 'the starting point is not a respawn candidate').toBeDefined();
    expect(start!.x).toBe(AURELIA_STARTING_SPAWN.x);
    expect(start!.z).toBe(AURELIA_STARTING_SPAWN.z);
  });

  it('is authored once: no second copy of the table under client/src or server/src', () => {
    // Guards the guard: if the root were wrong the scan would read zero files and
    // pass. 700+ TypeScript files is far below the real count and far above zero.
    expect(
      SCANNED_FILES.length,
      'the scan found almost nothing, so every assertion below would pass vacuously',
    ).toBeGreaterThan(700);
    expect(fs.existsSync(SHARED_MODULE), `missing ${SHARED_MODULE}`).toBe(true);

    const offenders = scanClientAndServer().filter((file) =>
      fs.readFileSync(file, 'utf8').includes(PROBE_ANCHOR_LABEL),
    );
    expect(
      offenders.map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/')),
      'the anchor table is authored again. One table, imported — a second copy agrees ' +
        'with the first until somebody moves a settlement.',
    ).toEqual([]);
  });

  it('is not re-declared as a type in the client, which would fork the shape', () => {
    // `AureliaAnchor` may legitimately be IMPORTED anywhere in the client. What it
    // may not be is DECLARED again: the server would type-check against the shared
    // interface while the client widened against its own, and the mismatch would
    // surface as a runtime undefined rather than a compile error.
    //
    // BOTH SPELLINGS, and that is the whole point. This pattern originally matched
    // only `interface AureliaAnchor`, which left `type AureliaAnchor = { ... }` —
    // an equally valid fork of the same shape, and the one a refactor is most
    // likely to produce — passing a test whose entire subject is that shape. A
    // guard on a specific defect has to cover the ways that defect gets written.
    //
    // AND IT MUST NOT MATCH THE RE-EXPORT. Widening to a bare
    // `(?:interface|type)\s+AureliaAnchor` immediately flagged this project's own
    // `export { type AureliaAnchor } from '@shared/contracts'` re-export, so the
    // suite went red on a correct tree. Requiring the declaration form — `{` after
    // `interface`, `=` after `type` — is what separates "declares the shape" from
    // "re-exports the shape", and the distinction is the whole test. A guard that
    // cries wolf on the intended pattern gets deleted, and then it protects nothing.
    const redeclarations = scanClientAndServer().filter((file) =>
      /^\s*(?:export\s+)?(?:interface\s+AureliaAnchor\s*\{|type\s+AureliaAnchor\s*=)/m.test(
        fs.readFileSync(file, 'utf8'),
      ),
    );
    expect(
      redeclarations.map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/')),
      'the anchor type is forked. Import it; do not declare it again.',
    ).toEqual([]);
  });

  it('keeps the shared module free of engine imports so the server can read it', () => {
    // The reason the table moved. A single `@engine` or `client/src` import here
    // would make the file unreadable from `server/src`, which reinstates the exact
    // problem the move solved — and it would fail silently, as a server author
    // copying the import rather than as a type error.
    const source = fs.readFileSync(SHARED_MODULE, 'utf8');
    const engineImports = source
      .split('\n')
      .filter((line) => /^\s*import\b/.test(line))
      .filter((line) => line.includes('@engine') || line.includes('client/src'));
    expect(engineImports, 'the server cannot follow an engine import').toEqual([]);
  });
});