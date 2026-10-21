/// <reference types="vitest" />
/**
 * ONE CAP, ONE OWNER, TRANSPORTED — NEVER DUPLICATED.
 *
 * THE RULE
 * --------
 * A cap that the CLIENT and the SERVER both have to agree about must have
 * exactly one owner and exactly one transport. `MAX_FRONTIER_PACK_ACTORS` is
 * owned by `packages/shared-contracts`; the server reads it from there and
 * the client learns it from the handshake's `simulation` block.
 *
 * The two ways it can go wrong, and neither produces an error:
 *
 *   1. THE CLIENT READS AN ENV VAR FOR IT. The client is a browser bundle; it
 *      has no environment, so the "env var" would be a build-time constant or
 *      a query parameter — and the client would then be running against a cap
 *      the server never agreed to. The client and the server would disagree
 *      about how many pack actors a session holds, and nothing would say so.
 *
 *   2. EITHER SIDE DECLARES ITS OWN COPY. A `const MAX_FRONTIER_PACK_ACTORS =
 *      512` in the client is a second owner of a number that already has one.
 *      It agrees with the first until somebody tunes the first.
 *
 * WHY A SCAN AND NOT AN ASSERTION
 * -------------------------------
 * Because the failure is a SECOND COPY, and a second copy of a value cannot be
 * detected by comparing the value to the original: the copy is equal. The only
 * thing that distinguishes "one constant with two import paths" from "two
 * constants that agree today" is WHERE IT IS DECLARED, so the probe has to
 * look at the source.
 *
 * AND THE SCAN HAS TO PROVE IT MATCHED
 * ------------------------------------
 * Every scan in this file reports success when it finds nothing, so "found
 * nothing" and "looked in the wrong place" are indistinguishable — and the
 * second one is what a renamed directory or a changed vitest root produces,
 * silently, on a run that reports all green. Seven of this wave's failures
 * were guards pointing at a moved file. So:
 *
 *   - the scanned file set is asserted to be non-empty and implausibly small,
 *   - the env-read probe is asserted to find REAL env reads in the client, so
 *     a probe that matches nothing is distinguishable from a probe that has
 *     nothing to complain about,
 *   - the "is this name a capacity knob?" classifier is itself tested against
 *     names it must accept and names it must reject, so a classifier that
 *     always returns false cannot pass this suite.
 *
 * PATHS
 * -----
 * Every path in this file is ABSOLUTE, built from `REPO_ROOT`, and reported
 * back as a repo-relative POSIX path (`path.relative` then `split(path.sep)
 * .join('/')`). The probe never sees a root-relative path and a bare relative
 * path interchangeably — a predicate that is handed two shapes of path answers
 * two different questions, and the difference is invisible in the result.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_FRONTIER_PACK_ACTORS } from '@shared/contracts';

const REPO_ROOT = process.cwd();

const CLIENT_ROOT = path.join(REPO_ROOT, 'client', 'src');
const SERVER_ROOT = path.join(REPO_ROOT, 'server', 'src');
const SHARED_ROOT = path.join(REPO_ROOT, 'packages', 'shared-contracts', 'src');
const CAPACITY_CONFIG_FILE = path.join(SERVER_ROOT, 'system', 'CapacityConfig.ts');
const CAPACITY_CONFIG_FILE_REL = 'server/src/system/CapacityConfig.ts';
const SESSION_LIFECYCLE_FILE_REL = 'server/src/session/sessionLifecycle.ts';
const SERVER_INDEX_FILE_REL = 'server/src/index.ts';

/**
 * THE OWNER MAP: which server file is allowed to read which environment knob.
 *
 * A map rather than a list of "variables this task added", because the rule is
 * not about which variables exist — it is about who READS them. A knob with
 * two readers is two knobs that can disagree, and the disagreement is silent:
 * both readers parse, both succeed, and the second one to be edited is the one
 * nobody edits.
 *
 * `transitionalReaders` are readers allowed IN ADDITION to the owner while a
 * filed request to remove them is still pending. They are NAMED, so the hole
 * is visible and dated, and the assertion accepts the tree before AND after
 * the request lands — so landing the request does not turn this guard red.
 */
interface KnobOwner {
  /** The environment variable's name. */
  readonly variable: string;
  /** The ONE file allowed to read it. */
  readonly owner: string;
  /** Extra readers allowed while a filed request is pending. */
  readonly transitionalReaders?: readonly string[];
}

const KNOB_OWNERS: readonly KnobOwner[] = [
  // CAPACITY ceilings. Owned by the capacity module, which resolves them once
  // at startup and refuses to boot on a value it cannot use.
  { variable: 'SERVER_TICK_RATE_HZ', owner: CAPACITY_CONFIG_FILE_REL },
  { variable: 'MAX_SESSIONS_PER_PROCESS', owner: CAPACITY_CONFIG_FILE_REL },
  { variable: 'MAX_PLAYERS_PER_ROUND_ROOM', owner: CAPACITY_CONFIG_FILE_REL },
  { variable: 'MAX_PLAYERS_PER_PERSISTENT_ROOM', owner: CAPACITY_CONFIG_FILE_REL },
  // LIFECYCLE POLICY knobs. Owned by the policy module, whose policy is
  // "warn and fall back", and where `0` means "disable the policy" rather
  // than "not a number". The default they fall back to is written down in
  // `RoomCapacity.ts` and imported from there.
  { variable: 'PERSISTENT_WORLD_IDLE_UNLOAD_MS', owner: SESSION_LIFECYCLE_FILE_REL },
  { variable: 'PERSISTENT_WORLD_IDLE_SWEEP_MS', owner: SESSION_LIFECYCLE_FILE_REL },
  // The two payload ceilings: `index.ts` still reads them itself until the
  // filed request replaces its two local reads with the resolved ones.
  {
    variable: 'WS_MAX_PAYLOAD_BYTES',
    owner: CAPACITY_CONFIG_FILE_REL,
    transitionalReaders: [SERVER_INDEX_FILE_REL],
  },
  {
    variable: 'HTTP_JSON_LIMIT',
    owner: CAPACITY_CONFIG_FILE_REL,
    transitionalReaders: [SERVER_INDEX_FILE_REL],
  },
];

const SKIP_DIRS = new Set(['node_modules', 'dist', 'archive', 'coverage', '.git', '.typescript_cache']);

/** Repo-relative, POSIX-separated. The ONE shape a path is reported in here. */
function repoRelative(file: string): string {
  return path.relative(REPO_ROOT, file).split(path.sep).join('/');
}

/**
 * The body of a top-level `function <name>` in a source file.
 *
 * The closing brace of a top-level function is at column 0 in this codebase's
 * style, which is what makes the cut unambiguous — a brace counter would have
 * to understand strings, comments and template literals, and a brace counter
 * that gets those wrong extracts the WRONG function and reports a confident
 * answer about it.
 *
 * Returns an EMPTY string when the function is not found, so the caller can
 * assert that it found something rather than scanning an empty string and
 * concluding that the answer is "no".
 */
function extractFunctionBody(source: string, functionName: string): string {
  const start = source.indexOf(`function ${functionName}`);
  if (start < 0) return '';
  const end = source.indexOf('\n}', start);
  if (end < 0) return '';
  return source.slice(start, end);
}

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

const CLIENT_FILES = collectSourceFiles(CLIENT_ROOT);
const SERVER_FILES = collectSourceFiles(SERVER_ROOT);
const SHARED_FILES = collectSourceFiles(SHARED_ROOT);
const ALL_FILES = [...CLIENT_FILES, ...SERVER_FILES];

/**
 * The capacity knobs a client must never read from its own environment.
 *
 * A LIST OF PATTERNS rather than one broad pattern, and the list is narrow on
 * purpose.
 *
 * The first draft of this was `/(MAX_|CAP_|TICK_RATE|...)/`, and `MAX_` is
 * where it went wrong: it matches `MAX_LEVEL`, `MAX_CAMERA_ACTORS` and every
 * other name that begins with "max" and has nothing to do with a capacity. A
 * probe with false positives gets deleted, and then it protects nothing — so
 * the patterns name the SPECIFIC caps this rule is about, and the
 * classifier's own test below pins both the names it must accept and the
 * names it must reject.
 */
const CAPACITY_ENV_NAME_PATTERNS: RegExp[] = [
  /PACK_ACTOR/,     // the frontier pack actor cap
  /ACTOR_CAP/,      // a cap on actors, by whatever name it carries
  /TICK_RATE/,      // the simulation tick rate
  /RELEVANCE/,      // the area-of-interest radius
  /RADIUS/,         // a radius
  /SESSIONS_PER/,   // sessions per process
  /PLAYERS_PER/,    // seat ceilings
  /SEAT_/,          // seat counts
  /MAX_PLAYERS/,
  /PAYLOAD/,        // the WebSocket frame ceiling
  /JSON_LIMIT/,     // the HTTP body ceiling
  /HTTP_JSON/,
  /WS_MAX/,
  /SIMULATION_/,    // a simulation-profile knob
];

function isCapacityEnvName(name: string): boolean {
  return CAPACITY_ENV_NAME_PATTERNS.some((pattern) => pattern.test(name));
}

/**
 * Does this file READ the named environment variable?
 *
 * THREE FORMS, and the distinction matters:
 *
 *   `process.env.NAME`        a direct read
 *   `process.env['NAME']`     a direct read, bracket form
 *   `'NAME'` / `"NAME"`       a string literal, which is how a name appears in
 *                             a lookup table such as `CAPACITY_ENV_VARS`
 *
 * A bare identifier is NOT a read. `export const MAX_SESSIONS_PER_PROCESS =
 * capacityConfig.maxSessionsPerProcess;` names the capacity, and it SHOULD —
 * that is the resolved constant, not the environment. A docblock that writes
 * the variable name in backticks is prose, and a probe that cannot tell prose
 * from code reports every file that EXPLAINS the knob as a file that READS it.
 */
function readsEnvVariable(source: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // SINGLE OR DOUBLE QUOTES ONLY. A backtick is markdown code formatting in a
  // docblock, not a string literal — and a docblock that writes the variable
  // name in backticks is prose, not a read.
  const literal = new RegExp(`['"]${escaped}['"]`).test(source);
  const direct = new RegExp(`process\\.env(?:\\?\\.)?(?:\\.${escaped}|\\[\\s*['"]${escaped}['"]\\s*\\])`).test(source);
  return literal || direct;
}

/**
 * Every statically-named environment variable a file reads.
 *
 * THREE SPELLINGS, because they are three different strings and a probe that
 * only knows one of them is a probe with a hole in it:
 *
 *   `process.env.NAME`      the common form
 *   `process.env?.NAME`     the optional-chained form, which is NOT `env.NAME`
 *   `process.env['NAME']`   the bracket form, which is how a literal is
 *                           usually written when the name is not an identifier
 *
 * A DYNAMIC lookup — `process.env[name]` — is deliberately NOT matched. It
 * reads whatever its caller asks for, so it cannot be classified by the name
 * in the source. `DiagnosticLogFlags` is the one such lookup in the client and
 * it is a debug-flag switch, not a capacity; the assertion below that no
 * capacity name is read dynamically lives in the client env section.
 */
function staticallyNamedEnvReads(source: string): string[] {
  const names: string[] = [];
  const pattern = /process\.env(?:\?\.)?(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*'([A-Za-z_][A-Za-z0-9_]*)'\s*\])/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    names.push(match[1] ?? match[2]);
  }
  return names;
}

describe('the capacity knobs have one owner', () => {
  it('scanned a real tree, not an empty directory', () => {
    // Guards the guard. A wrong root reads zero files and every assertion
    // below passes vacuously, on a run that reports all green.
    expect(fs.existsSync(CLIENT_ROOT), `missing ${CLIENT_ROOT}`).toBe(true);
    expect(fs.existsSync(SERVER_ROOT), `missing ${SERVER_ROOT}`).toBe(true);
    expect(fs.existsSync(path.join(SHARED_ROOT, 'network', 'snapshot.ts'))).toBe(true);

    expect(
      CLIENT_FILES.length,
      'the client scan found almost nothing, so every assertion below would pass vacuously',
    ).toBeGreaterThan(300);
    expect(
      SERVER_FILES.length,
      'the server scan found almost nothing, so every assertion below would pass vacuously',
    ).toBeGreaterThan(80);
    expect(SHARED_FILES.length).toBeGreaterThan(20);

    // The reported path shape, asserted rather than assumed: every reported
    // path is repo-relative and POSIX-separated, which is the only shape the
    // rest of this file reasons about.
    for (const file of [CLIENT_FILES[0], SERVER_FILES[0]]) {
      const reported = repoRelative(file);
      expect(path.isAbsolute(reported), `a reported path came back absolute: ${reported}`).toBe(false);
      expect(reported.includes('\\'), `a reported path came back with a backslash: ${reported}`).toBe(false);
    }
  });

  it('the shared-contracts constant really is the authority', () => {
    // The whole rule is "the client and the server agree with shared-contracts".
    // If shared-contracts stopped exporting the cap, the guard below would
    // pass for the wrong reason.
    expect(MAX_FRONTIER_PACK_ACTORS).toBe(512);
    const declaration = SHARED_FILES.filter((file) =>
      /export const MAX_FRONTIER_PACK_ACTORS\s*=/.test(fs.readFileSync(file, 'utf8')),
    );
    expect(declaration.map(repoRelative)).toEqual(['packages/shared-contracts/src/gameplay/frontier-pack.ts']);
  });
});

describe('the client does not own a capacity the server owns', () => {
  it('reads no capacity knob from an environment variable', () => {
    const offenders: string[] = [];
    for (const file of CLIENT_FILES) {
      const source = fs.readFileSync(file, 'utf8');
      for (const name of staticallyNamedEnvReads(source)) {
        if (isCapacityEnvName(name)) offenders.push(`${repoRelative(file)} -> ${name}`);
      }
    }

    expect(
      offenders,
      'the client reads a capacity from its own environment. A cap the client reads for itself '
        + 'and the server reads for itself is two caps, and two caps will disagree. The client '
        + 'learns the pack cap, the tick rate and the relevance radius from the handshake.',
    ).toEqual([]);
  });

  it('the env probe actually finds the client\'s real environment reads', () => {
    // A probe that matches nothing cannot tell "the client reads no capacity
    // knob" from "the probe is broken". So the probe is shown the reads that
    // ARE there.
    const names = new Set<string>();
    for (const file of CLIENT_FILES) {
      for (const name of staticallyNamedEnvReads(fs.readFileSync(file, 'utf8'))) names.add(name);
    }

    expect(names.size, 'the env probe found no reads at all in the client tree').toBeGreaterThan(0);
    expect(names.has('NODE_ENV')).toBe(true);
    // And none of the names it DID find is a capacity knob — the same claim
    // the previous test makes, reached from the other direction.
    expect([...names].filter(isCapacityEnvName)).toEqual([]);
  });

  it('reads no capacity knob through a dynamic environment lookup either', () => {
    // `process.env[name]` cannot be classified by the name in the source, so
    // the DYNAMIC form is checked by looking at what the callers ask for.
    const callers = CLIENT_FILES.filter((file) =>
      /process\.env\[/.test(fs.readFileSync(file, 'utf8')),
    );

    // The lookup itself is legitimate — it is a debug-flag switch. What would
    // not be legitimate is a capacity name reaching it, and the only way a
    // name reaches it is through a caller, so the callers are scanned for
    // capacity-shaped names.
    const offenders: string[] = [];
    for (const file of callers) {
      const source = fs.readFileSync(file, 'utf8');
      const requested = source.match(/['"]([A-Z][A-Z0-9_]{3,})['"]/g) ?? [];
      for (const literal of requested) {
        const name = literal.slice(1, -1);
        if (isCapacityEnvName(name)) offenders.push(`${repoRelative(file)} -> ${name}`);
      }
    }

    expect(
      offenders,
      'a capacity knob reaches a dynamic environment lookup. The client must not read a cap for '
        + 'itself; it reads it from the handshake.',
    ).toEqual([]);
  });

  it('declares no local copy of the pack actor cap', () => {
    // A local declaration is a SECOND OWNER, and a second owner is
    // indistinguishable from the first until somebody tunes the first.
    //
    // THE PATTERN IS NARROW ON PURPOSE. It names PACK-ACTORS and ACTOR-CAP
    // declarations and nothing else. A wider pattern — anything ending in
    // `MAX_ACTORS` — matched `FrontierCrowdSystem`'s `MAX_ACTORS = 2048`,
    // which is the CLIENT's own flocking buffer and has nothing to do with how
    // many pack actors a session holds. A probe with a false positive gets
    // deleted, and then it protects nothing.
    const declarationPattern =
      /(?:^|[^\w.$])(?:const|let|var)\s+(?:MAX_FRONTIER_PACK_ACTORS|\w*PACK_ACTORS\w*|\w*ACTOR_CAP\w*)\s*=/;

    const offenders: string[] = [];
    for (const file of CLIENT_FILES) {
      if (declarationPattern.test(fs.readFileSync(file, 'utf8'))) offenders.push(repoRelative(file));
    }

    expect(
      offenders,
      'the client declares a pack actor cap of its own. Import the shared constant, or read the '
        + "value from the handshake's simulation block — do not declare it again.",
    ).toEqual([]);
  });

  it('imports the shared pack actor cap rather than restating it, if it names it at all', () => {
    // Today the client names it nowhere, which is CORRECT: the client learns
    // the cap from the handshake. The rule is therefore about the FORM when it
    // does name it — an import from `@shared/contracts` is fine, a local
    // declaration is not — and this test says so without requiring the
    // client to name it at all.
    const clientMentions = CLIENT_FILES.filter((file) =>
      fs.readFileSync(file, 'utf8').includes('MAX_FRONTIER_PACK_ACTORS'),
    );
    const clientDeclarations = clientMentions.filter((file) =>
      /(?:^|[^\w.$])(?:const|let|var)\s+MAX_FRONTIER_PACK_ACTORS\s*=/.test(fs.readFileSync(file, 'utf8')),
    );

    expect(clientDeclarations.map(repoRelative)).toEqual([]);
  });
});

describe('the server reads its capacity knobs from one place', () => {
  it('has exactly one reader per knob, and the reader is the owner', () => {
    // THE OWNER MAP.
    //
    // The rule is not "the variables this task added". The rule is "exactly ONE
    // server file reads each knob, and it is the file that owns it" — and the
    // map says which file owns which knob, because a guard that cannot name the
    // owner cannot tell a second reader from the owner.
    //
    // The map has THREE kinds of entry, and the difference between them is the
    // whole point:
    //
    //   1. A CAPACITY ceiling, owned by `CapacityConfig.ts`. This module
    //      resolves it from the environment and every other module reads the
    //      resolved value. The policy is "an unparseable value is a startup
    //      failure", because a server that comes up with the wrong capacity is
    //      worse than one that does not come up.
    //
    //   2. A LIFECYCLE POLICY knob, owned by `sessionLifecycle.ts`. The policy
    //      there is the opposite one — a malformed value earns a warning, `0`
    //      is a MEANINGFUL value (it disables the policy) — and the two
    //      policies are INCOMPATIBLE on a documented value. A ceiling module
    //      whose "unparseable means do not boot" rule governed a policy knob
    //      would have REJECTED that `0`. So the policy keeps the knob, and the
    //      default it falls back to stays written down in `RoomCapacity`.
    //
    //   3. A knob with a TRANSITIONAL reader: `index.ts` still reads the two
    //      payload ceilings itself until the filed request replaces its two
    //      local reads with the resolved ones. The extra reader is NAMED, so
    //      the hole is visible and dated rather than implied — and the
    //      assertion is written to accept the tree AFTER the request lands as
    //      well as before it, so fixing the tree does not break this guard.
    //
    // READ, not mentioned: `RoomCapacity.ts` re-exports the resolved constants
    // and explains them in prose, and neither of those is a second reader of
    // the environment.
    for (const knob of KNOB_OWNERS) {
      const readers = SERVER_FILES
        .filter((file) => readsEnvVariable(fs.readFileSync(file, 'utf8'), knob.variable))
        .map(repoRelative);

      const allowed = [knob.owner, ...(knob.transitionalReaders ?? [])];
      const offenders = readers.filter((reader) => !allowed.includes(reader));
      expect(
        offenders,
        `${knob.variable} is read by a file that does not own it. One module reads the `
          + 'environment for a knob, and the rest read its resolved value.',
      ).toEqual([]);

      const ownerExists = fs.existsSync(path.join(REPO_ROOT, knob.owner));
      if (ownerExists) {
        expect(
          readers,
          `${knob.variable} must be read by its owner (${knob.owner}). A knob whose owner is in `
            + 'the tree and does not read it is a knob nobody reads.',
        ).toContain(knob.owner);
      } else {
        // The owner is not in THIS tree (it lives on another branch). Then
        // nobody may read the knob here either: a reader without an owner is
        // the second reader this whole map exists to prevent.
        expect(
          readers,
          `${knob.variable} has no owner in this tree, so no file may read it here.`,
        ).toEqual([]);
      }
    }
  });

  it('the owner map is not vacuous — the owners are in the tree and they read', () => {
    // A map that names owners which do not exist, and a map whose owners read
    // nothing, would both pass the test above. So the map is shown its own
    // contents: at least one owner exists, and the knobs it owns are read by
    // it.
    const ownersInTree = KNOB_OWNERS.filter((knob) =>
      fs.existsSync(path.join(REPO_ROOT, knob.owner)),
    );

    expect(
      ownersInTree.length,
      'not one knob in the owner map has an owner in this tree, so the map asserts nothing.',
    ).toBeGreaterThan(0);

    const capacityConfig = path.join(REPO_ROOT, CAPACITY_CONFIG_FILE_REL);
    expect(fs.existsSync(capacityConfig)).toBe(true);
    const source = fs.readFileSync(capacityConfig, 'utf8');
    for (const variable of [
      'SERVER_TICK_RATE_HZ',
      'MAX_SESSIONS_PER_PROCESS',
      'MAX_PLAYERS_PER_ROUND_ROOM',
      'MAX_PLAYERS_PER_PERSISTENT_ROOM',
      'WS_MAX_PAYLOAD_BYTES',
      'HTTP_JSON_LIMIT',
    ]) {
      expect(
        readsEnvVariable(source, variable),
        `CapacityConfig.ts does not read ${variable}, so it does not own it either.`,
      ).toBe(true);
    }
  });

  it('the capacity module does not read the idle-unload policy knob', () => {
    // The decision this map encodes, stated directly: the idle-unload timeout
    // is a LIFECYCLE POLICY, the policy module reads the environment for it,
    // and the capacity module does not. A capacity module that resolved a
    // policy knob would reject the `0` that the policy documents as "disable
    // the policy", and two readers of one knob is the failure this whole file
    // exists to prevent.
    const source = fs.readFileSync(path.join(REPO_ROOT, CAPACITY_CONFIG_FILE_REL), 'utf8');

    expect(
      readsEnvVariable(source, 'PERSISTENT_WORLD_IDLE_UNLOAD_MS'),
      'CapacityConfig.ts reads the idle-unload knob. The policy module owns it; a second reader '
        + 'of one knob is two readers who can disagree about what 0 means.',
    ).toBe(false);
  });

  it('declares no local copy of the pack actor cap', () => {
    // The server's copy is the shared-contracts one, imported by
    // `FrontierPackRuntime`, which sizes the slot allocator and the SoA arrays
    // with it. A local declaration would be a second owner of a number the
    // pack runtime's indices are sized against — and the failure would be a
    // silent out-of-bounds, not an error.
    const offenders = SERVER_FILES.filter((file) =>
      /(?:^|[^\w.$])(?:const|let|var)\s+MAX_FRONTIER_PACK_ACTORS\s*=/.test(fs.readFileSync(file, 'utf8')),
    );

    expect(offenders.map(repoRelative)).toEqual([]);
  });

  it('imports the pack actor cap from shared-contracts', () => {
    // The non-vacuous half of the previous test: the server really does use
    // the shared constant, so "the server declares no copy of it" is a
    // statement about a real import rather than about nothing.
    const importers = SERVER_FILES.filter((file) => {
      const source = fs.readFileSync(file, 'utf8');
      return /MAX_FRONTIER_PACK_ACTORS/.test(source) && /from\s+'@shared\/contracts'/.test(source);
    });

    expect(importers.map(repoRelative).length).toBeGreaterThan(0);
    expect(importers.map(repoRelative)).toContain('server/src/actor/FrontierPackRuntime.ts');
  });

  it('builds the simulation profile FROM the shared constants, not from copies of them', () => {
    // THE GUARD THAT A VALUE COMPARISON CANNOT BE.
    //
    // `expect(profile.maxPackActors).toBe(MAX_FRONTIER_PACK_ACTORS)` passes
    // against a server-side copy of the number, because the copy has the same
    // value — which is exactly what a copy looks like until somebody tunes
    // the original. The only thing that distinguishes "reads the authority"
    // from "restates what the authority said today" is the SOURCE, so the
    // guard reads the source.
    //
    // It is a scan, so it has to prove it matched: the extracted body is
    // asserted to be non-empty and to contain all three shared identifiers,
    // and a body that mentions none of them is a failure, not a pass.
    const source = fs.readFileSync(CAPACITY_CONFIG_FILE, 'utf8');
    const body = extractFunctionBody(source, 'buildSimulationProfile');

    expect(body.length, 'buildSimulationProfile was not found in CapacityConfig.ts').toBeGreaterThan(0);
    expect(body, 'the extracted body is not the function').toContain('tickRateHz');
    expect(
      body,
      'buildSimulationProfile does not read MAX_FRONTIER_PACK_ACTORS. The transported cap must be '
        + 'the shared-contracts constant, not a number the server restated.',
    ).toContain('MAX_FRONTIER_PACK_ACTORS');
    expect(
      body,
      'buildSimulationProfile does not read SNAPSHOT_RELEVANCE_RADIUS.',
    ).toContain('SNAPSHOT_RELEVANCE_RADIUS');
    expect(
      body,
      'buildSimulationProfile does not read SNAPSHOT_SCHEMA_VERSION.',
    ).toContain('SNAPSHOT_SCHEMA_VERSION');

    // And the constants are IMPORTED, not declared here.
    expect(source).toMatch(/import\s*\{[^}]*MAX_FRONTIER_PACK_ACTORS[^}]*\}\s*from\s*'@shared\/contracts'/s);
  });
});

describe('the capacity-name classifier is not trivially false', () => {
  it('accepts the names it must accept', () => {
    // `MAX_LEVEL` and `MAX_CAMERA_ACTORS` are here on purpose: the first
    // draft of this classifier matched every name beginning with "MAX_", and
    // a probe that flags `MAX_LEVEL` is a probe that gets deleted.
    for (const name of [
      'NODE_ENV',
      'SERVER_URL',
      'SERVER_HTTP_URL',
      'VITE_SERVER_IP',
      'MAX_LEVEL',
      'MAX_CAMERA_ACTORS',
    ]) {
      expect(isCapacityEnvName(name), `${name} was classified as a capacity knob`).toBe(false);
    }
  });

  it('rejects the names it must reject', () => {
    for (const name of [
      'MAX_FRONTIER_PACK_ACTORS',
      'MAX_PACK_ACTORS',
      'SERVER_TICK_RATE_HZ',
      'WS_MAX_PAYLOAD_BYTES',
      'HTTP_JSON_LIMIT',
      'MAX_SESSIONS_PER_PROCESS',
      'SNAPSHOT_RELEVANCE_RADIUS',
      'PACK_ACTOR_CAP',
      'MAX_PLAYERS_PER_SESSION',
      'SIMULATION_TICK_RATE',
    ]) {
      expect(isCapacityEnvName(name), `${name} was not classified as a capacity knob`).toBe(true);
    }
  });
});
