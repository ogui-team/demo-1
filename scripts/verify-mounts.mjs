/**
 * Mount smoke test — does a summon actually come back online?
 *
 * WHY THIS SCRIPT EXISTS
 * -----------------------
 * The mount feature was "done" on both halves and dead in multiplayer: the
 * client posted flat `{ variantId, x, y, z }` while the server read a nested
 * `data.position`, so every summon was refused at the guard and the client
 * waited forever for a `MOUNT_STATE`. Nothing in the test suite could see it,
 * because each half was correct against its own expectation.
 *
 * This exercises the REAL wire: one socket, the real handshake, the real
 * session, the real command. If a summon round-trips to MOUNT_STATE, the fix
 * is live end to end. It is the difference between "the server has a
 * summonMount method" and "pressing Z on a live server produces a mount".
 *
 * USAGE
 *   node scripts/verify-mounts.mjs --url ws://127.0.0.1:3999/
 * Exits non-zero if the round trip fails, so it can gate a deploy.
 */

import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: process.env.KILO_WS_URL ?? 'ws://127.0.0.1:8080/' },
    timeoutMs: { type: 'string', default: '25000' },
  },
});

const WS_URL = values.url;
const TIMEOUT_MS = Number(values.timeoutMs);
const here = path.dirname(fileURLToPath(import.meta.url));

/** The protocol envelope the server demands at join. From its own code. */
function readProtocolHandshake() {
  const helper = path.join(here, 'print-protocol-handshake.mjs');
  return JSON.parse(execFileSync(process.execPath, [helper], { encoding: 'utf8' }));
}

const PROTOCOL = readProtocolHandshake();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const seen = [];
let roomId = null;
let gameStarted = false;
let mountState = null;
let mountDismissed = false;

async function waitFor(condition, what) {
  const started = Date.now();
  for (;;) {
    if (condition()) return;
    if (Date.now() - started > TIMEOUT_MS) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

const ws = new WebSocket(WS_URL);
ws.binaryType = 'arraybuffer';

ws.on('message', (raw) => {
  if (raw instanceof ArrayBuffer) return seen.push(`binary ${raw.byteLength}B`);
  let msg;
  try {
    msg = JSON.parse(raw.toString());
  } catch {
    return seen.push('unparseable');
  }
  seen.push(msg.type);
  if (msg.type === 'JOIN_ACK') roomId = msg.roomId;
  if (msg.type === 'GAME_START') gameStarted = true;
  // The client's own listener shape (MultiplayerClient.ts 'MOUNT_STATE').
  if (msg.type === 'MOUNT_STATE') mountState = msg.mount ?? msg;
  if (msg.type === 'MOUNT_DISMISSED') mountDismissed = true;
});

const send = (payload) => ws.send(JSON.stringify(payload));

await new Promise((resolve, reject) => {
  ws.on('open', resolve);
  ws.on('error', reject);
});

send({
  type: 'HOST_GAME',
  name: 'mount-verify',
  settings: {
    name: 'mount-verify',
    map: 'aurelia_frontier',
    mode: 'aurelia_frontier',
    maxPlayers: 1,
    // NON-PERSISTENT, deliberately. A persistent room outlives the client,
    // so a smoke run used to leave a 340-mob frontier world ticking at 60 Hz
    // forever — two of them showed up in the operator's lobby as rooms nobody
    // had created. A non-persistent session ends with its last player.
    persistent: false,
    botCount: 0,
  },
  appearance: {},
  protocol: PROTOCOL,
});

await waitFor(() => roomId !== null, 'JOIN_ACK');
send({ type: 'ACTION', action: 'LOBBY_READY', data: { ready: true } });
await waitFor(() => gameStarted, 'GAME_START');
await sleep(1500);

// ── The round trip under test ───────────────────────────────────────────────
send({
  type: 'GAMEPLAY_COMMAND',
  command: 'mount_summon',
  data: { variantId: 'frontier-strider', x: 0, y: 1, z: 0 },
});
try {
  await waitFor(() => mountState !== null, 'MOUNT_STATE');
} catch (error) {
  const types = seen.filter((type) => type !== 'binary 1B').slice(-12);
  console.error(`FAIL: no MOUNT_STATE. Last frames: ${types.join(', ')}`);
  console.error(error.message);
  process.exit(1);
}
console.log(`summon round-tripped: mount=${mountState.variantId ?? mountState.instanceId ?? '?'}`);

send({ type: 'GAMEPLAY_COMMAND', command: 'mount_dismiss', data: {} });
await waitFor(() => mountDismissed, 'MOUNT_DISMISSED');
console.log('dismiss round-tripped');

console.log('MOUNT SMOKE: PASS');
ws.close();
process.exit(0);
