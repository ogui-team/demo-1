// @vitest-environment node
//
// Engine feature coverage — the test that makes "finish the games, finish the
// engine" an enforced claim instead of a slogan.
//
// WHAT THIS TEST IS FOR
// ---------------------
// Each of the 52 games declares exactly one engine feature it demonstrates.
// A declared feature nobody built, or a game that claims a module it never
// imports, is a *dead feature* — indistinguishable from a working one at
// runtime, which is precisely the failure mode AGENTS.md §3 keeps paying for
// ("constructed is not wired"). So the declaration is checked three ways:
//
//   1. STRUCTURAL — 52 games, 52 unique feature ids, every id declared in the
//      registry and every registry entry claimed by exactly one game.
//   2. STATIC IMPORT — a game is only counted as wired if its own source file
//      actually imports the module path the registry names. The count is
//      compared against EXPECTED_WIRED below, an explicit number a human sets
//      when wiring work lands. Both drifts fail: wiring without bumping the
//      number, and bumping the number without the import.
//   3. MODULE EXISTENCE — a wave-1 feature claims its module already exists in
//      the engine. If the file is not there, the registry is lying about
//      having something to wire to.
//
// WHY A SCAN AND NOT A `wired` FLAG ON THE ENTRY
// ----------------------------------------------
// A hand-maintained flag would be a second owner of the same fact as the
// import — two owners of one mapping, the shape this repository keeps paying
// for. The import in the source is the fact; the flag would be a copy of it.
// So the test reads the source.
//
// Mutation-checked: see the notes on each case. A suite that can only pass
// buys the reading, nothing more.

import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  ALL_ACTION_52_GAMES,
  ALL_ACTION_52_GAME_IDS,
} from '@engine/2-systems/minigames/ALL_ACTION_52_GAMES';
import {
  ENGINE_FEATURES,
  ENGINE_FEATURE_LIST,
  requireFeature,
} from '@engine/2-systems/minigames/ENGINE_FEATURES';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const CLIENT_SRC = path.join(REPO_ROOT, 'client', 'src');
const MINIGAMES_SRC = path.join(CLIENT_SRC, '2-systems', 'minigames');

/**
 * How many games currently import the module their registry entry names.
 *
 * Bump this whenever wiring work lands — one number, set deliberately, so the
 * scan cannot drift unnoticed in either direction. Starts at 0: Wave 0 builds
 * the declaration machinery only, no game is wired yet. Wave 1 adds one per
 * completed wire; it must always equal the scan, never approximate it.
 *
 * THIS TREE IS SHARED WITH CONCURRENT SESSIONS that wire games without knowing
 * this file exists, so the number is periodically behind their landing. When
 * the assertion fails, read the listed `wired:` entries: if they are genuine
 * direct imports (not a barrel hop through an unrelated helper), bump by the
 * difference. A list entry that is NOT a real wire is a detector bug — fix the
 * detector, never the number.
 */
const EXPECTED_WIRED = 40;

// ── Source-level helpers ─────────────────────────────────────────────────────

/** Every `.ts` file under minigames/, absolute. */
function listMinigameSources(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
    }
  };
  walk(MINIGAMES_SRC);
  return out;
}

/**
 * Find the game CLASS file that declares `id`.
 *
 * Matched on `readonly id = minigameId('...')` — the form a game class uses.
 * The manifests use `id: minigameId(...)` in an object literal, so they are
 * excluded by construction rather than by a path guess. A path guess would
 * break the day a game moves; the declaration travels with the game.
 */
function findGameFile(minigameIdValue: string): string {
  const needle = `readonly id = minigameId('${minigameIdValue}')`;
  const matches = listMinigameSources().filter((file) => {
    const src = fs.readFileSync(file, 'utf-8');
    // Skip object-literal manifests: they carry `create:` on the same object.
    return src.includes(needle) && !src.includes('create: () =>');
  });
  expect(matches, `no game class declares id '${minigameIdValue}'`).toHaveLength(1);
  return matches[0] as string;
}

/** Extract every import specifier from a source file, verbatim. */
function importSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const staticRe = /(?:^|\n)\s*import\s+(?:type\s+)?[^'"]*?from\s*['"]([^'"]+)['"]/g;
  const bareRe = /(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
  const dynamicRe = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const re of [staticRe, bareRe, dynamicRe]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) specs.push(m[1] as string);
  }
  return specs;
}

/** Resolve `@engine/x` and relative specifiers to an absolute .ts path. */
function resolveSpecifier(spec: string, fromFile: string): string {
  let base: string;
  if (spec.startsWith('@engine/')) {
    base = path.join(CLIENT_SRC, spec.slice('@engine/'.length));
  } else if (spec.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), spec);
  } else {
    // Bare package import ('three', 'vitest', ...) — never an engine module.
    return '';
  }
  if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
    return path.join(base, 'index.ts');
  }
  return fs.existsSync(base) ? base : `${base}.ts`;
}

/** Registry module path (`@engine/...`) → absolute file path. */
function resolveModulePath(module: string): string {
  return resolveSpecifier(module, path.join(CLIENT_SRC, 'placeholder.ts'));
}

/**
 * Does this game file import the registry's module — possibly transitively
 * through a re-export barrel? One level of barrel following keeps the check
 * honest for `feel/index.ts` style surfaces without becoming a graph walk.
 */
function gameImportsModule(gameFile: string, modulePath: string): boolean {
  const target = resolveModulePath(modulePath);
  const source = fs.readFileSync(gameFile, 'utf-8');
  for (const spec of importSpecifiers(source)) {
    const resolved = resolveSpecifier(spec, gameFile);
    if (resolved === target) return true;
    // Follow one barrel hop: a file that re-exports the target.
    if (resolved && fs.existsSync(resolved) && resolved.endsWith('.ts')) {
      const barrel = fs.readFileSync(resolved, 'utf-8');
      for (const inner of importSpecifiers(barrel)) {
        if (resolveSpecifier(inner, resolved) === target) return true;
      }
    }
  }
  return false;
}

// ── 1. Structural: 52 games, 52 unique, both directions covered ─────────────

describe('engine feature coverage — structure', () => {
  it('declares a feature on all 52 games', () => {
    // Required field, but the compiler alone is not evidence that every
    // manifest actually fills it — a cast or an `as` would slip past.
    expect(ALL_ACTION_52_GAMES).toHaveLength(52);
    for (const entry of ALL_ACTION_52_GAMES) {
      expect(entry.feature, `${entry.id} has no feature`).toBeTruthy();
      expect(typeof entry.feature, entry.id).toBe('string');
      expect(entry.feature!.trim().length, entry.id).toBeGreaterThan(0);
    }
  });

  it('gives every game a UNIQUE feature — one module, one proving ground', () => {
    // Two games sharing a feature is how a module reaches "done" while half of
    // it was never exercised: the second game silently tests the same paths.
    const features = ALL_ACTION_52_GAMES.map((entry) => entry.feature);
    const unique = new Set(features);
    const dups = features.filter((f, i) => features.indexOf(f) !== i);
    expect(
      unique.size,
      `duplicate feature(s): ${[...new Set(dups)].join(', ')}`,
    ).toBe(52);
  });

  it('knows every declared feature in the registry', () => {
    for (const entry of ALL_ACTION_52_GAMES) {
      expect(
        ENGINE_FEATURES.has(entry.feature),
        `${entry.id} declares unknown feature '${entry.feature}' — add it to ENGINE_FEATURES.ts`,
      ).toBe(true);
    }
  });

  it('has no registry entry no game claims', () => {
    // The mirror direction: an orphan spec is a module someone plans to build
    // for a proving ground that does not exist. Either the game or the spec is
    // wrong; the registry must not quietly accumulate dead rows.
    const declared = new Set(ALL_ACTION_52_GAMES.map((entry) => entry.feature));
    const orphans = ENGINE_FEATURE_LIST.filter((s) => !declared.has(s.id));
    expect(
      orphans.map((o) => o.id),
      'registry features claimed by no game',
    ).toEqual([]);
    expect(ENGINE_FEATURE_LIST).toHaveLength(52);
  });

  it('rejects an unknown feature id instead of defaulting to nothing', () => {
    // Black-hole guard: `requireFeature` must throw on an unknown id. Without
    // this, a typo reads as "no module" everywhere and is never reported.
    expect(() => requireFeature('no-such-feature' as never)).toThrow(
      /unknown feature/,
    );
  });

  it('keeps every registry module inside an importable layer', () => {
    // 2-systems may import 0/1/2 only. A feature pointing at 4-runtime would
    // be un-wirable from a minigame — declared, impossible, never flagged by
    // the type system because nothing imports it yet.
    const banned = ['/4-runtime/', '/3-network/'];
    for (const s of ENGINE_FEATURE_LIST) {
      for (const b of banned) {
        expect(s.module.includes(b), `${s.id} → ${s.module}`).toBe(false);
      }
      expect(s.module.startsWith('@engine/'), `${s.id} → ${s.module}`).toBe(true);
    }
  });
});

// ── 2. Static import: declared ≠ wired, counted against one number ──────────

describe('engine feature coverage — wiring', () => {
  it('wires exactly EXPECTED_WIRED games to their declared module', () => {
    const wired: string[] = [];
    const unwired: string[] = [];

    for (const entry of ALL_ACTION_52_GAMES) {
      const spec = requireFeature(entry.feature);
      const gameFile = findGameFile(entry.id);
      if (gameImportsModule(gameFile, spec.module)) {
        wired.push(`${entry.id} → ${spec.module}`);
      } else {
        unwired.push(`${entry.id} → ${spec.module} (wave ${spec.wave})`);
      }
    }

    // BOTH directions. Wiring without bumping EXPECTED_WIRED fails so the
    // number cannot lag reality; bumping without the import fails so the
    // number cannot lead reality. Either alone would allow drift.
    expect(
      wired.length,
      `expected ${EXPECTED_WIRED} wired game(s), scan found ${wired.length}.\n` +
        `wired:\n  ${wired.join('\n  ') || '(none)'}\n` +
        `not wired:\n  ${unwired.join('\n  ')}\n` +
        'If you just wired one of the listed games: bump EXPECTED_WIRED by 1 ' +
        '(this tree is shared with concurrent wiring sessions). If the list ' +
        'shows a game you did NOT wire: the detector followed a barrel hop ' +
        'it should not have — fix gameImportsModule, not the number.',
    ).toBe(EXPECTED_WIRED);
  });

  it('proves the scan can actually detect an import (fixture)', () => {
    // The wiring assertion above would pass vacuously at EXPECTED_WIRED = 0
    // even if `gameImportsModule` were broken and always returned false —
    // which is exactly the PlayerIdAuthority trap: a test that cannot fail.
    // So the detector is driven against a file that DOES import a known module.
    const bossFile = findGameFile('q4_boss');
    // BossGame imports GltfModelCache for createBestAvailableInstance.
    expect(
      gameImportsModule(
        bossFile,
        '@engine/2-systems/gameplay/systems/assets/GltfModelCache',
      ),
      'detector returned false for a file that demonstrably imports this module',
    ).toBe(true);

    // …and a module it does NOT import, so a detector stuck on `true` fails too.
    expect(
      gameImportsModule(bossFile, '@engine/1-kernel/core/ObjectPool'),
      'detector returned true for a module this file never imports',
    ).toBe(false);
  });

  it('finds exactly one game class per id, never zero and never two', () => {
    // `findGameFile` uses expect(...).toHaveLength(1) internally; driving it
    // here proves the needle is discriminating. If two files matched an id the
    // wiring check would throw rather than pick one — but a silent zero would
    // mean the scan reads no file at all and reports "not wired" forever.
    const sample = ALL_ACTION_52_GAME_IDS.slice(0, 5);
    for (const id of sample) {
      expect(fs.existsSync(findGameFile(id))).toBe(true);
    }
    expect(findGameFile('cheetahmen')).toContain('CheetahmenGame.ts');
  });
});

// ── 3. Registry honesty: wave 1 must point at something that exists ─────────

describe('engine feature coverage — registry honesty', () => {
  it('has every wave-1 module present on disk', () => {
    // A wave-1 feature claims "the module exists, only wire it". If the file
    // is missing the registry is advertising a building block that is not
    // there, and the wiring pass will discover it the hard way.
    const missing: string[] = [];
    for (const s of ENGINE_FEATURE_LIST) {
      if (s.wave !== 1) continue;
      if (!fs.existsSync(resolveModulePath(s.module))) {
        missing.push(`${s.id} → ${s.module}`);
      }
    }
    expect(missing, 'wave-1 features whose module file does not exist').toEqual([]);
  });

  it('splits into wave 1 (exists) and wave 2 (to build) with a summary each', () => {
    for (const s of ENGINE_FEATURE_LIST) {
      expect([1, 2]).toContain(s.wave);
      expect(s.summary.trim().length, s.id).toBeGreaterThan(10);
    }
    const wave1 = ENGINE_FEATURE_LIST.filter((s) => s.wave === 1).length;
    const wave2 = ENGINE_FEATURE_LIST.filter((s) => s.wave === 2).length;
    expect(wave1 + wave2).toBe(52);
    // Recorded so a surprise in either direction is visible in a failure
    // rather than a number someone has to re-count by hand.
    expect(wave1, 'wave-1 (already exists) count changed').toBe(18);
  });
});
