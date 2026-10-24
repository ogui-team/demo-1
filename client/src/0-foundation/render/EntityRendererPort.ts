import type { VisualHierarchyDump } from './types';

/**
 * What the runtime needs from *a* renderer.
 *
 * The headless sim harness composes a world with `NullRenderer` instead of
 * `WebGLRenderer`, so everything the runtime calls on a renderer has to be
 * nameable here — in layer 0, below both implementations.
 *
 * EVERY MEMBER IS REQUIRED, deliberately. When all four were optional, this
 * interface was satisfied by `class Anything implements EntityRendererPort {}`,
 * which is a contract that constrains nothing while reading as evidence of
 * integration. An implementer must state what it does for each call.
 *
 * `dumpVisualHierarchy()` returns `VisualHierarchyDump` (below) rather than
 * `unknown`: see `./types.ts` for why the shape moved down here.
 */
export interface EntityRendererPort {
  syncEntity(entity: unknown): void;
  render(): void;
  dispose(): void;
  dumpVisualHierarchy(): VisualHierarchyDump;
}
