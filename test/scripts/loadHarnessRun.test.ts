import { describe, expect, it } from 'vitest';

import { run } from './loadHarnessApi';

/**
 * THE TICK OBSERVATION
 * ====================
 *
 * The harness measures the server's tick CADENCE from the wire: the gap between
 * consecutive frames, divided by the number of server ticks between them.
 *
 * THE TRAP THIS SUITE EXISTS FOR
 * ------------------------------
 * The world carries more than one stream, and more than one of them carries the
 * server's tick: `TICK_SYNC` is the server's tick clock (one per tick) and
 * `WORLD_DELTA` carries the same tick on the snapshot stream. Timing the gaps of
 * both together measures the INTERLEAVING of two streams, not the tick rate: the
 * first version of this harness reported a 10 ms p50 and a 100 Hz "tick rate" on a
 * 60 Hz server, because the frames of two different streams were interleaved in one
 * sequence.
 *
 * And the other half: the gap between two CLIENTS' frames says nothing at all. Each
 * client is timed on its own.
 */
describe('load harness tick observation', () => {
  const frame = (at: number, tick: number | null, type = 'TICK_SYNC') => ({ at, tick, type });

  describe('observeTickPeriod', () => {
    it('measures the gap between consecutive frames of ONE stream', () => {
      const frames = [frame(0, 1), frame(16, 2), frame(33, 3), frame(50, 4)];
      const observation = run.observeTickPeriod(frames, 'TICK_SYNC');
      expect(observation.periods).toEqual([16, 17, 17]);
      expect(observation.framesUsed).toBe(4);
    });

    it('divides the gap by the tick delta when the server skipped ticks', () => {
      // Two ticks passed but only one frame arrived: 40 ms of wall clock for two
      // ticks is a 20 ms period, not a 40 ms one.
      const frames = [frame(0, 1), frame(40, 3)];
      const observation = run.observeTickPeriod(frames, 'TICK_SYNC');
      expect(observation.periods).toEqual([20]);
    });

    it('does NOT mix two streams into one measurement', () => {
      const frames = [
        frame(0, 1, 'TICK_SYNC'),
        frame(5, 1, 'WORLD_DELTA'),
        frame(16, 2, 'TICK_SYNC'),
        frame(21, 2, 'WORLD_DELTA'),
      ];
      const tickSync = run.observeTickPeriod(frames, 'TICK_SYNC');
      const worldDelta = run.observeTickPeriod(frames, 'WORLD_DELTA');
      expect(tickSync.periods).toEqual([16]);
      expect(worldDelta.periods).toEqual([16]);
      // The interleaved sequence would have reported a 5 ms gap, which is neither.
      expect(tickSync.periods).not.toContain(5);
    });

    it('reports nothing measured when no frame carried a tick', () => {
      const observation = run.observeTickPeriod([frame(0, null), frame(16, null)], 'TICK_SYNC');
      expect(observation.periods).toEqual([]);
      expect(observation.rateHz).toBeNull();
      expect(observation.source).toContain('not observed');
    });

    it('reports the rate as the inverse of the MEDIAN period', () => {
      const frames = [frame(0, 1), frame(10, 2), frame(20, 3), frame(30, 4)];
      const observation = run.observeTickPeriod(frames, 'TICK_SYNC');
      expect(observation.rateHz).toBe(100);
    });
  });

  describe('observeTickStreams', () => {
    it('finds every stream that carries a tick and measures them separately', () => {
      const frames = [
        frame(0, 1, 'TICK_SYNC'),
        frame(16, 2, 'TICK_SYNC'),
        frame(30, 2, 'WORLD_DELTA'),
        frame(60, 3, 'WORLD_DELTA'),
      ];
      const streams = run.observeTickStreams(frames);
      const types = streams.map((stream) => stream.type).sort();
      expect(types).toEqual(['TICK_SYNC', 'WORLD_DELTA']);
      for (const stream of streams) {
        expect(stream.periods).toHaveLength(1);
      }
    });

    it('does not report a stream that carries no tick at all', () => {
      const streams = run.observeTickStreams([frame(0, null, 'FRONTIER_PACK_SNAPSHOT')]);
      expect(streams).toHaveLength(0);
    });
  });
});
