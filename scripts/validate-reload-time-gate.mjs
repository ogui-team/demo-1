import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

function parseArgs(argv) {
  const options = {
    url: 'http://localhost:3000/',
    mode: 'dev',
    reloadCount: 5,
    settleMs: 350,
    thresholdMs: undefined,
    output: 'tmp/reload-time-gate-report.json',
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--url' && next) {
      options.url = next;
      i++;
    } else if (arg === '--mode' && next) {
      options.mode = next;
      i++;
    } else if (arg === '--reloads' && next) {
      options.reloadCount = Number(next);
      i++;
    } else if (arg === '--settle-ms' && next) {
      options.settleMs = Number(next);
      i++;
    } else if (arg === '--threshold-ms' && next) {
      options.thresholdMs = Number(next);
      i++;
    } else if (arg === '--output' && next) {
      options.output = next;
      i++;
    }
  }

  // Default thresholds from the plan: 4000ms dev / 8000ms prod.
  if (options.thresholdMs === undefined) {
    options.thresholdMs = options.mode === 'prod' ? 8000 : 4000;
  }

  return options;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

async function run() {
  const options = parseArgs(process.argv);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await page.goto(options.url, { waitUntil: 'networkidle', timeout: 120000 });

    // Establish the start marker for the first measured reload.
    await page.evaluate(() => {
      sessionStorage.setItem('__reloadStartMs', String(Date.now()));
    });

    const samples = [];

    for (let i = 0; i < options.reloadCount; i++) {
      await page.reload({ waitUntil: 'networkidle', timeout: 120000 });

      await page.waitForFunction(
        () => typeof window.__flythroughProbe !== 'undefined',
        null,
        { timeout: 120000 },
      );

      await new Promise((resolve) => setTimeout(resolve, options.settleMs));

      const elapsed = await page.evaluate(() => {
        const start = Number(sessionStorage.getItem('__reloadStartMs'));
        const now = Date.now();
        sessionStorage.setItem('__reloadStartMs', String(now));
        return Number.isFinite(start) ? now - start : null;
      });

      if (elapsed !== null) {
        samples.push(elapsed);
      }
    }

    const med = median(samples);
    const gatePassed = med <= options.thresholdMs;

    const report = {
      gatePassed,
      mode: options.mode,
      thresholdMs: options.thresholdMs,
      medianMs: med,
      minMs: Math.min(...samples),
      maxMs: Math.max(...samples),
      reloads: options.reloadCount,
      samples,
      url: options.url,
    };

    const outputPath = resolve(options.output);
    const outputDir = outputPath.replace(/[/\\][^/\\]+$/, '');
    if (outputDir) {
      mkdirSync(outputDir, { recursive: true });
    }
    writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    console.log('[validate-reload-time-gate] Report written:', outputPath);
    console.log('[validate-reload-time-gate] Median reload time:', med.toFixed(0), 'ms');
    console.log('[validate-reload-time-gate] Threshold:', options.thresholdMs, 'ms');
    console.log('[validate-reload-time-gate] Gate passed:', gatePassed);

    process.exit(gatePassed ? 0 : 1);
  } finally {
    await page.close();
    await context.close();
    await browser.close();
  }
}

run().catch((error) => {
  console.error('[validate-reload-time-gate] Failed:', error);
  process.exit(1);
});
