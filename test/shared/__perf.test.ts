import { it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { getAureliaSurfaceHeight } from '../../packages/shared-contracts/src/spatial/aurelia-terrain';

it('bench', () => {
  const out: string[] = [];
  const N = 100000;
  // warm
  for (let i = 0; i < 1000; i++) getAureliaSurfaceHeight(i * 7, i * 3);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < N; i++) {
    getAureliaSurfaceHeight((i * 37) % 10000 - 5000, (i * 61) % 10000 - 5000);
  }
  const t1 = process.hrtime.bigint();
  const ms = Number(t1 - t0) / 1e6;
  out.push(`getAureliaSurfaceHeight: ${(ms / N * 1000).toFixed(3)} us/call`);
  out.push(`100k calls: ${ms.toFixed(1)} ms`);
  appendFileSync('perf.txt', out.join('\n') + '\n');
});
