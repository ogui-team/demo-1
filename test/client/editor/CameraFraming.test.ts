// @vitest-environment happy-dom
//
// Milestone 2 finish — camera framing (F), bookmarks (Ctrl+0-9), marquee select.
// Pure math, no three.js / DOM.

import { describe, expect, it } from 'vitest';
import { fitDistance, frameSphere, sphereFromPoints } from '@engine/4-runtime/editor/tools/CameraFraming';
import { CameraBookmarks } from '@engine/4-runtime/editor/tools/CameraBookmarks';
import { normalizeRect, selectInRect } from '@engine/4-runtime/editor/tools/MarqueeSelection';

describe('CameraFraming', () => {
  it('computes a bounding sphere from points', () => {
    const s = sphereFromPoints([{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }]);
    expect(s.center.x).toBe(1);
    expect(s.radius).toBe(1);
  });

  it('fits a sphere within the limiting FOV axis', () => {
    // radius 5, 60° vfov, aspect 1 → limiting 60°, dist = 5/sin(30°) = 10, ×1.1
    expect(fitDistance(5, 60, 1, 1.1)).toBeCloseTo(11, 5);
  });

  it('frames a sphere along the given direction', () => {
    const framed = frameSphere({ center: { x: 0, y: 0, z: 0 }, radius: 5 }, 60, 1, { x: 0, y: 0, z: 1 });
    expect(framed.target).toEqual({ x: 0, y: 0, z: 0 });
    expect(framed.position.z).toBeCloseTo(11, 5);
  });
});

describe('CameraBookmarks', () => {
  it('saves, loads, clears and serializes slots 0-9', () => {
    const marks = new CameraBookmarks();
    expect(marks.set(0, { position: { x: 1, y: 2, z: 3 }, target: { x: 0, y: 0, z: 0 } })).toBe(true);
    expect(marks.get(0)?.position.x).toBe(1);
    expect(marks.set(10, { position: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 } })).toBe(false);
    marks.clear(0);
    expect(marks.get(0)).toBeNull();

    marks.set(1, { position: { x: 5, y: 5, z: 5 }, target: { x: 0, y: 0, z: 0 } });
    const restored = new CameraBookmarks();
    restored.load(marks.serialize());
    expect(restored.get(1)?.position.x).toBe(5);
  });
});

describe('MarqueeSelection', () => {
  const rect = normalizeRect({ x: 10, y: 10 }, { x: 20, y: 20 });

  it('selects items whose projected point is inside the rect', () => {
    const items = [{ id: 'a', p: { x: 15, y: 15 } }, { id: 'b', p: { x: 100, y: 100 } }];
    const picked = selectInRect(items, rect, (i) => i.p, 'inclusive');
    expect(picked.map((i) => i.id)).toEqual(['a']);
  });

  it('exclusive test selects points outside the rect', () => {
    const items = [{ id: 'a', p: { x: 15, y: 15 } }, { id: 'b', p: { x: 100, y: 100 } }];
    const picked = selectInRect(items, rect, (i) => i.p, 'exclusive');
    expect(picked.map((i) => i.id)).toEqual(['b']);
  });
});