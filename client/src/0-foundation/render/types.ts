/**
 * The renderer's shared data contract.
 *
 * WHY THIS LIVES IN LAYER 0
 * --------------------------
 * Two layers need the same shape: `2-systems/render` builds the dump from a real
 * three.js scene, and the renderer PORT in this same layer has to name its
 * return type. The port cannot import from `2-systems` (layer 0 may not import
 * upward), and the workaround that was here before was `dumpVisualHierarchy():
 * unknown` — a signature that threw the type away at exactly the boundary that
 * needed it, so every consumer would have had to re-assert it.
 *
 * The shape is pure data: no three.js types, no methods. That is what makes it
 * movable down here without dragging the renderer's dependencies with it.
 */

export interface VisualHierarchyNode {
  name: string;
  type: string;
  visible: boolean;
  layer?: number;
  boundingSphere?: { center: { x: number; y: number; z: number }; radius: number } | null;
  sockets?: string[];
  children: VisualHierarchyNode[];
}

export interface VisualHierarchyDump {
  /**
   * WHICH renderer produced this dump, and the reason it is a required field
   * rather than a convention.
   *
   * `NullRenderer` (the headless sim path) has no scene graph. Without this
   * discriminator its dump -- `{ camera: null, sockets: [], tree: <empty> }` --
   * is a value a caller cannot tell apart from a real renderer whose scene
   * happens to be empty. "Absent" and "present but empty" reading the same way
   * is the failure shape AGENTS.md §3 names, and a caller has to be able to
   * switch on it rather than guess. A load-bearing discriminator belongs in the
   * type system, not in a comment.
   */
  renderer: 'rendered' | 'null';
  camera: { name: string; type: string } | null;
  sockets: string[];
  tree: VisualHierarchyNode;
  ascii: string;
}
