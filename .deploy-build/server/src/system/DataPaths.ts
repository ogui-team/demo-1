// File: server/src/system/DataPaths.ts
//
// WHERE SERVER DATA LIVES, AND WHY IT IS NOT `__dirname`
// ========================================================
// Two of this server's stores persist to disk. Both used to build their path from
// `__dirname`, which is correct in development and catastrophic in a build:
//
//   dev   `server/src/system`                    → `server/data/...`            ✓
//   prod  `server/dist/server/src/system`        → `server/dist/server/data/...` ✗
//
// And `npm run build` is `rmSync('dist', { recursive: true })` before `tsc`. So a
// production build did not merely write saves somewhere unreachable — it DELETED every
// player inventory the previous deployment had written. A deploy was a data-loss event,
// and it was completely silent: the build succeeded, the server started, and every player
// came back empty.
//
// Nothing noticed because the wrong path is not an error. Writes succeed. The files just
// land somewhere nobody looks, and get wiped on the next build.
//
// THE RULE
// --------
// Resolved once, from a marker that is identical in every layout, with a `dist`
// guard that turns this class of mistake into a startup failure instead of silent
// data loss. If you find yourself adding a third `path.resolve(__dirname, ...)` store,
// route it through here instead.

import * as fs from 'fs';
import * as path from 'path';

/** Package name of the server, used to recognise the package root in both layouts. */
const SERVER_PACKAGE_NAME = 'ps1-game-server';

/**
 * The server package root, found by walking up from this module to the nearest
 * `package.json` whose name is the server's.
 *
 * WHY WALK UP RATHER THAN COUNTING `..`: the depth differs between layouts
 * (`src/system` vs `dist/server/src/system`), so any fixed number of `..` is correct in
 * exactly one of them. Walking to a named marker is correct in both, and stays correct
 * if the build output is renamed or nested differently.
 *
 * RETURNS NULL WHEN IT CANNOT FIND ONE, and the caller falls back rather than throwing.
 * Two reasons, and both are real:
 *
 *   · A test that mocks `fs` has no real manifest to read. Probing at import time made the
 *     module unimportable under such a mock, which is how this was found.
 *   · A bundled or relocated deployment may not have a `package.json` above the code at
 *     all, and refusing to persist a player's inventory over it is a worse failure than
 *     persisting it somewhere documented.
 *
 * The `dist` guard in `resolveServerDataPath` is the check that must not bend; this one
 * bends.
 */
function findServerRoot(): string | null {
  let dir = __dirname;
  for (let depth = 0; depth < 8; depth += 1) {
    const manifest = path.join(dir, 'package.json');
    try {
      if (fs.existsSync(manifest)) {
        const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { name?: unknown };
        if (parsed.name === SERVER_PACKAGE_NAME) return dir;
      }
    } catch {
      // Unreadable or malformed: keep walking. Not the marker we are looking for.
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Where mutable server state lives.
 *
 * `GAME_DATA_DIR` overrides it, which is what a container or a PaaS wants: it will mount
 * a volume somewhere the image build cannot know about, and it cannot be expressed as a
 * fixed relative path from the source tree.
 *
 * The fallback is the process working directory, which is the `server/` package for every
 * documented start command. It is a weaker default than the discovered root and it is
 * named here so that "started from the wrong directory" is a diagnosable sentence rather
 * than a mystery directory.
 */
function resolveDataRoot(): string {
  const override = process.env.GAME_DATA_DIR;
  if (typeof override === 'string' && override.trim().length > 0) {
    return path.resolve(override.trim());
  }
  return path.join(findServerRoot() ?? process.cwd(), 'data');
}

/**
 * THE GUARD.
 *
 * A data directory inside the build output is always a mistake, and always silent. This
 * throws at module load rather than letting the first `saveToDisk` create a directory
 * that the next build removes. Failing here costs one boot; failing later costs everyone's
 * inventory.
 */
function assertOutsideBuildOutput(dir: string): string {
  const normalized = path.resolve(dir);
  if (normalized.split(path.sep).includes('dist')) {
    throw new Error(
      `[DataPaths] Refusing to use a data directory inside a build output directory: ${normalized}. `
      + '`npm run build` deletes `dist/`, so anything written here is deleted on the next build. '
      + 'Set GAME_DATA_DIR to a path outside it, or fix the store to use resolveServerDataDir().',
    );
  }
  return normalized;
}

let cachedRoot: string | null = null;

/**
 * `<server root>/data`, or `GAME_DATA_DIR` when set.
 *
 * RESOLVED ON FIRST CALL, NOT AT IMPORT. Probing the filesystem as a module side effect
 * makes the module unimportable under any test that mocks `fs`, and makes "importing this
 * throws" a thing that can happen. A function is not.
 */
export function resolveServerDataDir(): string {
  cachedRoot ??= resolveDataRoot();
  return cachedRoot;
}

/** Absolute path to a file under the data root, creating the directory if needed. */
export function resolveServerDataPath(...segments: string[]): string {
  const dir = assertOutsideBuildOutput(path.join(resolveServerDataDir(), ...segments));
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/**
 * Test seam: forget the memoised root.
 *
 * Only meaningful when `GAME_DATA_DIR` changes within one process, which is what a test
 * asserting the override actually does. Production sets it before the process starts.
 */
export function resetServerDataDirCacheForTests(): void {
  cachedRoot = null;
}