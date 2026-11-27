// @vitest-environment happy-dom
//
// Milestone 7 (spline) + 10 (sequencer).

import { describe, expect, it } from 'vitest';
import { bezier, catmullRom, sampleSpline } from '@engine/1-kernel/core/public-api';
import { evaluateTrack } from '@engine/1-kernel/core/public-api';

describe('Spline', () => {
  it('catmull-rom passes through its inner control points at t=0 and t=1', () => {
    const p0 = { x: 0, y: 0, z: 0 }, p1 = { x: 1, y: 0, z: 0 }, p2 = { x: 2, y: 0, z: 0 }, p3 = { x: 3, y: 0, z: 0 };
    expect(catmullRom(p0, p1, p2, p3, 0).x).toBeCloseTo(1, 5);
    expect(catmullRom(p0, p1, p2, p3, 1).x).toBeCloseTo(2, 5);
  });

  it('bezier endpoints are the first/last control points', () => {
    const b0 = { x: 0, y: 0, z: 0 }, b1 = { x: 1, y: 1, z: 0 }, b2 = { x: 2, y: 1, z: 0 }, b3 = { x: 3, y: 0, z: 0 };
    expect(bezier(b0, b1, b2, b3, 0).x).toBeCloseTo(0, 5);
    expect(bezier(b0, b1, b2, b3, 1).x).toBeCloseTo(3, 5);
  });

  it('samples a multi-point spline within its bounds', () => {
    const pts = [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }];
    expect(sampleSpline(pts, 0).x).toBeCloseTo(0, 5);
    expect(sampleSpline(pts, 1).x).toBeCloseTo(10, 5);
    expect(sampleSpline(pts, 0.5).x).toBeCloseTo(5, 5);
  });
});

describe('Sequencer', () => {
  it('evaluates linear, step and smooth tracks', () => {
    const linear = { id: 'a', keys: [{ time: 0, value: 0 }, { time: 1, value: 10 }] };
    expect(evaluateTrack(linear, 0.5)).toBeCloseTo(5, 5);

    const step = { id: 'b', keys: [{ time: 0, value: 0, interpolation: 'step' as const }, { time: 1, value: 10 }] };
    expect(evaluateTrack(step, 0.5)).toBe(0);

    const smooth = { id: 'c', keys: [{ time: 0, value: 0, interpolation: 'smooth' as const }, { time: 1, value: 10 }] };
    expect(evaluateTrack(smooth, 0.5)).toBeCloseTo(5, 5);
  });

  it('clamps before the first and after the last key', () => {
    const track = { id: 'd', keys: [{ time: 1, value: 5 }, { time: 2, value: 9 }] };
    expect(evaluateTrack(track, 0)).toBe(5);
    expect(evaluateTrack(track, 99)).toBe(9);
  });
});