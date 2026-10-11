/**
 * LAG PROBE — after the replay-base fix, the box reports
 *
 *   [PERF_WARNING] Physics Desync Detected {
 *     correctionDistance: 1.5951917989047402,   ← the RESIDUAL (post-replay)
 *     backlogBeforeReplay: 1.3968249459041484,  ← the distance to the server (pre-replay)
 *   }
 *
 * residual > backlog ⟹ the re-simulated position is FURTHER from the client
 * than the server is, which (the replay only ever moves forward) means the
 * SERVER IS AHEAD OF THE CLIENT by ~1.4 m. The player reports it as "still
 * laggy when walking around" — the character trails where the server has it.
 *
 * This probe records, per snapshot and per second of walking: the client's
 * position, the server's position, the sign of the gap, the pending-input
 * count, and the armed error — so a permanent lag is distinguishable from a
 * transient catch-up, and the sign is stated rather than inferred from a
 * magnitude.
 *
 * USAGE
 *   node scripts/tmp-box-lagprobe.mjs [--seconds 40] [--url https://ogui.duckdns.org/]
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const artefactDir = path.resolve(__dirname, '..', '.artifacts')

const args = process.argv.slice(2)
const valueArg = (name, fallback) => {
  const equals = args.find((arg) => arg.startsWith(`--${name}=`))
  if (equals !== undefined) return equals.slice(name.length + 3)
  const spaced = args.indexOf(`--${name}`)
  return spaced !== -1 && spaced + 1 < args.length ? args[spaced + 1] : fallback
}
const seconds = Number.parseFloat(valueArg('seconds', '40'))
const baseUrl = valueArg('url', 'https://ogui.duckdns.org/')
const serverWs = valueArg('server', 'wss://ogui.duckdns.org/')

const { chromium } = await import('playwright')
const consoleLines = []

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
})
const context = await browser.newContext({ viewport: { width: 480, height: 360 } })
const page = await context.newPage()
page.on('console', (message) => consoleLines.push(`[${message.type()}] ${message.text()}`))

const url = `${baseUrl}?serverWsUrl=${encodeURIComponent(serverWs)}&serverHttpUrl=${encodeURIComponent(serverWs.replace(/^ws/, 'http').replace(/\/$/, ''))}`
console.log(`lag probe → ${url} for ${seconds}s`)

await page.goto(url, { waitUntil: 'domcontentloaded' })
await page.waitForFunction(() => window.__Engine !== undefined, null, { timeout: 120_000 })
await page.waitForSelector('[data-menu-index]', { timeout: 60_000 })
await page.waitForTimeout(1500)

// Keyboard, not clicks — the auth HUD overlay can intercept pointer events.
const enter = async () => {
  await page.locator('canvas').first().click({ position: { x: 20, y: 20 } }).catch(() => {})
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1500)
}
await enter()
await enter()
await enter()

await page.waitForFunction(
  () => {
    const runtime = window.__multiplayerRuntime
    const client = runtime && runtime.mpClient
    return !!client && client.connected === true && !!client.playerId
  },
  null,
  { timeout: 240_000, polling: 500 },
)
console.log('joined')

await page.evaluate(() => {
  const runtime = window.__multiplayerRuntime
  window.__probe = { snapshots: [], corrections: [] }
  runtime.mpClient.on('authoritative_snapshot', (payload) => {
    // Delta records carry {id, position} — the local player is found by id.
    const playerId = runtime.mpClient.playerId
    const player = payload?.entities?.find((entity) => entity.id === playerId) ?? null
    window.__probe.snapshots.push({
      at: Date.now(),
      tick: payload?.tick ?? null,
      ack: payload?.lastProcessedInput ?? null,
      server: player?.position ? { ...player.position } : null,
    })
    if (window.__probe.snapshots.length > 4000) window.__probe.snapshots.shift()
  })
})

const deadline = Date.now() + 240_000
while (Date.now() < deadline) {
  if (consoleLines.some((line) => line.includes('Frontier MP world ready'))) break
  await page.waitForTimeout(1000)
}
console.log('world ready — walking forward in bursts')

await page.locator('canvas').first().click({ position: { x: 20, y: 20 } }).catch(() => {})
const samples = []
const started = Date.now()
while (Date.now() - started < seconds * 1000) {
  samples.push(await page.evaluate(() => {
    const net = window.__multiplayerRuntime?.networkSyncSystem
    const runtime = window.__multiplayerRuntime
    const transform = net?.getLocalPlayerTransform?.() ?? null
    const runtimeState = net?.movementState?.get(net?.localPlayerId ?? '')
    const snapshots = window.__probe?.snapshots ?? []
    const lastWithPlayer = [...snapshots].reverse().find((entry) => entry.server) ?? null
    return {
      at: Date.now(),
      client: transform ? { ...transform.position } : null,
      server: lastWithPlayer?.server ?? null,
      serverTick: lastWithPlayer?.tick ?? null,
      pending: runtimeState?.pendingInputCount ?? null,
      error: runtimeState?.positionError ? { ...runtimeState.positionError } : null,
      decayRemaining: runtimeState?.positionErrorDecayRemaining ?? null,
      lastCorrectionDistance: runtimeState?.lastCorrectionDistance ?? null,
      sustained: runtimeState?.sustainedHighDriftFrames ?? null,
    }
  }))
  await page.keyboard.down('w')
  await page.waitForTimeout(2000)
  await page.keyboard.up('w')
  await page.waitForTimeout(1500)
}

const snapshots = await page.evaluate(() => window.__probe?.snapshots ?? [])
fs.mkdirSync(artefactDir, { recursive: true })
fs.writeFileSync(path.join(artefactDir, 'box-lagprobe.json'), JSON.stringify({ samples, snapshots, consoleLines }, null, 1))

console.log('\n t(s)   client(x,z)        server(x,z)        signedGap   pend  err| |  resid  streak')
for (const sample of samples) {
  if (!sample.client || !sample.server) {
    console.log(`  (no data) pending=${sample.pending} error=${JSON.stringify(sample.error)}`)
    continue
  }
  const dx = sample.server.x - sample.client.x
  const dz = sample.server.z - sample.client.z
  const gap = Math.hypot(dx, dz)
  const err = sample.error ? Math.hypot(sample.error.x, sample.error.z) : 0
  console.log(
    `${((sample.at - started) / 1000).toFixed(1).padStart(5)}  (${sample.client.x.toFixed(2)},${sample.client.z.toFixed(2)})`.padEnd(24)
    + ` (${sample.server.x.toFixed(2)},${sample.server.z.toFixed(2)})`.padEnd(20)
    + ` ${(gap >= 0 ? '+' : '-')}${gap.toFixed(3)}`.padEnd(12)
    + ` ${String(sample.pending).padStart(4)} ${err.toFixed(3).padStart(7)}  ${String(sample.lastCorrectionDistance).padStart(6)} ${String(sample.sustained).padStart(5)}`,
  )
}

// The server's forward travel vs the client's, over the window: a permanent lag
// shows up as the server's distance growing faster than the client's.
const first = samples.find((sample) => sample.client && sample.server)
const last = samples.filter((sample) => sample.client && sample.server).at(-1)
if (first && last) {
  const clientTravel = Math.hypot(last.client.x - first.client.x, last.client.z - first.client.z)
  const serverTravel = Math.hypot(last.server.x - first.server.x, last.server.z - first.server.z)
  const gapStart = Math.hypot(first.server.x - first.client.x, first.server.z - first.client.z)
  const gapEnd = Math.hypot(last.server.x - last.client.x, last.server.z - last.client.z)
  console.log(`\nclient travelled ${clientTravel.toFixed(2)} m, server ${serverTravel.toFixed(2)} m`)
  console.log(`gap at start ${gapStart.toFixed(3)} m, at end ${gapEnd.toFixed(3)} m (positive = server ahead)`)
}

await browser.close()
process.exit(0)
