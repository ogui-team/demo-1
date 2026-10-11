/**
 * WHY THE BOX'S ACK LAGS THE CLIENT'S SENDS.
 *
 * On the deployed box the join produces the reported symptom in its purest
 * form: the client's unacked-input queue climbs to its 120 cap and the planar
 * correction grows without bound (measured 0.07 m → 87 m over 70 s, vertical 0,
 * `[PERF_WARNING] Physics Desync Detected` on every snapshot). Locally the same
 * code converges (pending stays 1-2).
 *
 * This probe separates the two halves of the loop on the live path:
 *   · the client's SEND counter  (`movementDebugState.lastQueuedInputCommand.seq`)
 *   · the server's ACK counter    (`WORLD_DELTA.lastProcessedInput`)
 *   · the round status            (`ROUND_START.round.status`)
 *   · the pending queue length
 * sampled every 500 ms, so a sender that outruns an acks is visible as a
 * widened gap rather than inferred from a symptom.
 *
 * USAGE
 *   node scripts/tmp-box-ackprobe.mjs [--seconds 30] [--url https://ogui.duckdns.org/]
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
const seconds = Number.parseFloat(valueArg('seconds', '30'))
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
console.log(`ack probe → ${url} for ${seconds}s`)

await page.goto(url, { waitUntil: 'domcontentloaded' })
await page.waitForFunction(() => window.__Engine !== undefined, null, { timeout: 120_000 })
await page.waitForSelector('[data-menu-index]', { timeout: 60_000 })
await page.waitForTimeout(1500)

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
  window.__roundStatus = []
  const runtime = window.__multiplayerRuntime
  runtime.mpClient.on('round_start', (payload) => {
    window.__roundStatus.push({ at: Date.now(), status: payload?.round?.status, phase: payload?.round?.phase, persistent: payload?.round?.persistent === true })
  })
})

const deadline = Date.now() + 240_000
while (Date.now() < deadline) {
  if (consoleLines.some((line) => line.includes('Frontier MP world ready'))) break
  await page.waitForTimeout(1000)
}
console.log('world ready — walking forward')

await page.locator('canvas').first().click({ position: { x: 20, y: 20 } }).catch(() => {})
const samples = []
const started = Date.now()
while (Date.now() - started < seconds * 1000) {
  samples.push(await page.evaluate(() => {
    const net = window.__multiplayerRuntime?.networkSyncSystem
    const client = window.__multiplayerRuntime?.mpClient
    const debug = net?.movementDebugState ?? {}
    const snapshot = client?.getLastAuthoritativeSnapshot?.() ?? null
    return {
      at: Date.now(),
      pending: debug.pendingInputCount ?? null,
      lastQueuedSeq: debug.lastQueuedInputCommand?.seq ?? null,
      lastQueuedAt: debug.lastQueuedInputCommand?.timestamp ?? null,
      lastInputSource: debug.lastInputSource ?? null,
      serverAck: snapshot?.lastProcessedInput ?? null,
      roundStatus: (window.__roundStatus ?? []).at(-1)?.status ?? null,
      fps: window.__Engine?.getGameLoopStats?.()?.fps ?? null,
    }
  }))
  await page.keyboard.down('w')
  await page.waitForTimeout(400)
  await page.keyboard.up('w')
  await page.waitForTimeout(100)
}

const rounds = await page.evaluate(() => window.__roundStatus ?? [])
fs.mkdirSync(artefactDir, { recursive: true })
fs.writeFileSync(path.join(artefactDir, 'box-ackprobe.json'), JSON.stringify({ samples, rounds, consoleLines }, null, 1))

console.log('\nt    pending  queuedSeq  serverAck  round     fps')
for (const sample of samples) {
  console.log(
    `${((sample.at - started) / 1000).toFixed(1).padStart(5)} ${String(sample.pending).padStart(8)} ${String(sample.lastQueuedSeq).padStart(10)} ${String(sample.serverAck).padStart(10)} ${String(sample.roundStatus).padStart(8)} ${String(sample.fps).padStart(5)}`,
  )
}
console.log('\nround messages:')
for (const entry of rounds) console.log(`  ${entry.status}/${entry.phase} persistent=${entry.persistent} at +${((entry.at - started) / 1000).toFixed(1)}s`)

await browser.close()
process.exit(0)
