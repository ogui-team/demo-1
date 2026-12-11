// The diagnostics hub's renderInfo surface (S0).
//
// THE POINT: a draw-call- or fill-bound host is diagnosed from `drawCalls` /
// `triangles`, and the hub is the single source of truth both the scorecard and
// the browser export read. If the wiring is removed, the snapshot must say so
// (`available: false`) rather than report zeros that look like a real measurement.
//
// The Engine facade is stubbed so this runs without a booted engine; the real
// `readRuntimeDiagnosticSnapshot` is exercised, not a re-implementation.

import { describe, expect, it, vi } from 'vitest';

const RENDER_INFO = { drawCalls: 123, triangles: 45_678, geometries: 12, textures: 34 };

vi.mock('@engine/4-runtime/runtime/foundation/Engine', () => ({
  getEngineDiagnostics: () => ({ getRenderInfo: () => RENDER_INFO }),
}));

import { readRuntimeDiagnosticSnapshot } from '../../../client/src/4-runtime/diagnostics/hub/hubSnapshot';

describe('hubSnapshot renderInfo', () => {
  it('exposes numeric render counters from the engine diagnostics', () => {
    const snapshot = readRuntimeDiagnosticSnapshot();
    expect(snapshot.renderInfo.available).toBe(true);
    expect(snapshot.renderInfo.drawCalls).toBe(RENDER_INFO.drawCalls);
    expect(snapshot.renderInfo.triangles).toBe(RENDER_INFO.triangles);
    expect(snapshot.renderInfo.geometries).toBe(RENDER_INFO.geometries);
    expect(snapshot.renderInfo.textures).toBe(RENDER_INFO.textures);
  });
});