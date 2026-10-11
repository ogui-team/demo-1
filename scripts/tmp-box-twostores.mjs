/**
 * TWO POSITION STORES — does the reconciliation correct the one the camera follows?
 *
 * The user's report after the replay-base fix:
 *
 *   [PERF_WARNING] Physics Desync Detected {
 *     correctionDistance: 1.595,              ← the RESIDUAL (post-replay)
 *     backlogBeforeReplay: 1.397,             ← the distance to the server
 *   }
 *   "still laggy when walking around"
 *
 * residual > backlog ⟹ the server is AHEAD of the client by ~1.4 m. The
 * correction is armed to pull the client FORWARD, and it is 20 snapshots a
 * second — so a residual that persists means the correction is not reaching the
 * position the player actually sees.
 *
 * There are two writers of "where the local player is":
 *   · the ENTITY (`EntityManager`), which the reconciliation corrects;
 *   · the KERNEL buffer (`DODKernelBridge.getPlayerHandle(...).position`),
 *     which `KernelMovementIntegration` integrates and which
 *     `PlayerPossessionService.syncKernelPlayerPosition` writes.
 *
 * This probe reads BOTH, plus the server's position, once per second while the
 * player walks. A permanent entity↔kernel gap is the answer: the reconciliation
 * is correct about a store nothing renders.
 *
 * USAGE
 *   node scripts/tmp-box-twostores.mjs [--seconds 30] [--url https://ogui.duckdns.org/]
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
console.log(`two-stores probe → ${url} for ${seconds}s`)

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
  const runtime = window.__multiplayerRuntime
  window.__probeSnapshots = []
  runtime.mpClient.on('authoritative_snapshot', (payload) => {
    const playerId = runtime.mpClient.playerId
    const player = payload?.entities?.find((entity) => entity.id === playerId) ?? null
    if (player?.position) {
      window.__probeSnapshots.push({ at: Date.now(), server: { ...player.position } })
      if (window.__probeSnapshots.length > 2000) window.__probeSnapshots.shift()
    }
  })
})

const deadline = Date.now() + 240_000
while (Date.now() < deadline) {
  if (consoleLines.some((line) => line.includes('Frontier MP world ready'))) break
  await page.waitForTimeout(1000)
}
console.log('world ready — walking')

await page.locator('canvas').first().click({ position: { x: 20, y: 20 } }).catch(() => {})
const samples = []
const started = Date.now()
while (Date.now() - started < seconds * 1000) {
  samples.push(await page.evaluate(() => {
    const runtime = window.__multiplayerRuntime
    const net = runtime?.networkSyncSystem
    const world = runtime?.worldRuntime
    const out = { at: Date.now(), entity: null, kernel: null, mesh: null, server: null, runtimePlayerId: null }
    const transform = net?.getLocalPlayerTransform?.() ?? null
    if (transform) out.entity = { ...transform.position }
    // The runtime player id the kernel is keyed on.
    const runtimePlayerId = world?.getActiveRuntimePlayerId?.() ?? null
    out.runtimePlayerId = runtimePlayerId
    const bridge = world?.getKernelBridge?.() ?? null
    const handle = bridge && runtimePlayerId ? bridge.getPlayerHandle?.(runtimePlayerId) : null
    if (handle) {
      const position = handle.position ?? handle.getPosition?.() ?? null
      if (position) out.kernel = { x: position.x, y: position.y, z: position.z }
      else if (typeof handle === 'number') out.kernelHandle = handle
    }
    const snapshots = window.__probeSnapshots ?? []
    const last = snapshots[snapshots.length - 1] ?? null
    if (last) out.server = { ...last.server }
    // The camera follows one of them; report which object it is attached to.
    const camera = window.__Engine?.getCamera?.() ?? null
    if (camera) out.cameraPosition = { x: camera.position.x, y: camera.position.y, z: camera.position.z }
    return out
  }))
  await page.keyboard.down('w')
  await page.waitForTimeout(1000)
  await page.keyboard.up('w')
  await page.waitForTimeout(400)
}

fs.mkdirSync(artefactDir, { recursive: true })
fs.writeFileSync(path.join(artefactDir, 'box-twostores.json'), JSON.stringify({ samples, consoleLines }, null, 1))

console.log('\n t(s)  entity(x,z)          kernel(x,z)          server(x,z)          ent-ker   ent-serv')
for (const sample of samples) {
  const format = (value) => (value ? `(${value.x.toFixed(2)},${value.z.toFixed(2)})` : '(none)')
  const ent = sample.entity
  const ker = sample.kernel
  const srv = sample.server
  const dk = ent && ker ? Math.hypot(ent.x - ker.x, ent.z - ker.z) : null
  const ds = ent && srv ? Math.hypot(ent.x - srv.x, ent.z - srv.z) : null
  console.log(
    `${((sample.at - started) / 1000).toFixed(1).padStart(5)} ${format(ent).padEnd(22)} ${format(ker).padEnd(22)} ${format(srv).padEnd(22)}`
    + ` ${dk === null ? '  ?' : dk.toFixed(3)}  ${ds === null ? '  ?' : ds.toFixed(3)}`,
  )
}

const withKernel = samples.filter((sample) => sample.entity && sample.kernel)
if (withKernel.length > 1) {
  const first = withKernel[0]
  const last = withKernel.at(-1)
  const gapStart = Math.hypot(first.entity.x - first.kernel.x, first.entity.z - first.kernel.z)
  const gapEnd = Math.hypot(last.entity.x - last.kernel.x, last.entity.z - last.kernel.z)
  console.log(`\nentity↔kernel gap: start ${gapStart.toFixed(3)} m, end ${gapEnd.toFixed(3)} m`)
}
void artefactDir

await browser.close()
process.exit(0)
