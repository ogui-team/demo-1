/**
 * Measures what the server actually does with a joining player's position on
 * the shared frontier room: does it hold the spawn, or does it follow input?
 *
 * The reported symptom is a 19–48 m planar correction with vertical 0, i.e. the
 * client and server agree on Y and disagree on XZ. This distinguishes the two
 * candidate causes without guessing:
 *
 *   - if the server's XZ stays pinned at spawn while the client walks, the
 *     client never adopted the spawn and the correction is pure prediction
 *     divergence;
 *   - if the server's XZ moves WITH the input, the disagreement is in where
 *     each side thinks the player is standing, and the spawn is fine.
 */

import { WebSocket } from 'ws';
import { execFileSync } from 'child_process';

const proto = JSON.parse(execFileSync(process.execPath, ['scripts/print-protocol-handshake.mjs'], { encoding: 'utf8' }));
const url = process.argv[2] ?? 'wss://ogui.duckdns.org/';
const durationMs = Number(process.argv[3] ?? '6000');

const ws = new WebSocket(url);
await new Promise((resolve, reject) => {
  ws.on('open', resolve);
  ws.on('error', reject);
});
let roomId = null;
let gameStarted = false;
const localByTick = new Map();
let myPlayerId = null;

ws.on('message', (raw) => {
  if (raw instanceof ArrayBuffer) return;
  const m = JSON.parse(raw.toString());
  if (m.type === 'JOIN_ACK') { roomId = m.roomId; myPlayerId = m.playerId; }
  if (m.type === 'GAME_START') gameStarted = true;
  if (m.type === 'WORLD_DELTA' && Array.isArray(m.entities)) {
    const me = m.entities.find((e) => e.type === 'player' && (m.localPlayerId ? e.id === m.localPlayerId : false));
    if (me?.position) localByTick.set(m.tick, me.position);
  }
});

function send(p) { ws.send(JSON.stringify(p)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(cond, what) {
  for (let i = 0; i < 80; i++) { if (cond()) return true; await sleep(250); }
  throw new Error('timeout waiting for ' + what);
}

send({
  type: 'HOST_GAME',
  name: 'spawn-probe',
  settings: { name: 'spawn-probe', map: 'aurelia_frontier', mode: 'aurelia_frontier', maxPlayers: 1, persistent: false, botCount: 0 },
  appearance: {},
  protocol: proto,
});

await wait(() => roomId !== null, 'JOIN_ACK');
send({ type: 'ACTION', action: 'LOBBY_READY', data: { ready: true } });
await wait(() => gameStarted, 'GAME_START');
await sleep(1500);

const before = [...localByTick.entries()].slice(-1)[0];
console.log('playerId:', myPlayerId);
console.log('server position at rest:', JSON.stringify(before?.[1]));

// Now send forward input and watch whether the server follows.
const inputStart = Date.now();
while (Date.now() - inputStart < durationMs) {
  send({ type: 'PLAYER_INPUT', seq: Math.floor((Date.now() - inputStart) / 50), ts: Date.now(), input: { forward: 1, back: 0, left: 0, right: 0, jump: 0, crouch: 0, sprint: 0 } });
  await sleep(50);
}
await sleep(500);

const samples = [...localByTick.entries()];
const first = samples[0];
const last = samples[samples.length - 1];
console.log('samples:', samples.length);
console.log('first tick position:', JSON.stringify(first?.[1]));
console.log('last  tick position:', JSON.stringify(last?.[1]));
if (first && last) {
  const dx = last[1].x - first[1].x;
  const dz = last[1].z - first[1].z;
  console.log('server-side XZ travel while input=forward:', Math.hypot(dx, dz).toFixed(2), 'm');
}
console.log('VERDICT:', last && first && Math.hypot(last[1].x - first[1].x, last[1].z - first[1].z) > 0.5
  ? 'SERVER FOLLOWS INPUT — spawn is fine, the divergence is client-side prediction'
  : 'SERVER HOLDS SPAWN — input is not reaching movement, or the player is collider-locked');
ws.close();
process.exit(0);
