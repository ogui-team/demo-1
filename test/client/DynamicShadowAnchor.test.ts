import { describe, expect, it } from 'vitest';
import { DynamicShadowAnchor, DEFAULT_SHADOW_ANCHOR_OPTIONS } from '../../client/src/2-systems/render/DynamicShadowAnchor';

describe('DynamicShadowAnchor (P3.2)', () => {
  it('admits near casters up to the cap and drops extras', () => {
    const a = new DynamicShadowAnchor();
    // 10 near casters, cap 8
    for (let i = 0; i < 10; i += 1) a.updateCaster(`n${i}`, 10 + i);
    const { near, dropped } = a.getCounts();
    expect(near).toBe(8);
    expect(dropped).toBe(2);
    expect(a.getAdmitted().length).toBe(8);
  });

  it('prefers nearer casters (sorted nearest-first) when caps allow', () => {
    const a = new DynamicShadowAnchor();
    a.updateCaster('mid1', 50); // mid
    a.updateCaster('near1', 5); // near
    a.updateCaster('far1', 34); // near
    const admitted = a.getAdmitted();
    // nearest first; all three fit within caps
    expect(admitted[0]).toBe('near1');
    expect(admitted[1]).toBe('far1');
    expect(admitted).toContain('mid1');
    expect(admitted.length).toBe(3);
  });

  it('drops casters beyond the far radius', () => {
    const a = new DynamicShadowAnchor({ farRadius: 100 });
    a.updateCaster('in', 50);
    a.updateCaster('out', 500);
    expect(a.getAdmitted()).toEqual(['in']);
    expect(a.getCounts().dropped).toBe(1);
  });

  it('recomputes after removal and disposes cleanly', () => {
    const a = new DynamicShadowAnchor();
    a.updateCaster('a', 5);
    a.updateCaster('b', 6);
    expect(a.getAdmitted().length).toBe(2);
    a.removeCaster('a');
    expect(a.getAdmitted()).toEqual(['b']);
    a.dispose();
    expect(a.getAdmitted().length).toBe(0);
    expect(a.updateCaster('c', 5)).toBe(false); // disposed: refuses
  });

  it('defaults match the plan bands (35/90/200 m, 8/24/64 caps)', () => {
    expect(DEFAULT_SHADOW_ANCHOR_OPTIONS.nearRadius).toBe(35);
    expect(DEFAULT_SHADOW_ANCHOR_OPTIONS.midRadius).toBe(90);
    expect(DEFAULT_SHADOW_ANCHOR_OPTIONS.nearMaxCasters).toBe(8);
  });
});
