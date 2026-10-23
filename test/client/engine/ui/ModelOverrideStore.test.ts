// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { saveModelOverride, loadModelOverride, listModelOverrides, clearModelOverrides } from '@engine/4-runtime/ui/model-builder/ModelOverrideStore';

describe('ModelOverrideStore', () => {
  it('round-trips an override', () => {
    clearModelOverrides();
    saveModelOverride({ modelKey: 'model_tome_dark', parts: [] });
    const loaded = loadModelOverride('model_tome_dark');
    expect(loaded?.modelKey).toBe('model_tome_dark');
    expect(listModelOverrides().length).toBe(1);
    clearModelOverrides();
  });
});
