/**
 * SERVER-SIDE ACK PROBE — does the box ack every input it receives?
 *
 * The browser probe measured: client sends 39/s, server ack advances 28/s, the
 * unacked queue climbs to its 120 cap and the prediction replay runs away (the
 * reported symptom, live, on the deployed box: 0.07 m → 87 m planar over 70 s).
 *
 * This removes the browser from the equation entirely. A raw socket joins, then
 * sends PLAYER_INPUT at a fixed 40/s — deliberately FASTER than the client's
 * 20 Hz design and faster than the 39/s the browser managed — while the probe
 * logs both counters from the server's own WORLD_DELTA header:
 *
 *   sent      how many inputs the socket has written
 *   acked     `lastProcessedInput` in the newest frame received
 *
 * If `acked` tracks `sent`, the server is fine and the shortfall is the client
 * reading a stale frame. If `acked` stalls while `sent` climbs, the server drops
 * inputs, and the report's rubber-band is the client replaying a queue that the
 * server never acknowledges.
 *
 * USAGE
 *   node scripts/tmp-box-ack-server.mjs [--seconds 20] [--rate 40] [--url wss://ogui.duckdns.org/]
 */

import { WebSocket } from 'ws'
import { execFileSync } from 'child_process'

const args = process.argv.slice(2)
const valueArg = (name, fallback) => {
  const equals = args.find((arg) => arg.startsWith(`--${name}=`))
  if (equals !== undefined) return equals.slice(name.length + 3)
  const spaced = args.indexOf(`--${name}`)
  return spaced !== -1 && spaced + 1 < args.length ? args[spaced + 1] : fallback
}
const seconds = Number.parseFloat(valueArg('seconds', '20'))
const rate = Number.parseFloat(valueArg('rate', '40'))
const url = valueArg('url', 'wss://ogui.duckdns.org/')

const proto = JSON.parse(execFileSync(process.execPath, ['scripts/print-protocol-handshake.mjs'], { encoding: 'utf8' }))

const ws = new WebSocket(url, { headers: { Origin: 'https://ogui.duckdns.org' } })
let seq = 0
let acked = 0
let gameStartedAt = 0
const samples = []
const roundStates = []

ws.on('open', () => {
  ws.send(JSON.stringify({
    type: 'HOST_GAME',
    name: 'Ack probe',
    settings: { name: 'Ack probe', map: 'aurelia_frontier', mode: 'aurelia_frontier', maxPlayers: 4, roundDurationSec: 0, killLimit: 0, persistent: false, botCount: 0 },
    appearance: {},
    protocol: proto,
  }))
})

ws.on('message', (raw) => {
  let message = null
  try {
    message = JSON.parse(typeof raw === 'string' ? raw : raw.toString())
  } catch {
    return
  }
  if (message?.type === 'JOIN_ACK') {
    ws.send(JSON.stringify({ type: 'ACTION', action: 'LOBBY_READY', data: { ready: true } }))
  }
  if (message?.type === 'GAME_START') gameStartedAt = Date.now()
  if (message?.type === 'ROUND_START') {
    roundStates.push({ at: Date.now(), status: message.round?.status, phase: message.round?.phase, persistent: message.round?.persistent === true })
  }
  if (typeof message?.lastProcessedInput === 'number') acked = message.lastProcessedInput
})

// Send inputs at the requested rate, sampling both counters four times a second.
// `--shape browser` sends the exact frame the browser sends (with `movementIntent`
// and full axes) — the raw socket above proved the server acks a minimal frame,
// so if the browser shape changes the rate, the payload is the difference.
const browserShape = args.includes('--shape') && args[args.indexOf('--shape') + 1] === 'browser'
const interval = setInterval(() => {
  if (!gameStartedAt) return
  seq += 1
  const input = browserShape
    ? { forward: true, backward: false, left: false, right: false, jump: false, sprint: true, crouch: false, movementIntent: { jump: false, crouch: false }, yaw: 0, pitch: 0 }
    : { forward: true, sprint: true, yaw: 0, pitch: 0 }
  ws.send(JSON.stringify({
    type: 'PLAYER_INPUT',
    seq,
    ts: Date.now(),
    input,
  }))
}, 1000 / rate)

const sampler = setInterval(() => {
  samples.push({ at: Date.now(), sent: seq, acked, sinceStart: gameStartedAt ? (Date.now() - gameStartedAt) / 1000 : null })
}, 250)

setTimeout(() => {
  clearInterval(interval)
  clearInterval(sampler)
  ws.close()

  console.log(`rate ${rate}/s for ${seconds}s — the frontier round is persistent, so this is the\nstate the reported join is in\n`)
  console.log(' t(s)   sent   acked   gap   round')
  let last = null
  for (const sample of samples) {
    const t = sample.sinceStart === null ? null : sample.sinceStart.toFixed(1)
    if (last === null) last = sample
    console.log(`${String(t).padStart(5)} ${String(sample.sent).padStart(6)} ${String(sample.acked).padStart(6)} ${String(sample.sent - sample.acked).padStart(4)}   ${roundStates.at(-1)?.status ?? '-'}/${roundStates.at(-1)?.phase ?? '-'}`)
  }
  const first = samples.find((sample) => sample.sent > 0)
  const tail = samples.slice(-8)
  if (first && tail.length > 1) {
    const dtSec = (tail.at(-1).at - first.at) / 1000
    const sentRate = (tail.at(-1).sent - first.sent) / dtSec
    const ackRate = (tail.at(-1).acked - first.acked) / dtSec
    console.log(`\nsent rate ${sentRate.toFixed(1)}/s   ack rate ${ackRate.toFixed(1)}/s   final gap ${tail.at(-1).sent - tail.at(-1).acked}`)
    if (ackRate >= sentRate * 0.95) console.log('VERDICT: the server acks what it receives — the shortfall is on the client side.')
    else console.log('VERDICT: the server does NOT ack what it receives — inputs are dropped server-side.')
  }
  console.log('\nround transitions:')
  for (const entry of roundStates) console.log(`  +${((entry.at - gameStartedAt) / 1000).toFixed(1)}s  ${entry.status}/${entry.phase} persistent=${entry.persistent}`)
  process.exit(0)
}, seconds * 1000)
