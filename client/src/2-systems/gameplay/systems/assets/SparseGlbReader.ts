/**
 * SparseGlbReader — read ONE model out of the packed GLB without its bytes.
 *
 * THE PROBLEM THIS SOLVES
 * -----------------------
 * The packed model layout collapsed 106 per-key requests into ONE request for
 * `all_models.glb` — at the price of every client downloading EVERY model's
 * bytes to extract ONE node. The packed file grows with the content; the
 * first model a player needs should not cost the whole pack.
 *
 * A `.glb` is a container: a JSON chunk (the scene graph, a few KB) and a BIN
 * chunk (every buffer, megabytes). The JSON names bufferViews; a node's
 * geometry touches only the bufferViews its accessors reference. So the
 * answer is three ranged requests instead of one full download:
 *
 *   1. `Range: bytes=0-63`  → the GLB header + the JSON chunk's length.
 *   2. `Range: bytes=20-…`  → the JSON chunk itself.
 *   3. `Range: bytes=a-b`   → the union span of the bufferViews the node
 *      (and its node-local animations) actually reference.
 *
 * The reader then REBUILDS a minimal `.glb` — original JSON minus
 * animations that leave the span, bufferViews re-offset into the span, BIN
 * chunk = the fetched span — and hands it to the normal GLTFLoader. The
 * loader never learns that bytes are missing.
 *
 * WHY IT FALLS BACK, LOUDLY AND OFTEN
 * -----------------------------------
 * This module answers null for anything it cannot PROVE safe: HTTP 200
 * instead of 206 (no range support), skins, buffer-based images, sparse
 * accessors, required extensions it does not understand, animations whose
 * channels target other nodes. Every bail returns the caller to the
 * existing full-bytes path — a slower correct answer, never a wrong one.
 *
 * LAYERING: `2-systems/gameplay/systems/assets`, same as `GltfModelCache`.
 * No THREE import — this is pure container arithmetic, testable without a
 * renderer.
 */

/** The 12-byte GLB header + one chunk header, the minimum the probe must return. */
const GLB_HEADER_BYTES = 20;

const GLB_MAGIC = 0x46546c67; // 'glTF'
const JSON_CHUNK_TYPE = 0x4e4f534a; // 'JSON'
const BIN_CHUNK_TYPE = 0x004e4942; // 'BIN'

/** A chunk record is an 8-byte header (length, type) followed by its payload. */
const CHUNK_HEADER_BYTES = 8;

/** Extensions this reader can rebuild verbatim. Anything else bails. */
const SUPPORTED_EXTENSIONS = new Set<string>();

/** A minimal slice of the glTF 2.0 JSON this reader walks. */
export interface GlbJson {
  asset?: { version?: string; extensionsRequired?: string[]; extensionsUsed?: string[] };
  nodes?: Array<{ name?: string; mesh?: number; skin?: number; children?: number[] }>;
  meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, number>; indices?: number; mode?: number }> }>;
  accessors?: Array<{ bufferView?: number; sparse?: unknown; componentType?: number; count?: number }>;
  bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number }>;
  buffers?: Array<{ byteLength: number }>;
  images?: Array<{ bufferView?: number; uri?: string }>;
  textures?: Array<{ source?: number }>;
  materials?: Array<Record<string, unknown>>;
  animations?: Array<{
    name?: string;
    channels?: Array<{ sampler: number; target?: { node?: number } }>;
    samplers?: Array<{ input: number; output: number }>;
  }>;
}

export interface GlbContainer {
  /** Absolute byte offset of the JSON chunk's payload. */
  jsonOffset: number;
  jsonLength: number;
  /**
   * Absolute byte offset of the BIN chunk's payload — read when the BIN
   * header was inside the prefix, otherwise DERIVED (`jsonOffset +
   * jsonLength`, the spec guarantees BIN follows JSON immediately).
   */
  binOffset: number;
  /** BIN chunk length, or null when its header was not inside the prefix. Diagnostics only. */
  binLength: number | null;
  /** Total GLB length per the header — the number a full download would cost. */
  totalLength: number;
}

export interface SparseExtraction {
  /** Rebuilt minimal GLB, parseable by GLTFLoader. */
  glb: ArrayBuffer;
  /** Byte count that came over the wire for the BIN span (diagnostics). */
  spanBytes: number;
  /** How many bytes the full file would have cost (diagnostics). */
  fullBytes: number;
}

/**
 * Parses the container structure from the file's first bytes.
 *
 * Designed for the 64-byte probe: the JSON chunk's header always sits inside
 * it (it starts at byte 20), but the BIN chunk's header does NOT — a pack
 * JSON is kilobytes. So `binOffset` is READ when the BIN header is inside
 * the prefix, and otherwise DERIVED as `jsonOffset + jsonLength`: the GLB
 * spec guarantees the BIN chunk starts immediately after the JSON chunk.
 * `binLength` stays null when unreadable (it is diagnostics only — the span
 * math comes from the bufferViews, never from it).
 */
export function parseGlbContainer(prefix: ArrayBuffer): GlbContainer {
  const view = new DataView(prefix);
  if (prefix.byteLength < GLB_HEADER_BYTES) {
    throw new Error(`GLB prefix too short: ${prefix.byteLength} bytes`);
  }
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('Not a GLB (bad magic)');
  }
  if (view.getUint32(4, true) !== 2) {
    throw new Error(`Unsupported GLB version ${view.getUint32(4, true)}`);
  }
  const totalLength = view.getUint32(8, true);

  let offset = 12;
  let jsonOffset: number | null = null;
  let jsonLength = 0;
  let binOffsetRead: number | null = null;
  let binLength: number | null = null;

  while (offset + 8 <= prefix.byteLength && (jsonOffset === null || binOffsetRead === null)) {
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    if (chunkType === JSON_CHUNK_TYPE && jsonOffset === null) {
      jsonOffset = offset + 8;
      jsonLength = chunkLength;
    } else if (chunkType === BIN_CHUNK_TYPE && binOffsetRead === null) {
      binOffsetRead = offset + 8;
      binLength = chunkLength;
    }
    offset += 8 + chunkLength;
  }

  if (jsonOffset === null) {
    throw new Error('GLB has no JSON chunk');
  }
  // Derived before read: both answers must be the same number, and the read
  // one proves the derivation (asserted by the container test). The derived
  // form skips the BIN chunk's own 8-byte header — `binOffset` is the
  // PAYLOAD's first byte, same convention the read form follows.
  const binOffset = binOffsetRead ?? jsonOffset + jsonLength + CHUNK_HEADER_BYTES;
  return { jsonOffset, jsonLength, binOffset, binLength, totalLength };
}

export function parseGlbJson(jsonBytes: ArrayBuffer): GlbJson {
  const text = new TextDecoder('utf-8').decode(new Uint8Array(jsonBytes, 0, jsonBytes.byteLength));
  return JSON.parse(text) as GlbJson;
}

/** Collects the indices of `node`'s subtree (inclusive). */
function collectSubtree(json: GlbJson, nodeIndex: number, out: Set<number>): void {
  if (out.has(nodeIndex)) return;
  out.add(nodeIndex);
  const node = json.nodes?.[nodeIndex];
  if (node?.children) {
    for (const child of node.children) collectSubtree(json, child, out);
  }
}

/**
 * Computes the BIN span a node needs, or null with a reason when the node
 * cannot be extracted safely.
 *
 * Included:
 *   - the node's subtree's meshes: attribute + index accessors → bufferViews
 *   - animations whose channels ALL target nodes of this subtree (their
 *     sampler input/output accessors → bufferViews), so node-local clips
 *     survive extraction instead of silently vanishing
 *
 * Bail (null):
 *   - unknown extensions required
 *   - skins (joint hierarchy data lives outside the span)
 *   - images backed by bufferViews (texture bytes outside the span)
 *   - sparse accessors (their data lives in separate bufferViews)
 *   - animations with channels outside the subtree (their accessors would
 *     reference bytes we did not fetch)
 */
export function computeNodeSpan(
  json: GlbJson,
  nodeName: string,
): { spanStart: number; spanEnd: number; neededViews: Set<number> } | { bail: string } {
  const required = json.asset?.extensionsRequired ?? [];
  const unsupported = required.filter((ext) => !SUPPORTED_EXTENSIONS.has(ext));
  if (unsupported.length > 0) {
    return { bail: `unsupported extensionsRequired: ${unsupported.join(', ')}` };
  }

  const nodeIndex = json.nodes?.findIndex((n) => n.name === nodeName) ?? -1;
  if (nodeIndex < 0) {
    return { bail: `node '${nodeName}' not found` };
  }

  const subtree = new Set<number>();
  collectSubtree(json, nodeIndex, subtree);

  for (const index of subtree) {
    const node = json.nodes?.[index];
    if (node === undefined) continue;
    if (node.skin !== undefined) {
      return { bail: `node '${nodeName}' subtree has a skin (index ${index})` };
    }
    if (node.mesh === undefined) continue;
    const mesh = json.meshes?.[node.mesh];
    for (const prim of mesh?.primitives ?? []) {
      for (const accessorIndex of Object.values(prim.attributes ?? {})) {
        const accessor = json.accessors?.[accessorIndex];
        if (!accessor) return { bail: 'primitive references a missing accessor' };
        if (accessor.sparse) return { bail: 'sparse accessor not supported' };
        if (accessor.bufferView !== undefined) {
          const view = json.bufferViews?.[accessor.bufferView];
          if (!view) return { bail: 'accessor references a missing bufferView' };
        }
      }
      if (prim.indices !== undefined) {
        const accessor = json.accessors?.[prim.indices];
        if (!accessor) return { bail: 'indices reference a missing accessor' };
        if (accessor.sparse) return { bail: 'sparse index accessor not supported' };
        if (accessor.bufferView !== undefined) {
          const view = json.bufferViews?.[accessor.bufferView];
          if (!view) return { bail: 'index accessor references a missing bufferView' };
        }
      }
    }
  }

  // Images referenced by this subtree's materials must not be buffer-backed.
  const usedTextureImages = new Set<number>();
  for (const material of json.materials ?? []) {
    for (const value of Object.values(material)) {
      if (value && typeof value === 'object' && 'index' in (value as Record<string, unknown>)) {
        const textureIndex = (value as { index: number }).index;
        const source = json.textures?.[textureIndex]?.source;
        if (source !== undefined) usedTextureImages.add(source);
      }
    }
  }
  for (const imageIndex of usedTextureImages) {
    if (json.images?.[imageIndex]?.bufferView !== undefined) {
      return { bail: 'material texture is buffer-backed' };
    }
  }

  // Animations: keep only those whose channels stay inside the subtree.
  const animationViews = new Set<number>();
  const keptAnimations: number[] = [];
  const animations = json.animations ?? [];
  for (let a = 0; a < animations.length; a += 1) {
    const animation = animations[a];
    const channels = animation.channels ?? [];
    const inSubtree = channels.every((channel) => {
      const node = channel.target?.node;
      return node !== undefined && subtree.has(node);
    });
    if (!inSubtree) continue;
    keptAnimations.push(a);
    for (const sampler of animation.samplers ?? []) {
      for (const accessorIndex of [sampler.input, sampler.output]) {
        const accessor = json.accessors?.[accessorIndex];
        if (!accessor) return { bail: 'animation sampler references a missing accessor' };
        if (accessor.sparse) return { bail: 'sparse animation accessor not supported' };
        if (accessor.bufferView !== undefined) animationViews.add(accessor.bufferView);
      }
    }
  }

  const geometryViews = new Set<number>();
  for (const index of subtree) {
    const node = json.nodes?.[index];
    if (node?.mesh === undefined) continue;
    const mesh = json.meshes?.[node.mesh];
    for (const prim of mesh?.primitives ?? []) {
      for (const accessorIndex of Object.values(prim.attributes ?? {})) {
        const bufferView = json.accessors?.[accessorIndex]?.bufferView;
        if (bufferView !== undefined) geometryViews.add(bufferView);
      }
      if (prim.indices !== undefined) {
        const bufferView = json.accessors?.[prim.indices]?.bufferView;
        if (bufferView !== undefined) geometryViews.add(bufferView);
      }
    }
  }

  if (geometryViews.size === 0 && animationViews.size === 0) {
    return { bail: `node '${nodeName}' references no buffer data` };
  }

  const neededViews = new Set<number>([...geometryViews, ...animationViews]);
  const views = json.bufferViews ?? [];
  let spanStart = Number.POSITIVE_INFINITY;
  let spanEnd = 0;
  for (const viewIndex of neededViews) {
    const view = views[viewIndex];
    if (!view) return { bail: 'needed bufferView is missing' };
    // The span arithmetic assumes every view lives in the BIN chunk (buffer
    // 0). A GLB from GLTFExporter has exactly one buffer; a multi-buffer file
    // would need per-buffer offsets and fetches.
    if (view.buffer !== 0) {
      return { bail: 'multi-buffer GLB not supported' };
    }
    const start = view.byteOffset ?? 0;
    spanStart = Math.min(spanStart, start);
    spanEnd = Math.max(spanEnd, start + view.byteLength);
  }

  return { spanStart, spanEnd, neededViews };
}

/**
 * Rebuilds a minimal `.glb` covering only `span`.
 *
 * The JSON is carried over VERBATIM except four edits, and all four exist
 * so the loader can never read past the rebuilt BIN chunk:
 *
 *   1. Animations that leave the span are dropped.
 *   2. Every bufferView fully inside the span is re-based into it. A view
 *      OUTSIDE the span is zeroed (`byteOffset: 0, byteLength: 0`) — it
 *      still exists because accessors reference views by index and meshes
 *      of the pack's OTHER nodes reference those accessors.
 *   3. The accessors that reference zeroed views get `count: 0`. GLTFLoader
 *      reads `accessor.count` ELEMENTS out of the view's bytes, so a
 *      zero-byte view with a nonzero count is a RangeError ("Invalid typed
 *      array length"), not an empty attribute — zeroing only the views
 *      moves the failure from "silently wrong" to "loudly dead".
 *   4. `buffers[0].byteLength` is set to the span length, so the JSON and
 *      the BIN chunk agree instead of the JSON claiming the full file.
 *
 * Unused KEPT views never exist: every view the extracted mesh or a kept
 * animation needs is inside the span by construction (the span IS their
 * union), so re-basing covers everything the loader will actually read.
 */
export function buildSparseGlb(
  json: GlbJson,
  keptAnimationIndices: number[],
  spanStart: number,
  spanBytes: ArrayBuffer,
): ArrayBuffer {
  const rebuilt: Record<string, unknown> = { ...json } as Record<string, unknown>;
  if (json.animations) {
    rebuilt.animations = keptAnimationIndices.map((index) => json.animations?.[index]);
  }
  const spanStartOriginal = spanStart;
  const spanEndOriginal = spanStart + spanBytes.byteLength;
  const zeroedViewIndices = new Set<number>();
  const views = (json.bufferViews ?? []).slice();
  for (let i = 0; i < views.length; i += 1) {
    const view = views[i];
    if (!view) continue;
    const start = view.byteOffset ?? 0;
    const end = start + view.byteLength;
    if (start >= spanStartOriginal && end <= spanEndOriginal) {
      views[i] = { ...view, byteOffset: start - spanStartOriginal };
    } else {
      views[i] = { ...view, byteOffset: 0, byteLength: 0 };
      zeroedViewIndices.add(i);
    }
  }
  rebuilt.bufferViews = views;

  if (zeroedViewIndices.size > 0) {
    rebuilt.accessors = ((json.accessors ?? []).map((accessor) => {
      if (accessor && accessor.bufferView !== undefined && zeroedViewIndices.has(accessor.bufferView)) {
        return { ...accessor, count: 0 };
      }
      return accessor;
    }));
  }
  rebuilt.buffers = [{ byteLength: spanBytes.byteLength }];

  const jsonText = JSON.stringify(rebuilt);
  const jsonBytes = new TextEncoder().encode(jsonText);
  const jsonPadding = (4 - (jsonBytes.byteLength % 4)) % 4;
  const binPadding = (4 - (spanBytes.byteLength % 4)) % 4;
  const jsonChunkLength = jsonBytes.byteLength + jsonPadding;
  const binChunkLength = spanBytes.byteLength + binPadding;
  const totalLength = 12 + 8 + jsonChunkLength + 8 + binChunkLength;

  const out = new ArrayBuffer(totalLength);
  const outBytes = new Uint8Array(out);
  const outView = new DataView(out);

  outView.setUint32(0, GLB_MAGIC, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalLength, true);

  outView.setUint32(12, jsonChunkLength, true);
  outView.setUint32(16, JSON_CHUNK_TYPE, true);
  outBytes.set(jsonBytes, 20);
  for (let i = 0; i < jsonPadding; i += 1) {
    outBytes[20 + jsonBytes.byteLength + i] = 0x20; // spaces per spec
  }

  const binChunkHeader = 20 + jsonChunkLength;
  outView.setUint32(binChunkHeader, binChunkLength, true);
  outView.setUint32(binChunkHeader + 4, BIN_CHUNK_TYPE, true);
  outBytes.set(new Uint8Array(spanBytes), binChunkHeader + 8);

  return out;
}

/** How the reader's caller fetches bytes. */
export type RangeFetcher = (url: string, init: RequestInit | undefined) => Promise<Response>;

export interface SparseFetchResult {
  /** Rebuilt GLB when the sparse path succeeded. */
  glb: ArrayBuffer | null;
  /** Full file bytes when the server does not answer ranges. */
  full: ArrayBuffer | null;
  /** The bail reason when extraction was refused. */
  bail: string | null;
  /** Wire bytes the BIN span cost (success path only; diagnostics). */
  spanBytes?: number;
  /** Bytes the full file would have cost (success path only; diagnostics). */
  fullBytes?: number;
}

/**
 * Fetches `nodeName` out of the GLB at `url` with ranged requests.
 *
 * The fetcher abstraction keeps the budget/concurrency concern OUT of this
 * module — `GltfModelCache` passes its budget-backed fetcher, tests pass a
 * mock. Any failure inside the sparse path is a bail, never a throw: the
 * caller's fallback is the full-bytes path.
 */
export async function fetchSparseModelGlb(
  url: string,
  nodeName: string,
  fetcher: RangeFetcher,
): Promise<SparseFetchResult> {
  try {
    // Probe: header + both chunk headers when possible.
    const probe = await fetcher(url, { headers: { Range: 'bytes=0-63' } });
    if (!probe.ok) return { glb: null, full: null, bail: `probe HTTP ${probe.status}` };
    const isPartial = probe.status === 206;

    const prefix = await probe.arrayBuffer();

    // The HTML guard lives HERE too, not only in the caller's fetcher: a
    // text/html answer is never the asset, so it must not come back as
    // `full` either — a caller that trusts `full` would feed markup to the
    // GLB parser. (historyApiFallback answers HTTP 200 + text/html for a
    // missing file.)
    const probeContentType = probe.headers.get('content-type') ?? '';
    if (probeContentType.includes('text/html')) {
      return { glb: null, full: null, bail: 'probe answered with text/html (historyApiFallback)' };
    }

    if (!isPartial) {
      // Server ignored the Range header: the body may be the whole file, or
      // an HTML shell (guarded above). Either way the caller's full path
      // handles it.
      return { glb: null, full: prefix, bail: 'server does not answer ranges' };
    }

    const container = parseGlbContainer(prefix);

    const jsonStart = container.jsonOffset;
    const jsonEnd = container.jsonOffset + container.jsonLength - 1;
    const jsonRange = `bytes=${jsonStart}-${jsonEnd}`;
    const jsonResponse = await fetcher(url, { headers: { Range: jsonRange } });
    if (!jsonResponse.ok || jsonResponse.status !== 206) {
      return { glb: null, full: null, bail: `JSON chunk HTTP ${jsonResponse.status}` };
    }
    const jsonBytes = await jsonResponse.arrayBuffer();
    const json = parseGlbJson(jsonBytes);

    const span = computeNodeSpan(json, nodeName);
    if ('bail' in span) {
      return { glb: null, full: null, bail: span.bail };
    }

    const fetchStart = container.binOffset + span.spanStart;
    const fetchEnd = container.binOffset + span.spanEnd - 1;
    const binResponse = await fetcher(url, { headers: { Range: `bytes=${fetchStart}-${fetchEnd}` } });
    if (!binResponse.ok || binResponse.status !== 206) {
      return { glb: null, full: null, bail: `BIN span HTTP ${binResponse.status}` };
    }
    const spanBytes = await binResponse.arrayBuffer();

    const keptAnimations = keptAnimationIndicesForSpan(json, nodeName, span.spanStart, span.spanEnd);
    const glb = buildSparseGlb(json, keptAnimations, span.spanStart, spanBytes);
    return {
      glb,
      full: null,
      bail: null,
      spanBytes: spanBytes.byteLength,
      fullBytes: container.totalLength,
    };
  } catch (error: unknown) {
    return {
      glb: null,
      full: null,
      bail: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Which animations the rebuilt JSON keeps: those whose channels stay inside
 * the node subtree AND whose samplers' data lies inside the span.
 *
 * `computeNodeSpan` pre-computed this; it is recomputed here because the
 * kept set must be authoritative at BUILD time — the caller only carries
 * the span. Cheap: two passes over a few-KB JSON.
 */
function keptAnimationIndicesForSpan(json: GlbJson, nodeName: string, spanStart: number, spanEnd: number): number[] {
  const nodeIndex = json.nodes?.findIndex((n) => n.name === nodeName) ?? -1;
  if (nodeIndex < 0) return [];
  const subtree = new Set<number>();
  collectSubtree(json, nodeIndex, subtree);

  const kept: number[] = [];
  const animations = json.animations ?? [];
  for (let a = 0; a < animations.length; a += 1) {
    const animation = animations[a];
    const channels = animation.channels ?? [];
    if (!channels.every((channel) => channel.target?.node !== undefined && subtree.has(channel.target.node))) {
      continue;
    }
    const samplersInSpan = (animation.samplers ?? []).every((sampler) => {
      return [sampler.input, sampler.output].every((accessorIndex) => {
        const accessor = json.accessors?.[accessorIndex];
        if (!accessor || accessor.bufferView === undefined) return true; // no buffer data
        const view = json.bufferViews?.[accessor.bufferView];
        if (!view) return false;
        const start = view.byteOffset ?? 0;
        return start >= spanStart && start + view.byteLength <= spanEnd;
      });
    });
    if (samplersInSpan) kept.push(a);
  }
  return kept;
}
