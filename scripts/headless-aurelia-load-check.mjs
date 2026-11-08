import { chromium } from 'playwright';

const url = process.env.AURELIA_URL ?? 'http://localhost:3000/?autostart=aurelia_frontier';
const timeoutMs = Number(process.env.TIMEOUT_MS ?? 180000);

const interesting = (text) =>
  text.includes('[AureliaBuild]') ||
  text.includes('3D road meshes skipped') ||
  text.includes('TerrainWorker') ||
  text.includes('Swapped in') ||
  text.includes('Near-spawn terrain') ||
  text.includes('WorldBuild]') ||
  text.includes('PS1 pipeline render failed') ||
  text.includes('RenderBudgetExceededError') ||
  text.includes('Laying the stone paths') ||
  text.includes('Dressing the lowlands') ||
  text.includes('Settling the foundations');

const logs = [];
let ready = false;

const browser = await chromium.launch({
  headless: true,
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--disable-gpu-sandbox',
    '--no-sandbox',
  ],
});
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await context.newPage();

page.on('console', (msg) => {
  const text = `[${msg.type()}] ${msg.text()}`;
  if (interesting(text)) {
    logs.push(text);
    console.log(text);
    if (text.includes('[AureliaBuild] 100% Ready') || text.includes('Near-spawn terrain chunks ready')) {
      // keep going briefly for final lines
    }
  }
  if (text.includes('[AureliaBuild] 100% Ready')) ready = true;
});
page.on('pageerror', (err) => {
  const text = `[pageerror] ${err?.stack || err?.message || String(err)}`;
  logs.push(text);
  console.log(text);
});

console.log(`Opening ${url}`);
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
} catch (e) {
  console.log(`[goto-error] ${e?.message || e}`);
}

const start = Date.now();
while (!ready && Date.now() - start < timeoutMs) {
  await page.waitForTimeout(1000);
  if (Date.now() - start > 30000 && logs.length === 0) {
    // still nothing interesting
  }
}

console.log(`\n--- summary ---`);
console.log(`ready=${ready} elapsedMs=${Date.now() - start} interestingLogs=${logs.length}`);
if (!ready) console.log('Timed out before 100% Ready (headless WebGL/build may be slow).');
await browser.close();
process.exit(ready ? 0 : 2);
