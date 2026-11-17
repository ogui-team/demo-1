// @vitest-environment node
//
// Confirms the workflow-1 load blocker fix: `maxMaterials` in
// client/src/1-kernel/core/PerformanceBudgets.ts is now a finite positive number
// (10_000), so the dev-build guard `assertRenderBudgetConfiguration()` passes
// and the editor UI can render. The historical Infinity value is gone.
import { describe, it, expect } from 'vitest';

describe('Editor load budget guard (W1 root cause)', () => {
  it('maxMaterials is finite, so the dev-build guard accepts it', async () => {
    const mod = await import('../../client/src/1-kernel/core/PerformanceBudgets');
    const budgets = mod.getRenderBudgets();
    expect(Number.isFinite(budgets.maxMaterials)).toBe(true);
    expect(budgets.maxMaterials).toBeGreaterThan(0);
  });
});