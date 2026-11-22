/**
 * THE LOADER MUST KEEP `gltf.animations`.
 *
 * `GltfModelCache.buildPrototype` used to keep the parsed `.scene` and throw
 * the rest of the GLTF away — including the animation clips. A rig with a
 * walk cycle therefore loaded, rendered, animated its arms procedurally, and
 * had NO CLIP TO PLAY. Nothing said so: the model looked right, the arms
 * moved, the console was clean. The feature was not broken; it was absent.
 *
 * This suite builds a REAL `.glb` — header, JSON chunk, BIN chunk and all —
 * serves it through a stubbed `fetch`, and asserts that the clips come out
 * the other end. A real file, because a fake parser would only prove that a
 * fake parser's return value survives, which is a statement about the test.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  clearGltfModelCache,
  createGltfInstance,
  getAuthoredAnimationClips,
  loadGltfModel,
} from '../../../client/src/2-systems/gameplay/systems/assets/GltfModelCache';

/**
 * Builds a `.glb` from a glTF JSON and its binary chunk.
 *
 * The layout is the one the format specifies: a 12-byte header, then
 * length-prefixed chunks, each padded to four bytes — the JSON chunk with
 * spaces, the BIN chunk with zeros.
 */
function buildGlb(gltf: unknown, binary: Uint8Array): ArrayBuffer {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPadding = (4 - (jsonBytes.length % 4)) % 4;
  const jsonChunkLength = jsonBytes.length + jsonPadding;
  const binPadding = (4 - (binary.length % 4)) % 4;
  const binChunkLength = binary.length + binPadding;

  const hasBinary = binary.length > 0;
  const total = 12 + 8 + jsonChunkLength + (hasBinary ? 8 + binChunkLength : 0);

  const buffer = new ArrayBuffer(total);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true); // version
  view.setUint32(8, total, true);

  view.setUint32(12, jsonChunkLength, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  bytes.set(jsonBytes, 20);
  for (let i = 0; i < jsonPadding; i += 1) bytes[20 + jsonBytes.length + i] = 0x20;

  if (hasBinary) {
    const offset = 20 + jsonChunkLength;
    view.setUint32(offset, binChunkLength, true);
    view.setUint32(offset + 4, 0x004e4942, true); // 'BIN\0'
    bytes.set(binary, offset + 8);
  }

  return buffer;
}

/** A rig with one bone and one rotation animation, as a real `.glb`. */
function buildRigGlb(animationName = 'Walk'): ArrayBuffer {
  return buildGlb(buildRigGltf(animationName), buildRigBinary());
}

/** The rig's glTF JSON (without the binary — see buildRigBinary). */
function buildRigGltf(animationName = 'Walk'): Record<string, unknown> {
  return {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Root', children: [1] },
      { name: 'Bone', rotation: [0, 0, 0, 1] },
    ],
    animations: [
      {
        name: animationName,
        samplers: [{ input: 0, output: 1, interpolation: 'LINEAR' }],
        channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }],
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 2,
        type: 'SCALAR',
        min: [0],
        max: [1],
      },
      { bufferView: 1, componentType: 5126, count: 2, type: 'VEC4' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 8 },
      { buffer: 0, byteOffset: 8, byteLength: 32 },
    ],
    buffers: [{ byteLength: 40 }],
  };
}

function buildRigBinary(): Uint8Array {
  // Two keyframes: t=0 and t=1, with a quarter turn about Y.
  const times = new Float32Array([0, 1]);
  const rotations = new Float32Array([0, 0, 0, 1, 0, 0.7071068, 0, 0.7071068]);
  const binary = new Uint8Array(times.byteLength + rotations.byteLength);
  binary.set(new Uint8Array(times.buffer), 0);
  binary.set(new Uint8Array(rotations.buffer), times.byteLength);
  return binary;
}

/**
 * The rig wrapped in the PACKED format: one named child of the scene root,
 * named `key` — what the cache extracts by node name since the
 * packed-model migration (all_models.glb). The animation channel target
 * shifts by one to account for the wrapper node.
 */
function buildPackedRigGlb(key: string, animationName = 'Walk'): ArrayBuffer {
  const gltf = buildRigGltf(animationName) as {
    nodes: Array<Record<string, unknown>>;
    animations: Array<{ channels: Array<{ target: { node: number } }> }>;
  };
  // The wrapper takes node 0, so every rig node's child indices shift by one
  // (Root's children [1] must become [2] — without the shift Root points at
  // itself and the loader recurses until the stack dies).
  const nodes = [
    { name: key, children: [1] },
    ...gltf.nodes.map((node) => ({
      ...node,
      children: Array.isArray(node.children) ? node.children.map((child) => (child as number) + 1) : node.children,
    })),
  ];
  const channels = gltf.animations[0].channels.map((channel) => ({
    ...channel,
    target: { ...channel.target, node: channel.target.node + 1 },
  }));
  const packed = {
    ...gltf,
    scenes: [{ nodes: [0] }],
    nodes,
    animations: [{ ...gltf.animations[0], channels }],
  };
  return buildGlb(packed, buildRigBinary());
}

describe('GltfModelCache — the authored clips survive the loader', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearGltfModelCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    clearGltfModelCache();
  });

  it('keeps the glTF animations and publishes them on the instance', async () => {
    // The packed format: the rig as a named child of the scene root (the
    // cache extracts by node name since the packed-model migration).
    const glb = buildPackedRigGlb('rig_walker');
    globalThis.fetch = vi.fn(async () =>
      new Response(glb, { headers: { 'content-type': 'model/gltf-binary' } }),
    ) as unknown as typeof fetch;

    const entry = await loadGltfModel('rig_walker');
    expect(entry).not.toBeNull();

    const instance = createGltfInstance('rig_walker');
    expect(instance).not.toBeNull();

    // THE ASSERTION. The clips came out of the file and belong to the
    // instance. Before the fix the loader kept `.scene` and dropped the rest,
    // so this list was empty and every rig was silently unanimated.
    const clips = getAuthoredAnimationClips(instance!);
    expect(clips.length).toBe(1);
    expect(clips[0].name).toBe('Walk');
    expect(clips[0].duration).toBeCloseTo(1, 5);
    expect(clips[0].tracks.length).toBeGreaterThan(0);
  });

  it('gives every instance of a key the same clips, and the clips are playable', async () => {
    const glb = buildPackedRigGlb('rig_walker');
    globalThis.fetch = vi.fn(async () =>
      new Response(glb, { headers: { 'content-type': 'model/gltf-binary' } }),
    ) as unknown as typeof fetch;

    await loadGltfModel('rig_walker');

    const first = createGltfInstance('rig_walker');
    const second = createGltfInstance('rig_walker');
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    const firstClips = getAuthoredAnimationClips(first!);
    const secondClips = getAuthoredAnimationClips(second!);
    expect(firstClips.length).toBe(1);
    expect(secondClips.length).toBe(1);
    // The SAME clip object: a clip binds by name against whichever root the
    // mixer is given, so sharing it between instances is correct and copying
    // it per instance would be waste.
    expect(firstClips[0]).toBe(secondClips[0]);

    // And it really drives the instance's own bone — the clip is bound by
    // name, and the clone kept the names.
    const mixer = new THREE.AnimationMixer(first!);
    const action = mixer.clipAction(firstClips[0]);
    action.play();
    mixer.update(0.5);
    const bone = first!.getObjectByName('Bone');
    expect(bone).not.toBeUndefined();
    expect(bone!.quaternion.y).toBeGreaterThan(0);
  });

  it('answers empty for a model that was never loaded — the procedural default', () => {
    const procedural = new THREE.Group();
    expect(getAuthoredAnimationClips(procedural)).toEqual([]);
  });

  it('busts the URL with the content hash, so a re-authored file is not served from the cache', async () => {
    // The cache-bust used to be a literal `?v=1`, which is a bust that NEVER
    // invalidates anything: the same query on every request means the browser
    // may serve the file it already has. The bust is now the content hash of
    // the bytes last fetched, so a re-authored file asks for a DIFFERENT url.
    const urls: string[] = [];
    let body = buildPackedRigGlb('rig_busted', 'Walk');
    globalThis.fetch = vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response(body, { headers: { 'content-type': 'model/gltf-binary' } });
    }) as unknown as typeof fetch;

    await loadGltfModel('rig_busted');
    expect(urls.length).toBe(1);
    // The manifest cache is SHARED and persistent (the budget's, not the
    // model cache's): the first request may already carry the last known
    // hash from an earlier test — that IS the bust working. The property
    // that matters is the SECOND request's bust.
    // The model is re-authored and the cache is cleared, so it is fetched
    // again. The second request carries the hash of the FIRST file's bytes.
    clearGltfModelCache();
    body = buildPackedRigGlb('rig_busted', 'Run');
    await loadGltfModel('rig_busted');

    expect(urls.length).toBe(2);
    expect(urls[1]).toContain('?v=');
    expect(urls[1]).not.toBe(urls[0]);
  });
});
