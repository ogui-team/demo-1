import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const workerPath = join(here, '..', '..', '..', 'client', 'src', 'workers', 'TerrainWorker.ts');

// The worker only uses `self`, typed arrays and transfers. Run its REAL source
// (bundled, so @shared/contracts resolves) under a fake DedicatedWorker global
// and drive it with the exact message protocol the main-thread client uses.
// This measures the worker cost that `buildChunksInRange` awaits on, with no
// browser, and proves a healthy worker answers `ready` and produces all chunks.
async function runWorker() {
  const posted: any[] = [];
  const listeners: Record<string, (event: { data: unknown }) => void> = {};
  const self = {
    addEventListener: (type: string, fn: (event: { data: unknown }) => void) => {
      listeners[type] = fn;
    },
    postMessage: (msg: unknown) => { posted.push(msg); },
    close: () => {},
  };
  const { outputFiles } = await build({
    entryPoints: [workerPath],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'neutral',
    target: 'es2020',
  });
  const context = {
    self,
    console,
    setTimeout,
    clearTimeout,
    Math,
    Number,
    Float32Array,
    Uint32Array,
    Uint16Array,
    Int32Array,
    Array,
    Object,
    Map,
    Infinity,
    Error,
    JSON,
  };
  const run = new Function(...Object.keys(context), outputFiles[0].text);
  run(...Object.values(context));
  return {
    send: (msg: unknown) => { const fn = listeners.message; if (fn) fn({ data: msg }); },
    posted,
  };
}

describe('TerrainWorker near-spawn chunk cost (real worker source)', () => {
  it('signals ready on init and builds the 7x7 near-spawn range within the build budget', async () => {
    const { send, posted } = await runWorker();
    send({ type: 'init', seed: 0xa17e11a, worldHalf: 4900, worldSize: 9800, terrainSegments: 512, terrainChunks: 16, seaLevel: 0 });
    expect(posted.some((m) => m.type === 'ready')).toBe(true);

    posted.length = 0;
    const t0 = performance.now();
    for (let dz = -3; dz <= 3; dz += 1) {
      for (let dx = -3; dx <= 3; dx += 1) send({ type: 'buildChunk', chunkX: dx + 8, chunkZ: dz + 8 });
    }
    const ms = performance.now() - t0;

    const chunks = posted.filter((m) => m.type === 'chunkReady');
    expect(chunks.length).toBe(49);
    for (const c of chunks) {
      expect(c.positions.length).toBe(33 * 33 * 3);
      expect(c.indices.length).toBe(32 * 32 * 6);
      expect(c.uvs.length).toBe(33 * 33 * 2);
      expect(c.colors.length).toBe(33 * 33 * 3);
    }
    // A healthy worker must not approach the 90s init / 120s near-chunk window.
    // eslint-disable-next-line no-console
    console.log(`[bench] 49 near-spawn chunks built in ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(15_000);
  }, 120_000);
});