import { describe, expect, it } from 'vitest';

import { serverMetrics } from './loadHarnessApi';

/**
 * THE PROMETHEUS SCRAPER
 * ======================
 *
 * The server's `/metrics` route belongs to another worker on another branch, so the
 * harness scrapes it IF IT EXISTS and measures what it can measure itself if it does
 * not. The dangerous failure for a scraper is not "the route is missing" — that is
 * easy to report — it is "the route answered and the scraper read nothing out of it
 * and reported zero".
 *
 * So the shape rules are:
 *
 *   · the body is parsed into a METRIC COUNT, and a body that parses to zero metrics
 *     is reported as an EMPTY body rather than as "no tick metric";
 *   · a candidate is found by NAME, and the names it considered are reported so a
 *     reader can see the exclusion (a tick COUNTER is not a tick DURATION);
 *   · the three Prometheus shapes — summary, histogram, gauge — are told apart, and
 *     a gauge is NEVER presented as a percentile.
 */
describe('load harness server metrics', () => {
  describe('parsePrometheusText', () => {
    it('reads a metric with no labels', () => {
      const samples = serverMetrics.parsePrometheusText('game_tick_total 42\n');
      expect(samples.get('game_tick_total')?.[0].value).toBe(42);
    });

    it('reads a metric with labels', () => {
      const samples = serverMetrics.parsePrometheusText('game_tick_duration_ms{quantile="0.5"} 4.2\n');
      const sample = samples.get('game_tick_duration_ms')?.[0];
      expect(sample?.value).toBe(4.2);
      expect(sample?.labels.quantile).toBe('0.5');
    });

    it('skips the HELP and TYPE comment lines', () => {
      const samples = serverMetrics.parsePrometheusText([
        '# HELP game_tick_total Ticks processed.',
        '# TYPE game_tick_total counter',
        'game_tick_total 7',
      ].join('\n'));
      expect(samples.size).toBe(1);
      expect(samples.get('game_tick_total')?.[0].value).toBe(7);
    });

    it('returns an EMPTY map for an empty body', () => {
      expect(serverMetrics.parsePrometheusText('').size).toBe(0);
      expect(serverMetrics.parsePrometheusText('   \n  \n').size).toBe(0);
    });
  });

  describe('findTickDurationMetrics', () => {
    it('finds a tick duration and REPORTS how many metrics the body carried', () => {
      const samples = serverMetrics.parsePrometheusText([
        'game_tick_total 100',
        'game_tick_duration_ms{quantile="0.5"} 4.2',
        'process_resident_memory_bytes 1234',
      ].join('\n'));
      const found = serverMetrics.findTickDurationMetrics(samples);
      expect(found.totalMetricNames).toBe(3);
      expect(found.candidates.map((candidate) => candidate.name)).toEqual(['game_tick_duration_ms']);
    });

    it('does NOT treat a tick COUNTER as a duration, and says which names it considered', () => {
      const samples = serverMetrics.parsePrometheusText('game_tick_total 100\n');
      const found = serverMetrics.findTickDurationMetrics(samples);
      expect(found.candidates).toHaveLength(0);
      expect(found.considered).toContain('game_tick_total');
    });

    it('reports zero candidates for an empty body rather than guessing', () => {
      const found = serverMetrics.findTickDurationMetrics(new Map());
      expect(found.candidates).toHaveLength(0);
      expect(found.totalMetricNames).toBe(0);
    });
  });

  describe('readTickDuration', () => {
    it('reads a summary\'s quantiles', () => {
      const samples = serverMetrics.parsePrometheusText([
        'game_tick_duration_ms{quantile="0.5"} 4.2',
        'game_tick_duration_ms{quantile="0.95"} 9.1',
        'game_tick_duration_ms{quantile="1"} 21.0',
      ].join('\n'));
      const found = serverMetrics.findTickDurationMetrics(samples);
      const duration = serverMetrics.readTickDuration(found.candidates);
      expect(duration.shape).toBe('summary');
      expect(duration.p50).toBe(4.2);
      expect(duration.p95).toBe(9.1);
      expect(duration.max).toBe(21);
    });

    it('reads a histogram\'s buckets and does NOT invent a maximum', () => {
      const samples = serverMetrics.parsePrometheusText([
        'game_tick_duration_ms_bucket{le="1"} 0',
        'game_tick_duration_ms_bucket{le="5"} 60',
        'game_tick_duration_ms_bucket{le="10"} 95',
        'game_tick_duration_ms_bucket{le="+Inf"} 100',
      ].join('\n'));
      const found = serverMetrics.findTickDurationMetrics(samples);
      const duration = serverMetrics.readTickDuration(found.candidates);
      expect(duration.shape).toBe('histogram');
      expect(duration.p50).toBe(5);
      expect(duration.p95).toBe(10);
      // A histogram publishes no maximum. Reporting the largest bucket edge as `max`
      // would be a bound presented as an observation.
      expect(duration.max).toBeNull();
    });

    it('reads a bare gauge as a SINGLE value and never as a percentile', () => {
      const samples = serverMetrics.parsePrometheusText('game_tick_duration_ms 4.2\n');
      const found = serverMetrics.findTickDurationMetrics(samples);
      const duration = serverMetrics.readTickDuration(found.candidates);
      expect(duration.shape).toBe('gauge');
      expect(duration.p50).toBeNull();
      expect(duration.p95).toBeNull();
      expect(duration.max).toBe(4.2);
      expect(duration.note).toContain('not knowable');
    });

    it('reports nothing measured when there is no candidate at all', () => {
      const duration = serverMetrics.readTickDuration([]);
      expect(duration.p50).toBeNull();
      expect(duration.p95).toBeNull();
      expect(duration.max).toBeNull();
      expect(duration.note).toContain('no metric');
    });
  });

  describe('quantileFromBuckets', () => {
    it('reads the bucket edge the quantile falls into', () => {
      const buckets = [
        { le: 1, value: 0 },
        { le: 5, value: 50 },
        { le: 10, value: 100 },
      ];
      expect(serverMetrics.quantileFromBuckets(buckets, 0.5)).toBe(5);
      expect(serverMetrics.quantileFromBuckets(buckets, 0.95)).toBe(10);
    });

    it('returns null for buckets that hold nothing', () => {
      expect(serverMetrics.quantileFromBuckets([{ le: 1, value: 0 }], 0.5)).toBeNull();
      expect(serverMetrics.quantileFromBuckets([], 0.5)).toBeNull();
    });
  });
});
