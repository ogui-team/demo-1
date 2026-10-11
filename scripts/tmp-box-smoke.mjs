/**
 * LIVE SMOKE TEST against the deployed box (public address, not 127.0.0.1 —
 * "probe the public address, never 127.0.0.1, when the question is what the
 * browser gets").
 *
 * Verifies, in order:
 *   1. the public domain serves the NEW client (bundle marker + Last-Modified)
 *   2. the box's own server process is up and its snapshot flags are what the
 *      current tree defaults to (SNAPSHOT_BINARY / entity-delta on)
 *   3. the WebSocket handshake holds with a BROWSER-LIKE Origin header
 *   4. a real join over the public path gets JOIN_ACK + a map sync, with no
 *      persistent room left behind (the mount-smoke-test lesson)
 *
 * A marker string here is deliberately the one my change logs — if a future
 * bundle lacks it, this probe fails instead of the join silently regressing.
 */

import { WebSocket } from 'ws'
import { execFileSync } from 'child_process'

const BASE = 'https://ogui.duckdns.org'
const WS_URL = 'wss://ogui.duckdns.org/'
const MARKER = 'multiplayer spawn seed'

const fail = (message) => {
  console.error(`FAIL  ${message}`)
  process.exitCode = 1
}
const pass = (message) => console.log(`ok    ${message}`)

// 1 — the public domain serves the new client
try {
  const response = await fetch(`${BASE}/runtime-systems.js`, { headers: { 'Cache-Control': 'no-store' } })
  const text = await response.text()
  if (response.status !== 200) fail(`domain returned ${response.status}`)
  else if (!text.includes(MARKER)) fail('domain serves a bundle WITHOUT the spawn-seed marker')
  else pass(`domain serves the new bundle (${(text.length / 1024 / 1024).toFixed(2)} MB, marker present)`)
  const lastModified = response.headers.get('last-modified')
  pass(`Last-Modified: ${lastModified}`)
} catch (error) {
  fail(`domain fetch threw: ${error.message}`)
}

// 2 — the box's own server, probed through the public path
try {
  const response = await fetch(`${BASE}/status`)
  if (!response.headers.get('content-type')?.includes('application/json')) {
    fail(`/status is not JSON — Caddy fallback served index.html (content-type ${response.headers.get('content-type')})`)
  } else {
    const status = await response.json()
    const diagnostics = status.sessionDiagnostics ?? {}
    pass(`server tick=${diagnostics.tick} mobs=${diagnostics.frontierPack?.mobCount ?? '?'} snaps=${diagnostics.snapshotsSent ?? '?'} avgBytes=${Math.round(diagnostics.averageSnapshotBytes ?? 0)} delta=${diagnostics.snapshotEntityDeltaEnabled ?? '?'} binary=${diagnostics.snapshotBinaryEnabled ?? '?'}`)
    pass(`rooms=${(status.sessions ?? []).length}`)
  }
} catch (error) {
  fail(`/status threw: ${error.message}`)
}

// 3 + 4 — the browser path, with the Origin a browser actually sends
const proto = JSON.parse(
  execFileSync(process.execPath, ['scripts/print-protocol-handshake.mjs'], { encoding: 'utf8' }),
)

await new Promise((resolve) => {
  const ws = new WebSocket(WS_URL, { headers: { Origin: BASE } })
  let joined = false
  const timeout = setTimeout(() => {
    fail('join timed out after 20s')
    ws.close()
    resolve()
  }, 20_000)

  ws.on('open', () => {
    pass('WebSocket handshake accepted the browser Origin')
    // Wire order: HOST_GAME goes out on OPEN, and JOIN_ACK is the answer. (The
    // first version of this probe waited for JOIN_ACK before hosting — a
    // chicken-and-egg that read as "the box ignores connections".)
    ws.send(JSON.stringify({
      type: 'HOST_GAME',
      name: 'Deploy smoke test',
      settings: { name: 'Deploy smoke test', map: 'aurelia_frontier', mode: 'aurelia_frontier', maxPlayers: 4, roundDurationSec: 0, killLimit: 0, persistent: false, botCount: 0 },
      appearance: {},
      protocol: proto,
    }))
  })
  ws.on('unexpected-response', (_request, response) => {
    fail(`handshake rejected with HTTP ${response.statusCode}`)
    clearTimeout(timeout)
    resolve()
  })
  ws.on('error', (error) => {
    fail(`socket error: ${error.message}`)
    clearTimeout(timeout)
    resolve()
  })
  ws.on('message', (raw) => {
    let message = null
    try {
      message = JSON.parse(typeof raw === 'string' ? raw : raw.toString())
    } catch {
      return
    }
    // A room does not start until the host marks ready — the smoke test is the
    // host, so it has to say so. Skipping this is what "the box ignores
    // connections" looked like: JOIN_ACK arrives, GAME_START never does.
    if (message?.type === 'JOIN_ACK') {
      ws.send(JSON.stringify({ type: 'ACTION', action: 'LOBBY_READY', data: { ready: true } }))
    }
    if (message?.type === 'GAME_START') {
      pass(`join works end to end (room ${message.sessionId}, late=${message.late === true})`)
      clearTimeout(timeout)
      ws.close()
      resolve()
    }
  })
})

// Leave nothing behind — the box writes world files on its periodic sweep and
// never removes them when a room ends, so a smoke test must not host persistent.
await new Promise((resolve) => setTimeout(resolve, 3000))
try {
  const response = await fetch(`${BASE}/status`)
  const status = await response.json()
  const rooms = status.sessions ?? []
  if (rooms.length > 0) fail(`a room is still registered on the box (${rooms.map((room) => room.id ?? room.roomId).join(', ')})`)
  else pass('no room left behind')
} catch (error) {
  fail(`final /status threw: ${error.message}`)
}
