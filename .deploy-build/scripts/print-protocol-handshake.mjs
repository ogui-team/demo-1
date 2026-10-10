/**
 * Print the protocol handshake a client must send to join.
 *
 * WHY THIS EXISTS
 * ---------------
 * The server refuses any HOST_GAME / PLAYER_JOIN whose `protocol` does not
 * carry `snapshotSchemaVersion` and the collision config's `{ version,
 * checksum }` (`validateClientProtocol` in server/src/index.ts). A browser
 * client has both: it builds the map before it hosts, so its local
 * `CollisionAuthoritySystem` has the checksum. A headless probe — two sockets
 * and no renderer — has to ask.
 *
 * The values are map-independent (they fingerprint `mapColliders.json` and
 * the schema version, not the room), so one print serves every run. Printed
 * as JSON on stdout, which is the whole interface.
 *
 * USAGE
 *   node scripts/print-protocol-handshake.mjs
 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const serverDir = path.join(repoRoot, 'server');

// Run the server's own code through its own ts-node, so the numbers are the
// server's numbers and not this script's guess at them.
const helper = `
  const mod = require('./src/collision/MapCollisionData');
  const snap = require('./src/snapshot/SnapshotContract');
  process.stdout.write(JSON.stringify({
    collisionAuthority: mod.getCollisionConfigMetadata(),
    snapshotSchemaVersion: snap.SNAPSHOT_SCHEMA_VERSION,
  }));
`;

const stdout = execFileSync(
  process.execPath,
  [
    path.join(repoRoot, 'node_modules', 'ts-node', 'dist', 'bin.js'),
    '-r', 'tsconfig-paths/register',
    '-e', helper,
  ],
  { cwd: serverDir, encoding: 'utf8' },
);

process.stdout.write(stdout.trim());
