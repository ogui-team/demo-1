/**
 * ROOM KEEPER for the frontier join probe.
 *
 * Hosts ONE persistent `aurelia_frontier` room and readies up, so the room is
 * already `in_game` when the browser client presses PLAY ONLINE — the exact
 * state a real shared world is in when a second player walks in (the reported
 * symptom is a LATE join). Then it idles, forwarding no input, so the world is
 * quiet apart from the pack AI.
 *
 * Why a headless socket instead of a second browser: the browser is the thing
 * under measurement and two Chromium instances under SwiftShader make both
 * slow enough to confound the measurement.
 *
 * USAGE
 *   node scripts/tmp-frontier-room.mjs ws://127.0.0.1:8081/
 */

import { WebSocket } from 'ws';
import { execFileSync } from 'child_process';

const url = process.argv[2] ?? 'ws://127.0.0.1:8081/';

const proto = JSON.parse(
  execFileSync(process.execPath, ['scripts/print-protocol-handshake.mjs'], { encoding: 'utf8' }),
);

const ws = new WebSocket(url);
ws.on('error', (error) => {
  console.error('[room] socket error', error.message);
  process.exit(1);
});

const seen = new Map();
ws.on('message', (raw) => {
  if (raw instanceof ArrayBuffer) return;
  let m = null;
  try {
    m = JSON.parse(raw.toString());
  } catch {
    return;
  }
  const key = m?.type ?? '?';
  seen.set(key, (seen.get(key) ?? 0) + 1);
  if (key === 'JOIN_ACK') {
    console.log('[room] JOIN_ACK roomId=%s playerId=%s', m.roomId, m.playerId);
    console.log('[room] LOBBY_READY');
    ws.send(JSON.stringify({ type: 'ACTION', action: 'LOBBY_READY', data: { ready: true } }));
  }
  if (key === 'GAME_START') {
    console.log('[room] GAME_START late=%s sessionId=%s', m.late === true, m.sessionId ?? null);
  }
});

const send = (payload) => ws.send(JSON.stringify(payload));

ws.on('open', () => {
  send({
    type: 'HOST_GAME',
    name: 'Aurelia Frontier',
    settings: {
      name: 'Aurelia Frontier',
      map: 'aurelia_frontier',
      mode: 'aurelia_frontier',
      maxPlayers: 32,
      roundDurationSec: 0,
      killLimit: 0,
      persistent: true,
      botCount: 0,
    },
    appearance: {},
    protocol: proto,
  });
  console.log('[room] hosting persistent aurelia_frontier on %s', url);
});

// Heartbeat so an idle socket is never reaped, and a liveness line for the log.
const beat = setInterval(() => {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'PING', ts: Date.now() }));
  }
}, 5000);

process.on('SIGINT', () => {
  clearInterval(beat);
  ws.close();
  process.exit(0);
});

// Report what is on the wire every 30 s so a stalled world is visible.
setInterval(() => {
  console.log('[room] wire:', JSON.stringify(Object.fromEntries(seen)));
}, 30_000).unref();
