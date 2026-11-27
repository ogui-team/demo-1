// @vitest-environment happy-dom
//
// Milestone 13 — hierarchical frame profiler + metrics.

import { describe, expect, it } from 'vitest';
import { FrameProfiler } from '@engine/1-kernel/core/public-api';

describe('FrameProfiler', () => {
  it('records nested timers and aggregates metrics', () => {
    const p = new FrameProfiler();
    p.begin('frame');
    p.begin('render');
    p.end('render');
    p.end('frame');
    p.addMetrics({ drawCalls: 10, triangles: 1000 });
    p.addMetrics({ drawCalls: 5 });

    const snap = p.snapshot();
    expect(snap.metrics.drawCalls).toBe(15);
    expect(snap.metrics.triangles).toBe(1000);
    expect(snap.timers['frame.render']).toBeGreaterThanOrEqual(0);
    expect('frame' in snap.timers).toBe(true);
  });

  it('reset clears timers and metrics', () => {
    const p = new FrameProfiler();
    p.begin('a'); p.end('a');
    p.addMetrics({ drawCalls: 3 });
    p.reset();
    const snap = p.snapshot();
    expect(snap.metrics.drawCalls).toBe(0);
    expect(Object.keys(snap.timers).length).toBe(0);
  });
});