/**
 * Measure the WORLD_DELTA bandwidth the client actually receives, for the
 * three switches the snapshot audit is waiting on:
 *
 *   SNAPSHOT_ENTITY_DELTA=1   Punkt 25 — sparse `{ id, position }` records
 *                              for unchanged entities instead of full clones.
 *   SNAPSHOT_BINARY=1         Punkt 6  — the shared-contracts binary codec.
 *   (FRONTIER_PACK_AOI=1      Punkt 7  — per-player pack filtering; that one
 *                              already has `scripts/measure-pack-aoi.mjs` and
 *                              is sampled from `/status`, not from the wire.)
 *
 * WHY THE WIRE AND NOT `/status`
 * ------------------------------
 * `/status` reports the server's own byte counters. For a claim about what a
 * CLIENT pays for, the client's received bytes are the truth: a server-side
 * counter cannot see what a proxy dropped, and the binary path's honesty (a
 * frame that falls back to JSON must be counted as the JSON it actually is)
 * is only observable on the receiving end. So this opens two real sockets.
 *
 * WHAT IT DOES
 * ------------
 *   1. Two ws clients, no browser: a guest handshake needs neither an Origin
 *      (an absent one is allowed) nor a token (the server mints a guest id).
 *   2. Client A HOST_GAMEs a persistent `aurelia_frontier` world; client B
 *      joins the same room; both ready up; the session starts.
 *   3. Both drive PLAYER_INPUT at 20 Hz for the measurement window while this
 *      counts every WORLD_DELTA / FULL_SYNC_DATA frame and its bytes.
 *      Binary frames are measured as their ArrayBuffer length; text frames as
 *      their UTF-8 length. A frame that FALLS BACK to JSON counts as JSON,
 *      because that is what arrived.
 *   4. It samples `/status` for the session's own tickRate and frontier
 *      telemetry, and prints one JSON object so runs can be diffed.
 *
 * THE GUEST-ID COLLISION, AND WHY ONE STARTED CLIENT IS ENOUGH
 * -----------------------------------------------------------
 * Two headless sockets from one machine resolve to the SAME server-side
 * player id (the guest id is IP-derived), so the second join replaces the
 * first in every playerId-keyed map — see the same trap documented on the
 * client at `MultiplayerClient.ts` ("two fresh clients booting the same build
 * produced IDENTICAL ids, so a join overwrote the host in every
 * playerId-keyed map"). Real browsers are distinguished by their sign-in
 * token; a probe is not. The consequence for this measurement is contained:
 * the room ends up with ONE effective player, and only that client receives
 * GAME_START and WORLD_DELTA frames. Since the quantity under measurement is
 * the bytes ONE client receives per second, a single started client answers
 * the question the audit asks. The second socket's zero-frame row is printed
 * rather than hidden, and the per-player frontier-pack view comes from
 * `/status` (where `frontierPackAoi` divides by the tracked player count),
 * not from these two sockets.
 *
 * USAGE
 *   node scripts/measure-snapshot-bandwidth.mjs --seconds 30
 *   node scripts/measure-snapshot-bandwidth.mjs --seconds 30 > run1.json
 *   # restart the server with different flags, run again, diff the two
 */

import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WebSocket } from 'ws';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: process.env.KILO_WS_URL ?? 'ws://127.0.0.1:3001/' },
    statusUrl: { type: 'string', default: process.env.KILO_STATUS_URL ?? 'http://127.0.0.1:3001/status' },
    seconds: { type: 'string', default: '30' },
    clients: { type: 'string', default: '2' },
    inputHz: { type: 'string', default: '20' },
    map: { type: 'string', default: 'aurelia_frontier' },
    // Names the SERVER's flag configuration for the report. The flags live in
    // the server process, and this probe is a different process — reporting
    // this script's own `process.env` would be reporting the wrong process.
    label: { type: 'string', default: 'unlabeled' },
  },
});

const WS_URL = values.url;
const STATUS_URL = values.statusUrl;
const DURATION_MS = Number(values.seconds) * 1000;
const CLIENT_COUNT = Math.max(1, Number(values.clients));
const INPUT_HZ = Number(values.inputHz);
const MAP = values.map;
const CONNECT_TIMEOUT_MS = 20_000;

if (!Number.isFinite(DURATION_MS) || DURATION_MS <= 0) {
  console.error(`--seconds must be a positive number, got ${values.seconds}`);
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The protocol envelope the server demands (`validateClientProtocol`).
 *
 * A browser client carries it because it built the map before hosting; a
 * headless probe asks the server's own code for it — see
 * `scripts/print-protocol-handshake.mjs`. The values are map-independent, so
 * one read serves the whole run.
 */
function readProtocolHandshake() {
  const helper = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'print-protocol-handshake.mjs',
  );
  const stdout = execFileSync(process.execPath, [helper], { encoding: 'utf8' });
  return JSON.parse(stdout);
}

const PROTOCOL = readProtocolHandshake();

function tally(map, type, bytes) {
  const entry = map.get(type) ?? { frames: 0, bytes: 0 };
  entry.frames += 1;
  entry.bytes += bytes;
  map.set(type, entry);
}

function byteLength(frame) {
  if (typeof frame === 'string') return Buffer.byteLength(frame, 'utf8');
  if (frame instanceof ArrayBuffer) return frame.byteLength;
  if (ArrayBuffer.isView(frame)) return frame.byteLength;
  return 0;
}

/** Entity count from a binary frame's fixed header (offset 12, uint16 LE). */
function binaryEntityCount(frame) {
  if (!(frame instanceof ArrayBuffer) || frame.byteLength < 18) return null;
  return new DataView(frame).getUint16(12, true);
}

function entityCountOf(frame) {
  if (frame instanceof ArrayBuffer) return binaryEntityCount(frame);
  try {
    const parsed = JSON.parse(frame);
    return Array.isArray(parsed?.entities) ? parsed.entities.length : null;
  } catch {
    return null;
  }
}

function connectClient(label) {
  const ws = new WebSocket(WS_URL);
  ws.binaryType = 'arraybuffer';
  const state = {
    label,
    ws,
    playerId: null,
    roomId: null,
    frames: { WORLD_DELTA: 0, FULL_SYNC_DATA: 0, OTHER: 0 },
    bytes: { WORLD_DELTA: 0, FULL_SYNC_DATA: 0 },
    // Per-type frame + byte counts, so the frontier's real payload channel
    // (FRONTIER_PACK_SNAPSHOT, where the 340 mobs travel — WORLD_DELTA itself
    // carries only the local player) is visible rather than hidden inside
    // OTHER.
    perType: new Map(),
    binaryFrames: { WORLD_DELTA: 0 },
    entitySamples: [],
    gameStarted: false,
    firstDeltaAt: null,
    lastDeltaAt: null,
  };
  ws.on('message', (raw) => {
    let type = null;
    if (raw instanceof ArrayBuffer) {
      // A binary frame is only ever a WORLD_DELTA (the magic pins it).
      type = 'WORLD_DELTA';
      state.frames.WORLD_DELTA += 1;
      state.binaryFrames.WORLD_DELTA += 1;
      state.bytes.WORLD_DELTA += byteLength(raw);
    } else {
      let parsed = null;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        parsed = null;
      }
      type = parsed?.type ?? 'unparseable';
      tally(state.perType, type, byteLength(raw));
      if (type === 'JOIN_ACK') {
        state.roomId = parsed?.roomId ?? null;
        state.playerId = parsed?.playerId ?? null;
      } else if (type === 'WORLD_DELTA') {
        state.frames.WORLD_DELTA += 1;
        state.bytes.WORLD_DELTA += byteLength(raw);
      } else if (type === 'FULL_SYNC_DATA') {
        state.frames.FULL_SYNC_DATA += 1;
        state.bytes.FULL_SYNC_DATA += byteLength(raw);
      } else if (type === 'GAME_START') {
        state.gameStarted = true;
      } else {
        state.frames.OTHER += 1;
      }
    }
    if (type === 'WORLD_DELTA') {
      const count = entityCountOf(raw);
      if (count !== null) state.entitySamples.push(count);
      const now = Date.now();
      if (state.firstDeltaAt === null) state.firstDeltaAt = now;
      state.lastDeltaAt = now;
    }
  });
  return state;
}

function send(state, payload) {
  state.ws.send(JSON.stringify(payload));
}

function waitFor(condition, what, timeoutMs = CONNECT_TIMEOUT_MS) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (condition()) return resolve();
      if (Date.now() - started > timeoutMs) {
        return reject(new Error(`timed out after ${timeoutMs}ms waiting for ${what}`));
      }
      setTimeout(poll, 50);
    };
    poll();
  });
}

async function sampleStatus() {
  try {
    const response = await fetch(STATUS_URL);
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function summarise(state, elapsedSeconds) {
  const entitySamples = state.entitySamples;
  const avgEntities = entitySamples.length > 0
    ? entitySamples.reduce((sum, value) => sum + value, 0) / entitySamples.length
    : null;
  // Every channel this client received, biggest first. A binary run's
  // `WORLD_DELTA` entry counts the frames that actually arrived as text (the
  // completeness guard's fallbacks) alongside the binary ones, because the
  // bytes are the bytes.
  const channels = [...state.perType.entries()]
    .map(([type, entry]) => ({
      type,
      frames: entry.frames,
      bytes: entry.bytes,
      bytesPerSecond: elapsedSeconds > 0 ? Number((entry.bytes / elapsedSeconds).toFixed(1)) : null,
    }))
    .sort((left, right) => right.bytes - left.bytes);
  return {
    label: state.label,
    worldDeltaFrames: state.frames.WORLD_DELTA,
    binaryWorldDeltaFrames: state.binaryFrames.WORLD_DELTA,
    fullSyncFrames: state.frames.FULL_SYNC_DATA,
    fullSyncBytes: state.bytes.FULL_SYNC_DATA,
    worldDeltaBytes: state.bytes.WORLD_DELTA,
    bytesPerSecond: elapsedSeconds > 0
      ? Number(((state.bytes.WORLD_DELTA + state.bytes.FULL_SYNC_DATA) / elapsedSeconds).toFixed(1))
      : null,
    deltaBytesPerSecond: elapsedSeconds > 0
      ? Number((state.bytes.WORLD_DELTA / elapsedSeconds).toFixed(1))
      : null,
    avgEntitiesPerDelta: avgEntities === null ? null : Number(avgEntities.toFixed(2)),
    maxEntitiesPerDelta: entitySamples.length > 0 ? Math.max(...entitySamples) : null,
    totalReceivedBytesPerSecond: elapsedSeconds > 0
      ? Number(([...state.perType.values()].reduce((sum, entry) => sum + entry.bytes, 0) / elapsedSeconds).toFixed(1))
      : null,
    channels: channels.slice(0, 6),
  };
}

async function main() {
  const clients = Array.from({ length: CLIENT_COUNT }, (_, index) => connectClient(`client_${index + 1}`));
  const [host, ...joiners] = clients;

  await waitFor(() => host.ws.readyState === WebSocket.OPEN, 'host socket open');
  send(host, {
    type: 'HOST_GAME',
    name: 'measure-host',
    settings: {
      name: 'measure-room',
      map: MAP,
      mode: MAP,
      maxPlayers: CLIENT_COUNT,
      // A persistent world: no round clock, no kill limit, no teardown — the
      // shape a frontier session actually runs in.
      persistent: true,
      botCount: 0,
    },
    appearance: {},
    protocol: PROTOCOL,
  });
  await waitFor(() => host.roomId !== null, 'host JOIN_ACK');

  for (const joiner of joiners) {
    await waitFor(() => joiner.ws.readyState === WebSocket.OPEN, 'joiner socket open');
    send(joiner, {
      type: 'PLAYER_JOIN',
      name: `measure-${joiner.label}`,
      roomId: host.roomId,
      appearance: {},
      protocol: PROTOCOL,
    });
    await waitFor(() => joiner.roomId !== null, 'joiner JOIN_ACK');
  }

  for (const client of clients) {
    send(client, { type: 'ACTION', action: 'LOBBY_READY', data: { ready: true } });
  }
  // ANY client, not every: with the guest-id collision above, the room ends
  // up with one effective player and only that client is ever sent GAME_START.
  await waitFor(() => clients.some((client) => client.gameStarted), 'GAME_START', 60_000);
  // Give the first FULL_SYNC_DATA a moment to land before the window opens.
  await sleep(1500);

  const windowStarted = Date.now();
  const inputInterval = setInterval(() => {
    for (const client of clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      send(client, {
        type: 'PLAYER_INPUT',
        seq: client.frames.WORLD_DELTA,
        ts: Date.now(),
        input: {},
      });
    }
  }, Math.round(1000 / INPUT_HZ));

  await sleep(DURATION_MS);
  clearInterval(inputInterval);

  const windowMs = Date.now() - windowStarted;
  const elapsedSeconds = windowMs / 1000;
  const statusAfter = await sampleStatus();

  const sessions = statusAfter?.sessionDiagnostics ?? [];
  const session = sessions.find((entry) => entry?.frontierPack) ?? sessions[0] ?? null;

  const report = {
    at: new Date().toISOString(),
    label: values.label,
    wsUrl: WS_URL,
    map: MAP,
    clients: CLIENT_COUNT,
    windowSeconds: Number(elapsedSeconds.toFixed(2)),
    inputHz: INPUT_HZ,
    flags: {
      snapshotEntityDelta: process.env.SNAPSHOT_ENTITY_DELTA ?? null,
      snapshotBinary: process.env.SNAPSHOT_BINARY ?? null,
      frontierPackAoi: process.env.FRONTIER_PACK_AOI ?? null,
      caveat: 'this probe\'s own environment, NOT the server\'s — use --label to name the server run',
    },
    server: session
      ? {
        tickRate: session.tickRate ?? null,
        frontierPackSenderBytesPerSecond: session.frontierPackSender?.bytesPerSecond ?? null,
        frontierPackSenderSent: session.frontierPackSender?.sent ?? null,
        frontierPackMobCount: session.frontierPack?.mobCount ?? null,
        frontierPackActiveMobs: session.frontierPack?.activeMobs ?? null,
        frontierPackOccupancy: session.frontierPack?.occupancyRatio ?? null,
        serverVisibilityBlocked: session.serverVisibility?.blocked ?? null,
      }
      : null,
    clientsBeforeFullSync: clients.map((client) => ({
      label: client.label,
      fullSyncFrames: client.frames.FULL_SYNC_DATA,
      fullSyncBytes: client.bytes.FULL_SYNC_DATA,
    })),
    startedClients: clients.filter((client) => client.gameStarted).length,
    measurement: clients.map((client) => summarise(client, elapsedSeconds)),
    caveat: 'One started client is expected: two headless sockets share the IP-derived guest id, so the second join replaces the first server-side (documented at scripts/measure-snapshot-bandwidth.mjs). The bytes/second below are what ONE client received, which is the quantity under measurement.',
    note: 'bytesPerSecond covers WORLD_DELTA + FULL_SYNC_DATA; deltaBytesPerSecond is WORLD_DELTA alone. A binary run shows binaryWorldDeltaFrames < worldDeltaFrames when the completeness guard fell back to JSON for some frames — that is the honesty of the path, not a bug.',
  };

  for (const client of clients) client.ws.close();
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(`measure-snapshot-bandwidth: ${error.message}`);
  process.exit(1);
});
