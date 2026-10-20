import { describe, expect, it } from 'vitest';

import { stats } from './loadHarnessApi';

/**
 * THE STATISTICS THE CAPACITY NUMBERS WILL BE READ FROM
 * =====================================================
 *
 * Every percentile this harness publishes is a NUMBER THAT GOES INTO A CAPACITY
 * DOCUMENT, and the wave's rule is that a measurement of the machine is not a
 * measurement of the code. So the properties that make a number trustworthy are
 * properties of these functions, and they are pinned here.
 *
 * The one that matters most: EVERY PERCENTILE IS AN OBSERVED SAMPLE. The linear-
 * interpolation method (R-7) can report a value that nothing observed, and a
 * capacity document that says "p95 = 4.3 ms" reads as "4.3 ms happened".
 */
describe('load harness statistics', () => {
  describe('percentile', () => {
    it('reports an OBSERVED sample, never an interpolation between two', () => {
      const samples = [10, 20, 30, 40];
      const p95 = stats.percentile(samples, 95);
      expect(samples).toContain(p95);
    });

    it('returns the largest sample at p100 and the smallest at p0', () => {
      expect(stats.percentile([5, 1, 9, 3], 100)).toBe(9);
      expect(stats.percentile([5, 1, 9, 3], 0)).toBe(1);
    });

    it('returns the LOWER middle value for an even sample count', () => {
      // The mean of the two middle values (20) would be a number nothing observed.
      expect(stats.percentile([10, 20, 30, 40], 50)).toBe(20);
    });

    it('returns null for an empty sample rather than 0', () => {
      expect(stats.percentile([], 50)).toBeNull();
    });

    it('ignores non-finite samples', () => {
      expect(stats.percentile([10, Number.NaN, 20, Number.POSITIVE_INFINITY], 50)).toBe(10);
    });

    it('refuses a percentile outside [0, 100]', () => {
      expect(() => stats.percentile([1, 2], 101)).toThrow(/within \[0, 100\]/);
      expect(() => stats.percentile([1, 2], -1)).toThrow(/within \[0, 100\]/);
    });
  });

  describe('summarizeDurations', () => {
    it('reports every statistic of the window, not one of them', () => {
      const summary = stats.summarizeDurations([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(summary.count).toBe(10);
      expect(summary.min).toBe(1);
      expect(summary.max).toBe(10);
      expect(summary.p50).toBe(5);
      expect(summary.p95).toBe(10);
      expect(summary.mean).toBe(5.5);
    });

    it('reports nulls, not zeros, when nothing was observed', () => {
      const summary = stats.summarizeDurations([]);
      expect(summary.count).toBe(0);
      expect(summary.min).toBeNull();
      expect(summary.p50).toBeNull();
      expect(summary.p95).toBeNull();
      expect(summary.max).toBeNull();
      expect(summary.mean).toBeNull();
    });
  });

  describe('bytesPerSecond', () => {
    it('returns null for a window that is not a duration', () => {
      expect(stats.bytesPerSecond(1000, 0)).toBeNull();
      expect(stats.bytesPerSecond(1000, -1)).toBeNull();
    });

    it('divides the bytes by the window', () => {
      expect(stats.bytesPerSecond(2048, 2)).toBe(1024);
    });
  });
});
