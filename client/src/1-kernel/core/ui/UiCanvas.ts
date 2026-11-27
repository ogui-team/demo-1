// File: client/src/1-kernel/core/ui/UiCanvas.ts
//
// Milestone 21 — UI canvas layout math: anchor presets → rect, and a simple
// flexbox-style stack. Pure (no DOM), aligned to the responsive canvas editor.

export interface Size { width: number; height: number }
export interface Rect { x: number; y: number; width: number; height: number }
export interface Insets { left: number; top: number; right: number; bottom: number }

export type AnchorPreset = 'top-left' | 'center' | 'full-stretch' | 'top-right' | 'bottom-left' | 'bottom-right';

/** Resolve an anchored child rect within a parent of `parent` size. */
export function resolveAnchorRect(anchor: AnchorPreset, child: Size, parent: Size, margin = 0): Rect {
  switch (anchor) {
    case 'top-left': return { x: margin, y: margin, width: child.width, height: child.height };
    case 'top-right': return { x: parent.width - child.width - margin, y: margin, width: child.width, height: child.height };
    case 'bottom-left': return { x: margin, y: parent.height - child.height - margin, width: child.width, height: child.height };
    case 'bottom-right': return { x: parent.width - child.width - margin, y: parent.height - child.height - margin, width: child.width, height: child.height };
    case 'center': return { x: (parent.width - child.width) / 2, y: (parent.height - child.height) / 2, width: child.width, height: child.height };
    case 'full-stretch': return { x: margin, y: margin, width: parent.width - margin * 2, height: parent.height - margin * 2 };
  }
}

/** Simple flex stack: place children along an axis with a gap. */
export function flexStack(direction: 'horizontal' | 'vertical', children: Size[], gap = 0): Rect[] {
  const out: Rect[] = [];
  let offset = 0;
  for (const child of children) {
    if (direction === 'horizontal') {
      out.push({ x: offset, y: 0, width: child.width, height: child.height });
      offset += child.width + gap;
    } else {
      out.push({ x: 0, y: offset, width: child.width, height: child.height });
      offset += child.height + gap;
    }
  }
  return out;
}

/** Safe-zone inset: shrink a rect by insets (keeps it inside the safe area). */
export function applySafeZone(rect: Rect, insets: Insets): Rect {
  return {
    x: rect.x + insets.left,
    y: rect.y + insets.top,
    width: Math.max(0, rect.width - insets.left - insets.right),
    height: Math.max(0, rect.height - insets.top - insets.bottom),
  };
}