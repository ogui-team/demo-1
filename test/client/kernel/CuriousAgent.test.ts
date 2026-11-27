// @vitest-environment happy-dom
//
// The Curious Agent: a chain of property/fuzz probes over the real modules.
// Proves the engine is defect-free across many random seeds, that the harness is
// deterministic, and that it CAN fail (injected defect is surfaced).

import { describe, expect, it } from 'vitest';
import { createDefaultAgent, CuriousAgent, type Probe } from '@engine/1-kernel/core/public-api';

describe('CuriousAgent', () => {
  it('finds no defects across many seeds (the engine holds up to fuzzing)', () => {
    const agent = createDefaultAgent();
    for (const seed of [1, 2, 3, 42, 1337, 90210]) {
      const findings = agent.run(seed);
      expect(findings, `seed ${seed} produced findings`).toEqual([]);
    }
  });

  it('is deterministic for a given seed', () => {
    expect(createDefaultAgent().run(7)).toEqual(createDefaultAgent().run(7));
  });

  it('surfaces an injected defect (the harness can actually fail)', () => {
    const broken: Probe = { name: 'broken', run: () => [{ probe: 'broken', severity: 'error', message: 'intentional' }] };
    const findings = new CuriousAgent([broken]).run(1);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.message).toBe('intentional');
  });
});