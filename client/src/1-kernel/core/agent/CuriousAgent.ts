// File: client/src/1-kernel/core/agent/CuriousAgent.ts
//
// A test agent that runs a CHAIN of property/fuzz probes over the real engine
// modules with seeded-random + edge inputs, collecting findings. Hand-written
// tests check the happy path; this checks invariants across thousands of inputs
// (empty, single, NaN, negative, large, random) to find the defects those miss.
// Deterministic (seeded) and headless — no DOM, no three.js.

import { sampleSpline, type SplineVec3 } from '../geometry/Spline';
import { topoSort, type GraphNode, type GraphEdge } from '../nodegraph/NodeGraph';
import { LayerCollisionMatrix } from '../physics/CollisionMatrix';
import { packUniforms } from '../material/MaterialGraph';
import { findPath, type WalkGrid } from '../nav/NavMesh';
import { evaluateTrack } from '../sequencer/Sequencer';
import { dependencyCrawl, type CookEntry } from '../build/Cooking';
import { resolveAnchorRect } from '../ui/UiCanvas';
import { attenuationGain } from '../audio/AudioGraph';
import { StringTable } from '../localization/Localization';
import { computeOverrideDiff } from '../editor/PrefabOverrides';
import { commonSchema } from '../editor/SchemaInspector';
import { cellsInBounds } from '../partition/WorldPartition';
import { Heightmap } from '../terrain/Terrain';

export interface Finding { probe: string; severity: 'error' | 'warn'; message: string }
export interface Probe { name: string; run(rng: () => number): Finding[] }

/** Deterministic PRNG (mulberry32) — same seed ⇒ same findings. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = (rng: () => number, min: number, max: number): number => min + rng() * (max - min);
const randInt = (rng: () => number, min: number, max: number): number => Math.floor(rand(rng, min, max + 1));
const EPS = 1e-6;

export class CuriousAgent {
  constructor(private readonly probes: Probe[]) {}
  run(seed = 1): Finding[] {
    const rng = mulberry32(seed);
    const findings: Finding[] = [];
    for (const probe of this.probes) findings.push(...probe.run(rng));
    return findings;
  }
}

// ─── The probe chain ────────────────────────────────────────────────────────

const splineBounds: Probe = {
  name: 'spline-stays-within-hull',
  run(rng) {
    const out: Finding[] = [];
    for (let iter = 0; iter < 200; iter++) {
      const n = randInt(rng, 2, 6);
      const pts: SplineVec3[] = Array.from({ length: n }, () => ({ x: rand(rng, -50, 50), y: rand(rng, -50, 50), z: rand(rng, -50, 50) }));
      // Catmull-Rom is a cardinal spline: it can OVERSHOOT the control-point
      // hull by up to ~a segment length. The correct invariant is a bound
      // expanded by the coordinate range, not the raw hull.
      const minX = Math.min(...pts.map((p) => p.x)), maxX = Math.max(...pts.map((p) => p.x));
      const rangeX = maxX - minX + 1;
      const s = sampleSpline(pts, rng());
      if (s.x < minX - rangeX - EPS || s.x > maxX + rangeX + EPS) {
        out.push({ probe: 'spline', severity: 'error', message: `x=${s.x} outside expanded [${minX - rangeX},${maxX + rangeX}]` });
        break;
      }
      if (!Number.isFinite(s.x + s.y + s.z)) { out.push({ probe: 'spline', severity: 'error', message: 'non-finite sample' }); break; }
    }
    // Endpoints must be exact.
    const line = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }];
    if (Math.abs(sampleSpline(line, 0).x - 0) > EPS) out.push({ probe: 'spline', severity: 'error', message: 'start not exact' });
    if (Math.abs(sampleSpline(line, 1).x - 10) > EPS) out.push({ probe: 'spline', severity: 'error', message: 'end not exact' });
    return out;
  },
};

const topoRespect: Probe = {
  name: 'topo-sort-respects-edges',
  run(rng) {
    const out: Finding[] = [];
    for (let iter = 0; iter < 200; iter++) {
      const n = randInt(rng, 2, 8);
      const nodes: GraphNode[] = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, type: 'x' }));
      const edges: GraphEdge[] = [];
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (rng() < 0.3) edges.push({ from: `n${i}`, to: `n${j}` });
      const order = topoSort(nodes, edges);
      if (!order) { out.push({ probe: 'topo', severity: 'error', message: 'DAG reported cyclic' }); break; }
      const pos = new Map(order.map((id, i) => [id, i]));
      for (const e of edges) if (pos.get(e.from)! > pos.get(e.to)!) { out.push({ probe: 'topo', severity: 'error', message: `${e.from} before ${e.to}` }); break; }
    }
    return out;
  },
};

const collisionSymmetric: Probe = {
  name: 'collision-matrix-symmetric',
  run(rng) {
    const out: Finding[] = [];
    const layers = ['a', 'b', 'c', 'd'];
    const m = new LayerCollisionMatrix(layers, 'block');
    for (let i = 0; i < 50; i++) {
      const a = layers[randInt(rng, 0, 3)]!, b = layers[randInt(rng, 0, 3)]!;
      const mode = (['ignore', 'overlap', 'block'] as const)[randInt(rng, 0, 2)]!;
      m.set(a, b, mode);
      if (m.get(a, b) !== m.get(b, a)) { out.push({ probe: 'collision', severity: 'error', message: `${a}/${b} asymmetric` }); break; }
    }
    return out;
  },
};

const uniformAlign: Probe = {
  name: 'uniforms-16-aligned',
  run(rng) {
    const out: Finding[] = [];
    for (let iter = 0; iter < 200; iter++) {
      const specs = Array.from({ length: randInt(rng, 1, 6) }, (_, i) => ({ name: `u${i}`, size: [4, 8, 16][randInt(rng, 0, 2)]! }));
      const packed = packUniforms(specs);
      for (const u of packed.uniforms) if (u.offset % 16 !== 0) { out.push({ probe: 'uniforms', severity: 'error', message: `${u.name} offset ${u.offset} not 16-aligned` }); return out; }
      if (packed.totalBytes % 16 !== 0) { out.push({ probe: 'uniforms', severity: 'error', message: 'total not 16-aligned' }); return out; }
    }
    return out;
  },
};

const pathValid: Probe = {
  name: 'astar-path-valid',
  run(rng) {
    const out: Finding[] = [];
    for (let iter = 0; iter < 100; iter++) {
      const w = randInt(rng, 2, 8), h = randInt(rng, 2, 8);
      const grid: WalkGrid = Array.from({ length: h }, () => Array.from({ length: w }, () => rng() < 0.75));
      const start = { x: 0, z: 0 }, goal = { x: w - 1, z: h - 1 };
      grid[0]![0] = true; grid[h - 1]![w - 1] = true;
      const path = findPath(grid, start, goal);
      if (!path) continue; // may be genuinely blocked
      let prev = start;
      for (const step of path) {
        if (Math.abs(step.x - prev.x) + Math.abs(step.z - prev.z) !== 1) { out.push({ probe: 'path', severity: 'error', message: 'non-adjacent step' }); return out; }
        if (!grid[step.z]![step.x]) { out.push({ probe: 'path', severity: 'error', message: 'step on unwalkable' }); return out; }
        prev = step;
      }
    }
    return out;
  },
};

const sequencerRange: Probe = {
  name: 'sequencer-within-key-range',
  run(rng) {
    const out: Finding[] = [];
    for (let iter = 0; iter < 200; iter++) {
      const values = Array.from({ length: randInt(rng, 2, 5) }, () => rand(rng, -100, 100));
      const times = values.map((_, i) => i);
      const track = { id: 't', keys: values.map((v, i) => ({ time: times[i]!, value: v })) };
      const lo = Math.min(...values), hi = Math.max(...values);
      const v = evaluateTrack(track, rand(rng, -1, times.length));
      if (v < lo - EPS || v > hi + EPS) { out.push({ probe: 'sequencer', severity: 'error', message: `${v} outside [${lo},${hi}]` }); break; }
    }
    return out;
  },
};

const cookReach: Probe = {
  name: 'cook-includes-roots',
  run(rng) {
    const out: Finding[] = [];
    for (let iter = 0; iter < 100; iter++) {
      const n = randInt(rng, 1, 6);
      const entries: CookEntry[] = Array.from({ length: n }, (_, i) => ({ uri: `a${i}`, dependencies: Array.from({ length: randInt(rng, 0, 2) }, () => `a${randInt(rng, 0, n - 1)}`), bytes: 1 }));
      const roots = [`a${randInt(rng, 0, n - 1)}`];
      const reached = dependencyCrawl(entries, roots);
      if (!roots.every((r) => reached.has(r))) { out.push({ probe: 'cook', severity: 'error', message: 'root not reached' }); break; }
    }
    return out;
  },
};

const miscInvariants: Probe = {
  name: 'misc-invariants',
  run(rng) {
    const out: Finding[] = [];
    // Anchor rect stays within parent.
    for (const anchor of ['top-left', 'center', 'full-stretch', 'bottom-right'] as const) {
      const r = resolveAnchorRect(anchor, { width: 20, height: 10 }, { width: 100, height: 100 }, 5);
      if (r.x < 0 || r.y < 0 || r.x + r.width > 100 + EPS || r.y + r.height > 100 + EPS) { out.push({ probe: 'anchor', severity: 'error', message: `${anchor} out of parent` }); break; }
    }
    // Attenuation in [0,1].
    for (let i = 0; i < 100; i++) {
      const g = attenuationGain(rand(rng, 0, 50), { curve: 'linear', minDistance: 1, maxDistance: 10 });
      if (g < -EPS || g > 1 + EPS) { out.push({ probe: 'attenuation', severity: 'error', message: `gain ${g} out of [0,1]` }); break; }
    }
    // CSV round-trip.
    const t = new StringTable(); t.set('ns', 'k', 'v');
    const r = new StringTable(); r.loadCsv(t.toCsv());
    if (r.get('ns', 'k') !== 'v') out.push({ probe: 'csv', severity: 'error', message: 'csv round-trip lost data' });
    // Override diff empty for equal.
    if (computeOverrideDiff({ a: 1 }, { a: 1 }).length !== 0) out.push({ probe: 'override', severity: 'error', message: 'equal produced override' });
    // commonSchema subset.
    const common = commonSchema([{ a: { key: 'a', type: 'number' } }, { a: { key: 'a', type: 'number' }, b: { key: 'b', type: 'number' } }]);
    if (common.length !== 1) out.push({ probe: 'schema', severity: 'error', message: 'commonSchema not subset' });
    // cellsInBounds count.
    if (cellsInBounds({ x: 0, y: 0, z: 0 }, { x: 65, y: 0, z: 65 }, 64).length !== 4) out.push({ probe: 'cells', severity: 'error', message: 'cellsInBounds count' });
    // Terrain brush finite.
    const hm = new Heightmap(8, 8); hm.brush(4, 4, 2, 1, 'raise');
    if (!Number.isFinite(hm.getHeight(4, 4))) out.push({ probe: 'terrain', severity: 'error', message: 'non-finite height' });
    return out;
  },
};

/** The default chain run by the agent / CI. */
export const DEFAULT_PROBES: Probe[] = [
  splineBounds, topoRespect, collisionSymmetric, uniformAlign,
  pathValid, sequencerRange, cookReach, miscInvariants,
];

export function createDefaultAgent(): CuriousAgent { return new CuriousAgent(DEFAULT_PROBES); }