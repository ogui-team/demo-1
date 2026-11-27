// @vitest-environment happy-dom
//
// Milestone 11 — node graph core: topo sort (DAG), dead-code elimination from
// the output, implicit pin coercion. Pure.

import { describe, expect, it } from 'vitest';
import { coerce, deadNodes, reachableFromOutput, topoSort, type GraphEdge, type GraphNode } from '@engine/1-kernel/core/public-api';

const nodes: GraphNode[] = [{ id: 'a', type: 'const' }, { id: 'b', type: 'math' }, { id: 'c', type: 'output' }, { id: 'dead', type: 'const' }];
const edges: GraphEdge[] = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];

describe('NodeGraph', () => {
  it('topologically sorts a DAG (a before b before c)', () => {
    const order = topoSort(nodes, edges);
    expect(order).not.toBeNull();
    expect(order!.indexOf('a')).toBeLessThan(order!.indexOf('b'));
    expect(order!.indexOf('b')).toBeLessThan(order!.indexOf('c'));
  });

  it('returns null on a cycle', () => {
    const cyclic: GraphEdge[] = [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }];
    expect(topoSort([{ id: 'a', type: 'x' }, { id: 'b', type: 'x' }], cyclic)).toBeNull();
  });

  it('finds the live subgraph and the dead nodes', () => {
    const live = reachableFromOutput(nodes, edges, 'c');
    expect(live.has('a')).toBe(true);
    expect(live.has('dead')).toBe(false);
    expect(deadNodes(nodes, edges, 'c')).toEqual(['dead']);
  });

  it('coerces pin types', () => {
    expect(coerce('float', 'int')).toBe('truncate');
    expect(coerce('float', 'float')).toBe('none');
    expect(coerce('vector3', 'float')).toBe('swizzle');
    expect(coerce('entity', 'string')).toBe('cast');
    expect(coerce('string', 'bool')).toBe('invalid');
  });
});