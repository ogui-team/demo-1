/**
 * Vitest global setup.
 *
 * Mounts the engine's global proxy (`globalThis.Engine`) so runtime modules that
 * reference the `Engine` global (Entity, Transform, StateManager, ReplaySystem,
 * NetworkTransport, ...) work under happy-dom without a full engine boot.
 *
 * This mirrors what `mountEngineGlobalProxy()` does at real engine startup
 * (client/src/0-foundation/foundation/EngineGlobals.ts) and must not mutate any
 * runtime logic.
 */
import { mountEngineGlobalProxy } from '../../client/src/0-foundation/foundation/EngineGlobals';

mountEngineGlobalProxy();

/**
 * happy-dom does not implement `Element.checkVisibility()`.
 *
 * `InspectorPanel.isPanelVisible()` (client/src/4-runtime/ui/docking/
 * InspectorPanel.ts:327) calls it from its per-frame selection pull loop to
 * skip work for a panel the dock has collapsed. The call is correct browser API
 * usage, so the gap is filled HERE rather than by degrading the panel to a
 * `getComputedStyle` check in production.
 *
 * Walk the ancestors like the real algorithm: `display: none` always hides,
 * `visibility` and `opacity` only when the caller opts in.
 */
if (typeof Element !== 'undefined' && typeof Element.prototype.checkVisibility !== 'function') {
  Element.prototype.checkVisibility = function checkVisibilityShim(
    this: Element,
    options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean },
  ): boolean {
    let node: Element | null = this;
    while (node) {
      // A style that cannot be read must not be treated as "hidden"; happy-dom
      // does not resolve computed style for every detached node.
      let style: CSSStyleDeclaration | null = null;
      try {
        style = window.getComputedStyle(node);
      } catch {
        style = null;
      }
      if (style) {
        if (style.display === 'none') return false;
        if (options?.checkVisibilityCSS && (style.visibility === 'hidden' || style.visibility === 'collapse')) {
          return false;
        }
        if (options?.checkOpacity && Number.parseFloat(style.opacity) === 0) return false;
      }
      node = node.parentElement;
    }
    return true;
  };
}
