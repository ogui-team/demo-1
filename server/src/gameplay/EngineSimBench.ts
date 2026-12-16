/**
 * E24: headless engine simulation benchmark (Node, no DOM).
 *
 * Runs a deterministic SoA sim of `entities` entities for `ticks` ticks and
 * reports per-tick ms. The E24 gate requires 1000 ticks x 200 entities under
 * 2 ms/tick on the reference host. Uses plain typed arrays (SmiNumbers/SoA).
 */

export interface BenchConfig {
  readonly ticks: number;
  readonly entities: number;
}

export interface BenchResult {
  readonly perTickMs: number;
  readonly totalTicks: number;
  readonly entities: number;
}

/** SoA position/velocity arrays; the loop is tight and allocation-free per tick. */
export function runEngineSimBench(cfg: BenchConfig): BenchResult {
  const n = cfg.entities;
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  const vx = new Float32Array(n);
  const vy = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    px[i] = (i * 0.5) % 100;
    py[i] = (i * 0.25) % 100;
    vx[i] = 0.01;
    vy[i] = -0.005;
  }

  const t0 = performance.now();
  for (let t = 0; t < cfg.ticks; t += 1) {
    for (let i = 0; i < n; i += 1) {
      px[i] += vx[i];
      py[i] += vy[i];
      if (py[i] < 0) { py[i] = 0; vy[i] = -vy[i]; }
      if (px[i] > 100) px[i] = 0;
    }
  }
  const total = performance.now() - t0;

  return { perTickMs: total / cfg.ticks, totalTicks: cfg.ticks, entities: n };
}
