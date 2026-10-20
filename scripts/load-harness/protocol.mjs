/**
 * THE HANDSHAKE THE HARNESS HAS TO SPEAK
 * =======================================
 *
 * THE SERVER WILL NOT TALK TO A CLIENT THAT CANNOT PROVE IT IS THE SAME BUILD
 * ---------------------------------------------------------------------------
 * `validateClientProtocol` (server/src/index.ts) refuses any `HOST_GAME` or
 * `PLAYER_JOIN` whose `protocol` envelope does not carry the server's own
 * `snapshotSchemaVersion` and the collision config's `{ version, checksum }`. A browser
 * client has both because it built the map before it hosted. A headless load generator
 * has neither, so it has to ask.
 *
 * ONE OWNER, NOT TWO
 * ------------------
 * The values are NOT re-derived here. `scripts/print-protocol-handshake.mjs` runs the
 * SERVER's own `getCollisionConfigMetadata()` and `SNAPSHOT_SCHEMA_VERSION` through
 * ts-node, so the answer is the server's answer and not this harness's guess at it.
 * That is the difference between a harness that speaks the protocol and a harness that
 * happens to speak today's protocol.
 *
 * THE FALLBACK IS A FALLBACK, AND IT SAYS SO
 * -------------------------------------------
 * ts-node is a devDependency. If it is missing, the harness can still compute the
 * envelope from the same `mapColliders.json` the server reads — the algorithm is
 * FNV-1a over a stable stringification, and it is reproduced here verbatim. But a
 * reproduced algorithm is a SECOND OWNER of that algorithm, so:
 *
 *   · the fallback is labelled `local-recompute`, never `server`,
 *   · the result is VERIFIED against the server's own answer when the join succeeds
 *     (`JOIN_ACK.protocol` carries it), and a mismatch fails the run loudly,
 *   · the report prints which path was taken, so nobody reads a fallback number as a
 *     server number.
 *
 * The verification is the part that matters. It is what turns "the fallback might be
 * wrong" into "the fallback was checked against the authority and agreed".
 */

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');

/** The server's own handshake printer. It is the authority for these two numbers. */
export const HANDSHAKE_HELPER_RELATIVE_PATH = path.join('scripts', 'print-protocol-handshake.mjs');

/** The collider config both sides fingerprint. */
export const COLLIDER_CONFIG_RELATIVE_PATH = path.join('client', 'src', 'assets', 'mapColliders.json');

/**
 * Ask the server's own code for the handshake.
 *
 * @param {{repoRoot?: string, timeoutMs?: number}} [options]
 * @returns {Promise<{protocol: {collisionAuthority: {version: number, checksum: string}, snapshotSchemaVersion: number}, provenance: 'server'}>}
 * @throws when the helper is missing, fails, or answers with something that is not a handshake.
 */
export async function readServerHandshake(options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const helperPath = path.join(repoRoot, HANDSHAKE_HELPER_RELATIVE_PATH);
  const { stdout } = await execFileAsync(process.execPath, [helperPath], {
    encoding: 'utf8',
    cwd: repoRoot,
    timeout: options.timeoutMs ?? 120_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const protocol = parseHandshake(stdout);
  return { protocol, provenance: 'server' };
}

/**
 * Recompute the handshake from the shared collider config.
 *
 * The FNV-1a over a stable stringification is reproduced from
 * `server/src/collision/MapCollisionData.ts` and `client/src/3-network/network/MapCollisionData.ts`,
 * which are the same algorithm on both sides. The key order uses `localeCompare`
 * because THAT is what both sides use — a plain byte sort would be a different hash on
 * a machine with a different locale, which is a bug in the original, not something this
 * harness should paper over by guessing.
 *
 * @param {{repoRoot?: string}} [options]
 * @returns {Promise<{protocol: {collisionAuthority: {version: number, checksum: string}, snapshotSchemaVersion: number}, provenance: 'local-recompute'}>}
 */
export async function recomputeHandshakeLocally(options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const configPath = path.join(repoRoot, COLLIDER_CONFIG_RELATIVE_PATH);
  const raw = await readFile(configPath, 'utf8');
  const config = JSON.parse(raw);
  const snapshotSchemaVersion = await readSnapshotSchemaVersion(options);
  return {
    protocol: {
      collisionAuthority: {
        version: config.version,
        checksum: computeChecksum(config),
      },
      snapshotSchemaVersion,
    },
    provenance: 'local-recompute',
  };
}

/**
 * The handshake, from the server when possible and recomputed when not.
 *
 * @param {{repoRoot?: string, preferLocal?: boolean}} [options]
 * @returns {Promise<{protocol: object, provenance: 'server'|'local-recompute', serverAttemptError: string|null}>}
 */
export async function resolveHandshake(options = {}) {
  if (options.preferLocal === true) {
    const local = await recomputeHandshakeLocally(options);
    return { ...local, serverAttemptError: null };
  }
  try {
    const server = await readServerHandshake(options);
    return { ...server, serverAttemptError: null };
  } catch (error) {
    const local = await recomputeHandshakeLocally(options);
    return { ...local, serverAttemptError: error.message };
  }
}

/**
 * Compare the handshake the harness sent with the one the server answered with.
 *
 * @param {object|null} sent
 * @param {object|null} received The `protocol` field of a `JOIN_ACK` or `GAME_START`.
 * @returns {{agreed: boolean, differences: string[]}}
 */
export function compareHandshake(sent, received) {
  const differences = [];
  if (!sent || !received) {
    return { agreed: false, differences: ['one side of the handshake was missing'] };
  }
  if (sent.snapshotSchemaVersion !== received.snapshotSchemaVersion) {
    differences.push(
      `snapshotSchemaVersion: sent ${String(sent.snapshotSchemaVersion)}, server ${String(received.snapshotSchemaVersion)}`,
    );
  }
  const sentCollision = sent.collisionAuthority ?? {};
  const receivedCollision = received.collisionAuthority ?? {};
  if (sentCollision.version !== receivedCollision.version) {
    differences.push(`collisionAuthority.version: sent ${String(sentCollision.version)}, server ${String(receivedCollision.version)}`);
  }
  if (sentCollision.checksum !== receivedCollision.checksum) {
    differences.push(`collisionAuthority.checksum: sent ${String(sentCollision.checksum)}, server ${String(receivedCollision.checksum)}`);
  }
  return { agreed: differences.length === 0, differences };
}

/**
 * Parse and validate a handshake.
 *
 * @param {string} text
 * @returns {{collisionAuthority: {version: number, checksum: string}, snapshotSchemaVersion: number}}
 * @throws when the text is not a handshake. A malformed answer is a FAILURE, never a
 *   default: a default here would be a fabricated protocol that the server then
 *   rejects, and the report would say "the handshake was read".
 */
export function parseHandshake(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`the handshake helper did not answer with JSON: ${error.message}`);
  }
  const version = parsed?.collisionAuthority?.version;
  const checksum = parsed?.collisionAuthority?.checksum;
  const snapshotSchemaVersion = parsed?.snapshotSchemaVersion;
  if (typeof version !== 'number' || typeof checksum !== 'string' || typeof snapshotSchemaVersion !== 'number') {
    throw new Error(
      'the handshake helper answered with a shape that is not a handshake: '
      + JSON.stringify(parsed),
    );
  }
  return {
    collisionAuthority: { version, checksum },
    snapshotSchemaVersion,
  };
}

/**
 * The snapshot schema version, read from the shared contracts.
 *
 * @param {{repoRoot?: string}} [options]
 * @returns {Promise<number>}
 */
async function readSnapshotSchemaVersion(options) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const contractPath = path.join(repoRoot, 'packages', 'shared-contracts', 'src', 'network', 'snapshot.ts');
  const source = await readFile(contractPath, 'utf8');
  const match = /export\s+const\s+SNAPSHOT_SCHEMA_VERSION\s*(?::\s*[^=]+)?=\s*(\d+)/.exec(source);
  if (!match) {
    throw new Error(`SNAPSHOT_SCHEMA_VERSION was not found in ${contractPath}`);
  }
  return Number(match[1]);
}

/**
 * FNV-1a over a stable stringification — the algorithm both sides use.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function computeChecksum(value) {
  const text = stableStringify(value);
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * A stable stringification, matching the server's and the client's.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  const record = value;
  const keys = Object.keys(record).sort((left, right) => left.localeCompare(right));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}
