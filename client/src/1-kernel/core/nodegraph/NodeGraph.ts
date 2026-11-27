// File: client/src/1-kernel/core/nodegraph/NodeGraph.ts
//
// Milestone 11 — visual node graph core: DAG topological sort (execution order),
// reachability from the output (dead-code elimination), and implicit pin type
// coercion. Pure graph math, no rendering.

export interface GraphNode { id: string; type: string }
export interface GraphEdge { from: string; fromPin?: string; to: string; toPin?: string }

/**
 * Kahn topological sort over node ids. Returns the order, or null if the graph
 * has a cycle (execution graphs must be acyclic).
 */
export function topoSort(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): string[] | null {
  const indegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) { indegree.set(node.id, 0); adjacency.set(node.id, []); }
  for (const edge of edges) {
    if (!indegree.has(edge.from) || !indegree.has(edge.to)) continue;
    adjacency.get(edge.from)!.push(edge.to);
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const [id, deg] of indegree) if (deg === 0) queue.push(id);
  const order: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(id);
    for (const next of adjacency.get(id) ?? []) {
      const deg = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }
  return order.length === nodes.length ? order : null;
}

/**
 * Nodes that can reach `outputId` following edges BACKWARDS — the live subgraph.
 * Anything not in this set is dead code (no path to the master output).
 */
export function reachableFromOutput(nodes: readonly GraphNode[], edges: readonly GraphEdge[], outputId: string): Set<string> {
  const incoming = new Map<string, string[]>();
  for (const node of nodes) incoming.set(node.id, []);
  for (const edge of edges) incoming.get(edge.to)?.push(edge.from);
  const live = new Set<string>();
  const stack = [outputId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (live.has(id)) continue;
    live.add(id);
    for (const prev of incoming.get(id) ?? []) stack.push(prev);
  }
  return live;
}

/** Dead nodes = all nodes minus the live subgraph. */
export function deadNodes(nodes: readonly GraphNode[], edges: readonly GraphEdge[], outputId: string): string[] {
  const live = reachableFromOutput(nodes, edges, outputId);
  return nodes.filter((node) => !live.has(node.id)).map((node) => node.id);
}

export type Coercion = 'none' | 'cast' | 'truncate' | 'swizzle' | 'invalid';

/** Implicit pin conversion (Float→Int truncates, Vector3→Components, etc.). */
export function coerce(from: string, to: string): Coercion {
  if (from === to) return 'none';
  const numeric = new Set(['float', 'int', 'bool']);
  if (numeric.has(from) && numeric.has(to)) return from === 'float' && to === 'int' ? 'truncate' : 'cast';
  if (from === 'vector3' && to === 'float') return 'swizzle';
  if (from === 'float' && to === 'vector3') return 'cast';
  if (from === 'entity' && to === 'string') return 'cast';
  return 'invalid';
}