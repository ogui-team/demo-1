/**
 * File: test/client/assets/SparseGlbReader.test.ts
 *
 * Pins the sparse-GLB streaming path end to end:
 *
 *   1. CONTAINER ARITHMETIC — parseGlbContainer walks a real GLB (built by
 *      the real GLTFExporter, binary:true, two mesh nodes).
 *   2. SPAN SAFETY — computeNodeSpan returns the union span for node A and
 *      BAILS with a reason on every input it cannot prove safe (unknown
 *      extensionsRequired, missing node, no buffer data, multi-buffer).
 *   3. THE REBUILD — buildSparseGlb re-bases in-span views, ZEROES out-of-span
 *      views (so the loader can never read past the small BIN chunk) and
 *      keeps buffers[0].byteLength in agreement with the chunk.
 *   4. THE ROUND TRIP — fetchSparseModelGlb over a range-serving mock fetcher,
 *      then the rebuilt GLB parsed by the REAL GLTFLoader (through
 *      getLoader(), which also proves the meshopt decoder is wired):
 *      node A's geometry is byte-identical to the source, node B's buffer
 *      data is absent, and the wire cost is a fraction of the full file.
 *   5. THE FALLBACKS — a server that ignores Range (200) hands back the FULL
 *      file; an HTML probe (historyApiFallback) bails without pretending the
 *      HTML is the asset.
 *
 * Mutation-checked: zeroing the out-of-span views, dropping the HTML guard,
 * or removing the re-base each fail distinct tests here.
 */
// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import {
  parseGlbContainer,
  parseGlbJson,
  computeNodeSpan,
  buildSparseGlb,
  fetchSparseModelGlb,
  type GlbJson,
  type RangeFetcher,
} from '../../../client/src/2-systems/gameplay/systems/assets/SparseGlbReader';
import { getLoader } from '../../../client/src/2-systems/gameplay/systems/assets/GltfModelCache';

const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

async function buildTwoNodeGlb(): Promise<{ glb: ArrayBuffer; sourcePositionsA: Float32Array }> {
  const geometryA = new THREE.BoxGeometry(1, 1, 1);
  const meshA = new THREE.Mesh(geometryA, new THREE.MeshLambertMaterial());
  meshA.name = 'NodeA';
  const meshB = new THREE.Mesh(new THREE.BoxGeometry(2, 3, 4), new THREE.MeshLambertMaterial());
  meshB.name = 'NodeB';
  const scene = new THREE.Scene();
  scene.add(meshA, meshB);

  const exporter = new GLTFExporter();
  const glb = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      scene,
      (result) => resolve(result as ArrayBuffer),
      (error) => reject(error instanceof Error ? error : new Error(String(error))),
      { binary: true },
    );
  });

  return { glb, sourcePositionsA: geometryA.attributes.position.array as Float32Array };
}

interface MockFetcher extends RangeFetcher {
  calls: string[];
}

/** Serves inclusive byte ranges with 206, or the whole file with 200 when asked to ignore ranges. */
function rangeFetcherFor(
  glb: ArrayBuffer,
  options: { honorRanges?: boolean; contentType?: string } = {},
): MockFetcher {
  const contentType = options.contentType ?? 'model/gltf-binary';
  const calls: string[] = [];
  const fetcher: MockFetcher = Object.assign(
    async (_url: string, init: RequestInit | undefined): Promise<Response> => {
      const range = String((init?.headers as Record<string, string> | undefined)?.['Range'] ?? '');
      calls.push(range);
      const match = /bytes=(\d+)-(\d+)/.exec(range);
      if (!options.honorRanges || !match) {
        return new Response(glb.slice(0), { status: 200, headers: { 'content-type': contentType } });
      }
      const start = Number(match[1]);
      const end = Number(match[2]);
      return new Response(glb.slice(start, end + 1), {
        status: 206,
        headers: { 'content-type': contentType },
      });
    },
    { calls },
  );
  return fetcher;
}

function chunkLayout(bytes: ArrayBuffer): { jsonOffset: number; jsonLength: number; binOffset: number; binLength: number } {
  const view = new DataView(bytes);
  expect(view.getUint32(0, true)).toBe(0x46546c67);
  let offset = 12;
  let jsonOffset = -1;
  let jsonLength = -1;
  let binOffset = -1;
  let binLength = -1;
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    if (type === JSON_CHUNK) {
      jsonOffset = offset + 8;
      jsonLength = length;
    } else if (type === BIN_CHUNK) {
      binOffset = offset + 8;
      binLength = length;
    }
    offset += 8 + length;
  }
  return { jsonOffset, jsonLength, binOffset, binLength };
}

describe('SparseGlbReader — container arithmetic', () => {
  it('parses a real exported GLB: JSON at 20, BIN right after it, read == derived', async () => {
    const { glb } = await buildTwoNodeGlb();
    const container = parseGlbContainer(glb);
    expect(container.jsonOffset).toBe(20);
    // The spec guarantees the BIN chunk starts immediately after the JSON
    // chunk — its PAYLOAD starts one 8-byte chunk header later, which is the
    // convention `binOffset` follows in both its read and derived form (this
    // is exactly what the 64-byte probe, which cannot see the BIN header,
    // relies on).
    expect(container.binOffset).toBe(20 + container.jsonLength + 8);
    const probed = parseGlbContainer(glb.slice(0, 64));
    expect(probed.binOffset).toBe(container.binOffset);
    expect(probed.jsonLength).toBe(container.jsonLength);
    // The BIN payload reaches the end of the file.
    expect(container.binLength!).toBeGreaterThan(0);
    expect(container.binOffset + container.binLength!).toBe(glb.byteLength);
    // `totalLength` is the header's own claim and the r152 GLTFExporter
    // UNDERSTATES it (observed: it writes the BIN payload's start, not the
    // file end — header N, file N + binLength). It is diagnostics only; the
    // span math comes from the bufferViews, never from it.
    expect(container.totalLength).toBeGreaterThanOrEqual(container.jsonOffset + container.jsonLength);
  });
});

describe('SparseGlbReader — span computation', () => {
  it('computes the span for NodeA from a real packed file', async () => {
    const { glb } = await buildTwoNodeGlb();
    const container = parseGlbContainer(glb);
    const json = parseGlbJson(glb.slice(container.jsonOffset, container.jsonOffset + container.jsonLength));
    const span = computeNodeSpan(json, 'NodeA');
    if ('bail' in span) throw new Error(`unexpected bail: ${span.bail}`);
    expect(span.neededViews.size).toBeGreaterThan(0);
    expect(span.spanEnd).toBeGreaterThan(span.spanStart);
    // The span must be smaller than the whole BIN chunk: node B's data is not
    // in it.
    expect(span.spanEnd - span.spanStart).toBeLessThan(container.binLength!);
  });

  it('bails with a reason on unknown extensionsRequired', () => {
    const json: GlbJson = {
      asset: { extensionsRequired: ['KHR_unheard_of'] },
      nodes: [{ name: 'NodeA', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 8 }],
      buffers: [{ byteLength: 8 }],
    };
    const span = computeNodeSpan(json, 'NodeA');
    expect('bail' in span).toBe(true);
    if ('bail' in span) expect(span.bail).toContain('KHR_unheard_of');
  });

  it('bails on a missing node and on a node with no buffer data', () => {
    const json: GlbJson = {
      nodes: [{ name: 'Empty' }, { name: 'Holder', children: [0] }],
    };
    expect('bail' in computeNodeSpan(json, 'Ghost')).toBe(true);
    const span = computeNodeSpan(json, 'Empty');
    expect('bail' in span).toBe(true);
    if ('bail' in span) expect(span.bail).toContain('no buffer data');
  });

  it('bails on a multi-buffer file (the span math assumes one BIN chunk)', () => {
    const json: GlbJson = {
      nodes: [{ name: 'NodeA', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0 }],
      bufferViews: [{ buffer: 1, byteOffset: 0, byteLength: 8 }],
      buffers: [{ byteLength: 8 }, { byteLength: 8 }],
    };
    const span = computeNodeSpan(json, 'NodeA');
    expect('bail' in span).toBe(true);
    if ('bail' in span) expect(span.bail).toContain('multi-buffer');
  });
});

describe('SparseGlbReader — rebuild', () => {
  it('re-bases in-span views, zeroes out-of-span views, and keeps buffers in agreement', async () => {
    const { glb } = await buildTwoNodeGlb();
    const container = parseGlbContainer(glb);
    const json = parseGlbJson(glb.slice(container.jsonOffset, container.jsonOffset + container.jsonLength));
    const span = computeNodeSpan(json, 'NodeA');
    if ('bail' in span) throw new Error(`unexpected bail: ${span.bail}`);

    const spanBytes = glb.slice(container.binOffset! + span.spanStart, container.binOffset! + span.spanEnd);
    const rebuilt = buildSparseGlb(json, [], span.spanStart, spanBytes);

    const layout = chunkLayout(rebuilt);
    // The BIN chunk is exactly the span.
    expect(layout.binLength).toBe(spanBytes.byteLength);
    // buffers[0].byteLength agrees with the BIN chunk (spec-clean, not just
    // loader-tolerated).
    const rebuiltJson = parseGlbJson(rebuilt.slice(layout.jsonOffset, layout.jsonOffset + layout.jsonLength));
    expect(rebuiltJson.buffers?.[0]?.byteLength).toBe(spanBytes.byteLength);

    // Every view fully inside the span is re-based to an offset < span length.
    let sawRebased = false;
    let sawZeroed = false;
    rebuiltJson.bufferViews?.forEach((view, index) => {
      const original = json.bufferViews?.[index];
      if (!view || !original) return;
      const originalStart = original.byteOffset ?? 0;
      const inSpan = originalStart >= span.spanStart && originalStart + original.byteLength <= span.spanEnd;
      if (inSpan) {
        expect(view.byteOffset).toBe(originalStart - span.spanStart);
        expect(view.byteLength).toBe(original.byteLength);
        sawRebased = true;
      } else {
        expect(view.byteLength).toBe(0);
        sawZeroed = true;
      }
    });
    expect(sawRebased).toBe(true);
    // Node B's views exist in the JSON but carry no data.
    expect(sawZeroed).toBe(true);
    // And the accessors that pointed at zeroed views carry count 0:
    // GLTFLoader reads `count` ELEMENTS out of the view's bytes, so a
    // zero-byte view with a nonzero count is a RangeError, not an empty
    // attribute.
    let zeroedAccessors = 0;
    rebuiltJson.accessors?.forEach((accessor) => {
      const view = accessor.bufferView !== undefined ? rebuiltJson.bufferViews?.[accessor.bufferView] : undefined;
      if (view && view.byteLength === 0) {
        expect(accessor.count).toBe(0);
        zeroedAccessors += 1;
      }
    });
    expect(zeroedAccessors).toBeGreaterThan(0);
  });
});

describe('SparseGlbReader — round trip through the real GLTFLoader', () => {
  it('extracts NodeA over ranged requests; the reparse succeeds with identical geometry', async () => {
    const { glb, sourcePositionsA } = await buildTwoNodeGlb();
    const fetcher = rangeFetcherFor(glb, { honorRanges: true });

    const result = await fetchSparseModelGlb('glb://pack/all_models.glb', 'NodeA', fetcher);
    if (result.glb === null) throw new Error(`sparse extraction bailed: ${result.bail}`);
    // Wire cost is a fraction of the full file.
    expect(result.spanBytes!).toBeLessThan(result.fullBytes!);
    expect(result.fullBytes).toBe(glb.byteLength);
    // The node's bytes were not handed to the range server out of thin air:
    // the probe, JSON chunk and BIN span each hit it once.
    expect(fetcher.calls).toHaveLength(3);

    // The REAL loader parses the rebuilt GLB (and getLoader() proves the
    // meshopt decoder is wired alongside it).
    const parser = await getLoader();
    const parsed = await parser.parseAsync(result.glb, 'test.glb');
    const nodeA = parsed.scene.getObjectByName('NodeA') as THREE.Mesh | undefined;
    expect(nodeA).toBeDefined();
    const positions = nodeA!.geometry.attributes.position;
    expect(positions.count).toBe(sourcePositionsA.length / 3);
    const parsedPositions = positions.array as Float32Array;
    for (let i = 0; i < sourcePositionsA.length; i += 1) {
      expect(Math.abs(parsedPositions[i] - sourcePositionsA[i])).toBeLessThan(1e-5);
    }

    // The containment property: node B's buffer data is NOT in the file.
    const nodeB = parsed.scene.getObjectByName('NodeB') as THREE.Mesh | undefined;
    if (nodeB && nodeB.geometry.attributes.position) {
      expect(nodeB.geometry.attributes.position.count).toBe(0);
    }
  }, 30_000);
});

describe('SparseGlbReader — fallbacks', () => {
  it('returns the FULL file when the server ignores Range (200)', async () => {
    const { glb } = await buildTwoNodeGlb();
    const fetcher = rangeFetcherFor(glb, { honorRanges: false });
    const result = await fetchSparseModelGlb('glb://pack/all_models.glb', 'NodeA', fetcher);
    expect(result.glb).toBeNull();
    expect(result.full).not.toBeNull();
    expect(result.full!.byteLength).toBe(glb.byteLength);
    expect(result.bail).toContain('does not answer ranges');
  });

  it('bails on an HTML probe instead of pretending it is the asset (historyApiFallback)', async () => {
    const fetcher: RangeFetcher = async () =>
      new Response('<!DOCTYPE html><html><body>index</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    const result = await fetchSparseModelGlb('glb://pack/all_models.glb', 'NodeA', fetcher);
    expect(result.glb).toBeNull();
    // The HTML must NOT come back as `full` — a caller that trusts `full`
    // would feed markup to the GLB parser.
    expect(result.full).toBeNull();
    expect(result.bail).toContain('text/html');
  });
});

describe('SparseGlbReader — decoder wiring', () => {
  it('getLoader() wires the meshopt decoder', async () => {
    const parser = await getLoader();
    expect((parser as unknown as { meshoptDecoder?: unknown }).meshoptDecoder).toBeTruthy();
  });
});
