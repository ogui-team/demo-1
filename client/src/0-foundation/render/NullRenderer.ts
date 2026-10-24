import type { EntityRendererPort } from './EntityRendererPort';
import type { VisualHierarchyDump } from './types';

/**
 * A renderer that renders nothing.
 *
 * The headless sim harness (`npm run sim`) composes the domain with this instead
 * of `WebGLRenderer`, so kernel and gameplay systems run in pure Node with no
 * WebGL, no canvas and no DOM.
 *
 * The dump it returns is HONEST about being empty: `renderer: 'null'` plus a
 * root node that names itself. Returning a bare `{ tree: null }` would make "no
 * renderer" indistinguishable from "a real scene with nothing in it", which is
 * the one thing a debugging dump must never do.
 */
export class NullRenderer implements EntityRendererPort {
  syncEntity(_entity: unknown): void {
    /* no scene graph to sync */
  }

  render(): void {
    /* nothing to draw */
  }

  dispose(): void {
    /* nothing was allocated */
  }

  dumpVisualHierarchy(): VisualHierarchyDump {
    return {
      renderer: 'null',
      camera: null,
      sockets: [],
      tree: {
        name: 'null-renderer',
        type: 'NullRenderer',
        visible: false,
        children: [],
      },
      ascii: 'null-renderer [NullRenderer] visible=false (no scene graph)\n',
    };
  }
}
