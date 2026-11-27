// File: client/src/1-kernel/core/shell/DockLayout.ts
//
// Milestone 24 / UI shell — headless dock layout model. A dockable panel tree
// (panels, splits, tab groups) that a DOM layer (Dockview/Golden-Layout) renders.
// Pure + serializable, so the layout persists to localStorage/project config and
// is unit-testable without a DOM.

export type DockNode =
  | { type: 'panel'; id: string }
  | { type: 'split'; dir: 'row' | 'column'; children: DockNode[] }
  | { type: 'tabs'; children: DockNode[] };

export function panel(id: string): DockNode { return { type: 'panel', id }; }
export function split(dir: 'row' | 'column', children: DockNode[]): DockNode { return { type: 'split', dir, children }; }
export function tabs(children: DockNode[]): DockNode { return { type: 'tabs', children }; }

/** All panel ids in the tree, in order. */
export function flattenPanels(node: DockNode): string[] {
  if (node.type === 'panel') return [node.id];
  return node.children.flatMap(flattenPanels);
}

/** Find a panel node by id, or null. */
export function findPanel(node: DockNode, id: string): DockNode | null {
  if (node.type === 'panel') return node.id === id ? node : null;
  for (const child of node.children) {
    const found = findPanel(child, id);
    if (found) return found;
  }
  return null;
}

/** Replace a panel's content id (e.g. swap which panel is docked in a slot). */
export function replacePanel(node: DockNode, targetId: string, newId: string): DockNode {
  if (node.type === 'panel') return node.id === targetId ? { type: 'panel', id: newId } : node;
  return { ...node, children: node.children.map((child) => replacePanel(child, targetId, newId)) };
}

export function serializeLayout(node: DockNode): string { return JSON.stringify(node); }

export function deserializeLayout(json: string, fallback: DockNode): DockNode {
  try {
    const parsed = JSON.parse(json) as DockNode;
    if (parsed && (parsed.type === 'panel' || parsed.type === 'split' || parsed.type === 'tabs')) return parsed;
    return fallback;
  } catch {
    return fallback;
  }
}

/** Workspace presets (M24): named default layouts. */
export const WORKSPACE_PRESETS: Record<string, DockNode> = {
  level: split('row', [panel('outliner'), split('column', [panel('viewport'), panel('assets')]), panel('inspector')]),
  shading: split('row', [panel('assets'), split('column', [panel('viewport'), panel('material-graph')]), panel('inspector')]),
  logic: split('row', [panel('outliner'), panel('node-graph'), panel('inspector')]),
};