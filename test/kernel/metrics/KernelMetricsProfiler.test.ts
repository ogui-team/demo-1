import { describe, expect, it } from 'vitest';
import { KernelMetricsProfiler, kernelMetricsProfiler } from '@engine/1-kernel/metrics/KernelMetricsProfiler';

describe('KernelMetricsProfiler', () => {
  it('begin/end records duration', () => {
    let now = 0;
    const p = new KernelMetricsProfiler({ timeSource: () => now });
    const token = p.begin('tick');
    now += 0.05; // 50 ms
    p.end(token);
    const m = p.snapshot().find((s) => s.name === 'tick')!;
    expect(m.count).toBe(1);
    expect(m.max).toBeCloseTo(50, 4);
    expect(m.min).toBeCloseTo(50, 4);
  });

  it('record() tracks sum/min/max/mean/median/p95', () => {
    const p = new KernelMetricsProfiler();
    for (const v of [1, 2, 3, 4, 5]) p.record('ops', v);
    const m = p.snapshot().find((s) => s.name === 'ops')!;
    expect(m.count).toBe(5);
    expect(m.sum).toBe(15);
    expect(m.min).toBe(1);
    expect(m.max).toBe(5);
    expect(m.mean).toBe(3);
    expect(m.median).toBe(3);
    expect(m.p95).toBe(5);
    expect(m.stdDev).toBeCloseTo(Math.sqrt(2), 4);
  });

  it('rolling window drops oldest values', () => {
    const p = new KernelMetricsProfiler({ windowSize: 3 });
    p.record('x', 1);
    p.record('x', 2);
    p.record('x', 3);
    p.record('x', 4); // drops 1
    const m = p.snapshot().find((s) => s.name === 'x')!;
    expect(m.count).toBe(3);
    expect(m.min).toBe(2);
    expect(m.max).toBe(4);
    expect(m.mean).toBe(3);
  });

  it('frameBegin/frameEnd records tick time and alloc rate', () => {
    let now = 0;
    const p = new KernelMetricsProfiler({ timeSource: () => now });
    p.frameBegin();
    now += 0.01; // 10 ms tick
    const stats = p.frameEnd(1024); // 1024 bytes allocated
    expect(stats.frame).toBe(0);
    expect(stats.tickTimeMs).toBeCloseTo(10, 4);
    expect(stats.allocBytes).toBe(1024);
    const tick = p.snapshot().find((s) => s.name === 'frame.tick_time_ms')!;
    expect(tick.count).toBe(1);
    expect(tick.max).toBeCloseTo(10, 4);
  });

  it('frameSnapshot returns frame history', () => {
    let now = 0;
    const p = new KernelMetricsProfiler({ timeSource: () => now });
    p.frameBegin();
    now += 0.01;
    p.frameEnd(100);
    p.frameBegin();
    now += 0.02;
    p.frameEnd(200);
    const hist = p.frameSnapshot();
    expect(hist).toHaveLength(2);
    expect(hist[0].tickTimeMs).toBeCloseTo(10, 4);
    expect(hist[1].tickTimeMs).toBeCloseTo(20, 4);
  });

  it('snapshot sorted by name', () => {
    const p = new KernelMetricsProfiler();
    p.record('zzz', 1);
    p.record('aaa', 2);
    p.record('mmm', 3);
    const names = p.snapshot().map((s) => s.name);
    expect(names).toEqual(['aaa', 'mmm', 'zzz']);
  });

  it('reset clears all metrics and frame state', () => {
    const p = new KernelMetricsProfiler();
    p.record('x', 5);
    p.frameBegin();
    p.frameEnd(10);
    p.reset();
    expect(p.metricCount).toBe(0);
    expect(p.frame).toBe(0);
    expect(p.frameSnapshot()).toHaveLength(0);
  });

  it('abandonStaleSpans removes never-ended spans', () => {
    let now = 0;
    const p = new KernelMetricsProfiler({ timeSource: () => now });
    p.begin('stale');
    now += 100;
    const dropped = p.abandonStaleSpans(1); // 100 sec > 1 sec
    expect(dropped).toBe(1);
    // no metric recorded for abandoned span
    expect(p.snapshot()).toHaveLength(0);
  });

  it('singleton kernelMetricsProfiler is an instance', () => {
    expect(kernelMetricsProfiler).toBeInstanceOf(KernelMetricsProfiler);
  });
});
