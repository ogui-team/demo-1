/**
 * Debug probe for the public join path: log EVERY frame, in order, no filtering.
 * The smoke test's `JOIN_ACK`-then-host ordering was wrong (see its comment);
 * this one dumps the wire so the next thing the server says is visible.
 */
import { WebSocket } from 'ws'
import { execFileSync } from 'child_process'

const proto = JSON.parse(execFileSync(process.execPath, ['scripts/print-protocol-handshake.mjs'], { encoding: 'utf8' }))

const ws = new WebSocket('wss://ogui.duckdns.org/', { headers: { Origin: 'https://ogui.duckdns.org' } })
const seen = []
ws.on('open', () => {
  console.log('OPEN')
  ws.send(JSON.stringify({
    type: 'HOST_GAME',
    name: 'Wire dump',
    settings: { name: 'Wire dump', map: 'aurelia_frontier', mode: 'aurelia_frontier', maxPlayers: 4, roundDurationSec: 0, killLimit: 0, persistent: false, botCount: 0 },
    appearance: {},
    protocol: proto,
  }))
})
ws.on('unexpected-response', (request, response) => console.log('REJECTED', response.statusCode))
ws.on('error', (error) => console.log('ERROR', error.message))
ws.on('message', (raw) => {
  let message = null
  try {
    message = JSON.parse(typeof raw === 'string' ? raw : raw.toString())
  } catch {
    console.log('BINARY frame', raw.length ?? raw.byteLength, 'bytes')
    return
  }
  seen.push(message?.type)
  console.log('MSG', message?.type, JSON.stringify(message).slice(0, 260))
  if (message?.type === 'JOIN_ACK') {
    console.log('  → LOBBY_READY')
    ws.send(JSON.stringify({ type: 'ACTION', action: 'LOBBY_READY', data: { ready: true } }))
  }
})
setTimeout(() => {
  const counts = {}
  for (const type of seen) counts[type] = (counts[type] ?? 0) + 1
  console.log('20s summary:', JSON.stringify(counts))
  ws.close()
  process.exit(0)
}, 20_000)
