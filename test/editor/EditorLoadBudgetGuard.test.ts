// @vitest-environment node
//
// Confirms the workflow-1 load blocker: `maxMaterials: Infinity` in
// client/src/1-kernel/core/PerformanceBudgets.ts fails the dev-build guard
// `assertRenderBudgetConfiguration()` (which requires every budget to be a
// positive FINITE number). `!Number.isFinite(Infinity)` is true, so importing
// this module in a dev build throws "maxMaterials must be positive, is Infinity"
// before any editor UI can render -> grey screen.
//
// This file MUST be run WITHOUT NODE_ENV=production (i.e. IS_DEV_BUILD === true),
// otherwise the guard is skipped and this test would not reproduce the bug.

import { describe, it, expect } from 'vitest';

describe('Editor load budget guard (W1 root cause)', () => {
  it('maxMaterials is Infinity, which the dev-build guard rejects', async () => {
    // Dynamic import so the throw happens inside the test (IS_DEV_BUILD=true).
    await expect(
      import('../../client/src/1-kernel/core/PerformanceBudgets'),
    ).rejects.toThrow(/maxMaterials/);
  });
});
