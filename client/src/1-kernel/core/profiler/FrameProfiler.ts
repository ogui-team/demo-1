// File: client/src/1-kernel/core/profiler/FrameProfiler.ts
//
// Milestone 13 — hierarchical frame profiler + render metrics. `begin`/`end`
// nest timers; `addMetric` records draw/triangle counts. Pure (uses performance
// clock only for timing), no DOM/three.js, so it is unit-testable.

export interface MetricSet {
  drawCalls: number;
  triangles: number;
  lines: number;
  points: number;
  materialSwitches: number;
}

export interface ProfilerSnapshot {
  timers: Record<string, number>;
  metrics: MetricSet;
}

interface TimerNode {
  start: number;
  lastDuration: number;
  children: Map<string, TimerNode>;
}

export class FrameProfiler {
  private readonly root: TimerNode = { start: 0, lastDuration: 0, children: new Map() };
  private readonly stack: TimerNode[] = [this.root];
  private readonly metrics: MetricSet = { drawCalls: 0, triangles: 0, lines: 0, points: 0, materialSwitches: 0 };

  private now(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
  }

  begin(name: string): void {
    let node = this.stack[this.stack.length - 1]!.children.get(name);
    if (!node) { node = { start: 0, lastDuration: 0, children: new Map() }; this.stack[this.stack.length - 1]!.children.set(name, node); }
    node.start = this.now();
    this.stack.push(node);
  }

  end(_name: string): void {
    const node = this.stack.pop();
    if (!node) return;
    node.lastDuration = this.now() - node.start;
  }

  addMetrics(metrics: Partial<MetricSet>): void {
    for (const key of Object.keys(metrics) as Array<keyof MetricSet>) {
      this.metrics[key] += metrics[key] ?? 0;
    }
  }

  snapshot(): ProfilerSnapshot {
    const timers: Record<string, number> = {};
    const walk = (node: TimerNode, prefix: string): void => {
      for (const [name, child] of node.children) {
        const path = prefix ? `${prefix}.${name}` : name;
        timers[path] = child.lastDuration;
        walk(child, path);
      }
    };
    walk(this.root, '');
    return { timers, metrics: { ...this.metrics } };
  }

  reset(): void {
    this.stack.length = 0;
    this.stack.push(this.root);
    this.root.children.clear();
    this.metrics.drawCalls = 0; this.metrics.triangles = 0; this.metrics.lines = 0;
    this.metrics.points = 0; this.metrics.materialSwitches = 0;
  }
}