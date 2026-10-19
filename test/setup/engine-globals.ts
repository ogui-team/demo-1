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
 * happy-dom does not implement the Pointer Lock API.
 *
 * `PlayController.disable()` calls `document.exitPointerLock()` whenever the
 * controller had the lock, and `handlePointerMove` reads
 * `document.pointerLockElement` to decide whether a mouse move is a look
 * delta or a drag-look. Both are correct browser API usage, so the gap is
 * filled HERE rather than by degrading the controller to a DOM-free path.
 *
 * ONLY the release is shimmed. `requestPointerLock` is deliberately NOT
 * implemented: a request that silently succeeded would flip `mouseLocked` to
 * true in every test that clicks, which is a behaviour change to the whole
 * suite in exchange for nothing. A test that needs the locked state sets
 * `document.pointerLockElement` itself — the same DOM surface the controller
 * reads.
 *
 * The release is faithful rather than inert: it clears `pointerLockElement`
 * and fires `pointerlockchange`, exactly as a browser does, so the
 * controller's own `pointerlockchange` handler sees the sequence it expects.
 */
if (typeof document !== 'undefined') {
  const doc = document as Document & {
    pointerLockElement?: Element | null
    exitPointerLock?: () => void
  };
  if (typeof doc.exitPointerLock !== 'function') {
    doc.exitPointerLock = () => {
      doc.pointerLockElement = null;
      document.dispatchEvent(new Event('pointerlockchange'));
    };
  }
}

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
