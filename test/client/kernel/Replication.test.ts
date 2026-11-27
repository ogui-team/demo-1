// @vitest-environment happy-dom
//
// Milestone 23 — replication flags + degradation simulator + authority.

import { describe, expect, it } from 'vitest';
import { authorityColor, fieldsToReplicate, rttTicks, simulateDelivery } from '@engine/1-kernel/core/public-api';

describe('Replication', () => {
  it('simulates loss and reorder deterministically', () => {
    expect(simulateDelivery({ rttMs: 100, packetLoss: 1, reorder: false }, () => 0.5)).toBe('lost');
    expect(simulateDelivery({ rttMs: 100, packetLoss: 0, reorder: true }, () => 0.1)).toBe('reordered');
    expect(simulateDelivery({ rttMs: 100, packetLoss: 0, reorder: false }, () => 0.5)).toBe('ok');
  });

  it('converts RTT to ticks and filters replicated fields', () => {
    expect(rttTicks(1000, 60)).toBe(60);
    const flags = [
      { field: 'hp', mode: 'replicated' as const },
      { field: 'mesh', mode: 'skip-owner' as const },
    ];
    expect(fieldsToReplicate(flags).map((f) => f.field)).toEqual(['hp']);
    expect(authorityColor('server-owned')).toBe('#f44336');
  });
});