/**
 * The production `track()` call sites, and the keys they are allowed to send.
 *
 * WHY THIS GUARD EXISTS
 * ---------------------
 * The redaction policy is a DENY list, and a deny list is only as good as the
 * call sites that feed it: a new `AnalyticsService.track('x', { someNewId: … })`
 * would smuggle an identifier out unless somebody classifies the key. So
 * every key every production call site uses has to be classified — either as
 * "denied by the policy" or as "an aggregate that may leave".
 *
 * THE SCAN HAS TO PROVE IT MATCHED
 * --------------------------------
 * A source-scanning guard whose region extraction silently matches NOTHING
 * passes on any input whatsoever, including the bug (AGENT_DOCTRINE §1, and
 * the wave's own scorecard: seven of the 29 failures were guards pointing at
 * a MOVED file). So this file asserts that the scan found the call sites, in
 * BOTH expected files, before it asserts anything about them — and a file
 * that moved makes `readFileSync` throw, which fails the test loudly instead
 * of quietly passing it.
 */

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isDeniedAnalyticsDataKey } from '@engine/4-runtime/analytics/AnalyticsOutboundPolicy';

const REPO_ROOT_URL = new URL('../../../', import.meta.url);
const REPO_ROOT_PATH = fileURLToPath(REPO_ROOT_URL);

function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, REPO_ROOT_URL)), 'utf8');
}

/**
 * Remove comments, so a scan sees CODE and not prose.
 *
 * `AnalyticsService`'s own docblock contains a usage example with a quoted
 * `AnalyticsService.track('item_used', …)` in it. Scanning the raw text
 * would find a "recorder" in a file that only documents the API — a false
 * positive that makes the guard cry wolf, and a guard that cries wolf gets
 * ignored.
 *
 * The stripper is line-based and tracks the block-comment state. It is
 * self-checking: the "the scan MATCHES" case below asserts that the
 * production call sites are still all found, so a stripper that went wrong
 * fails the test instead of quietly finding nothing.
 */
function stripComments(source: string): string {
  const kept: string[] = [];
  let inBlockComment = false;

  for (const line of source.split('\n')) {
    const trimmed = line.trim();

    if (inBlockComment) {
      if (trimmed.includes('*/')) {
        inBlockComment = false;
      }
      continue;
    }

    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) {
        inBlockComment = true;
      }
      continue;
    }

    if (trimmed.startsWith('//')) {
      continue;
    }

    kept.push(line);
  }

  return kept.join('\n');
}

/**
 * Every client file that records an analytics event.
 *
 * The WHOLE client tree is scanned, not just the two known files, so a call
 * site added somewhere else cannot slip past the classification below. The
 * result is compared against the expected list, so a new recorder fails the
 * test until its keys are classified.
 */
function findClientFilesThatRecordAnalytics(): string[] {
  const found: string[] = [];

  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'archive') {
        continue;
      }
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.ts')) {
        continue;
      }
      const code = stripComments(readFileSync(full, 'utf8'));
      if (/AnalyticsService\.track\(\s*['"]/.test(code)) {
        found.push(relative(REPO_ROOT_PATH, full).split('\\').join('/'));
      }
    }
  };

  walk(join(REPO_ROOT_PATH, 'client', 'src'));
  return found;
}

/** The gameplay files that record analytics in production. */
const PRODUCTION_CALL_SITE_FILES = [
  'client/src/2-systems/gameplay/systems/inventory/InventorySystem.ts',
  'client/src/2-systems/gameplay/systems/ai/EnemyAIExpansion.ts',
];

/** The service itself — its shorthand helpers put data in the log too. */
const SERVICE_FILE = 'client/src/2-systems/gameplay/systems/AnalyticsService.ts';

interface ExtractedCallSite {
  file: string;
  eventName: string;
  keys: string[];
}

/**
 * The keys the gameplay code may put in an analytics payload.
 *
 * Everything here is a gameplay aggregate: a weapon kind, a damage number, a
 * mob type. None of them identifies a person or a place. A key that is NOT
 * here and NOT denied by the policy is a hole in the filter, and the
 * classification case below fails until it is classified.
 */
const ALLOWED_DATA_KEYS = new Set([
  'amount',
  'ammoLeft',
  'by',
  'damage',
  'durationMs',
  'intensity',
  'killedBy',
  'triggerType',
  'type',
  'weapon',
]);

/** The top-level keys of the object literal a `track()` call carries. */
function extractDataKeys(objectBody: string): string[] {
  return objectBody
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => part.split(':')[0].trim())
    .filter((key) => /^[A-Za-z_$][\w$]*$/.test(key));
}

function extractProductionCallSites(): ExtractedCallSite[] {
  const sites: ExtractedCallSite[] = [];

  for (const file of PRODUCTION_CALL_SITE_FILES) {
    const source = stripComments(readSource(file));
    const pattern = /AnalyticsService\.track\(\s*'([a-z_]+)'\s*,\s*\{([^}]*)\}\s*\)/g;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(source)) !== null) {
      sites.push({ file, eventName: match[1], keys: extractDataKeys(match[2]) });
    }
  }

  return sites;
}

function extractHelperCallSites(): ExtractedCallSite[] {
  const source = stripComments(readSource(SERVICE_FILE));
  const sites: ExtractedCallSite[] = [];
  // The helper form is `this.track(<name>, { ... })`, and the name may be a
  // ternary (`action === 'enter' ? 'level_entered' : 'level_exited'`), so the
  // name is matched loosely and only the object literal is parsed.
  const pattern = /this\.track\([^,]+,\s*\{([^}]*)\}\s*\)/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(source)) !== null) {
    sites.push({ file: SERVICE_FILE, eventName: 'helper', keys: extractDataKeys(match[1]) });
  }

  return sites;
}

describe('the production analytics call sites', () => {
  it('the scan MATCHES — it is not reading an empty region', () => {
    const sites = extractProductionCallSites();

    // The scan has to have found something. A guard that reads nothing
    // passes on any input, including the defect it exists to catch.
    expect(sites.length).toBeGreaterThanOrEqual(6);

    // And it has to have found them in BOTH expected files — a file that
    // moved makes readFileSync throw, and a file that stopped calling
    // `track()` shows up here as a missing contribution.
    const filesWithCallSites = new Set(sites.map((site) => site.file));
    expect(filesWithCallSites.size).toBe(PRODUCTION_CALL_SITE_FILES.length);
    for (const file of PRODUCTION_CALL_SITE_FILES) {
      expect(sites.filter((site) => site.file === file).length).toBeGreaterThan(0);
    }

    // The service's own helpers are the other way data enters the log.
    const helpers = extractHelperCallSites();
    expect(helpers.length).toBeGreaterThanOrEqual(6);
  });

  it('no OTHER file records analytics — a new call site has to be classified here', () => {
    const filesThatRecord = findClientFilesThatRecordAnalytics();

    // The whole client tree is scanned, so a call site added in a file
    // nobody listed cannot slip past the classification below.
    expect([...filesThatRecord].sort()).toEqual([...PRODUCTION_CALL_SITE_FILES].sort());
  });

  it('every key a call site sends is classified — allowed to leave, or denied by the policy', () => {
    const sites = [...extractProductionCallSites(), ...extractHelperCallSites()];
    const unclassified = new Set<string>();

    for (const site of sites) {
      for (const key of site.keys) {
        if (!isDeniedAnalyticsDataKey(key) && !ALLOWED_DATA_KEYS.has(key)) {
          unclassified.add(key);
        }
      }
    }

    expect(
      [...unclassified],
      'A production analytics call site sends a key that is neither denied by the outbound policy nor on the allowed list. Classify it: add it to ALLOWED_DATA_KEYS if it is a gameplay aggregate, or to the policy\'s deny list if it identifies anybody.',
    ).toEqual([]);
  });

  it('the identifiers the gameplay code sends are denied by the policy', () => {
    const sites = extractProductionCallSites();
    const deniedKeys = new Set<string>();

    for (const site of sites) {
      for (const key of site.keys) {
        if (isDeniedAnalyticsDataKey(key)) {
          deniedKeys.add(key);
        }
      }
    }

    // The production call sites send a player id, an item id, an entity id
    // and a group id. If the policy stopped denying any of them, the payload
    // would start identifying people — so the deny list is pinned here.
    expect([...deniedKeys].sort()).toEqual(['entityId', 'groupId', 'itemId', 'playerId']);
  });
});
