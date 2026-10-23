// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { ModelBuilderPanel } from '@engine/4-runtime/ui/model-builder/ModelBuilderPanel';

describe('ModelBuilderPanel smoke', () => {
  it('renders an element and reports an override', () => {
    const panel = new ModelBuilderPanel({ initialModelKey: 'model_tome_dark' });
    const el = panel.getElement();
    expect(el.id).toBe('model-builder');
    const override = panel.getOverride();
    expect(override.modelKey).toBe('model_tome_dark');
    expect(Array.isArray(override.parts)).toBe(true);
    panel.destroy();
  });

  it('destroy is idempotent', () => {
    const panel = new ModelBuilderPanel();
    panel.destroy();
    panel.destroy();
    expect(true).toBe(true);
  });
});
