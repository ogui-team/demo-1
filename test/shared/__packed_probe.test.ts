// Throwaway probe: does the packed GLB parse with named children? Deleted after use.
import { describe, it } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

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
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonChunkLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(jsonBytes, 20);
  for (let i = 0; i < jsonPadding; i += 1) bytes[20 + jsonBytes.length + i] = 0x20;
  if (hasBinary) {
    const offset = 20 + jsonChunkLength;
    view.setUint32(offset, binChunkLength, true);
    view.setUint32(offset + 4, 0x004e4942, true);
    bytes.set(binary, offset + 8);
  }
  return buffer;
}

describe('probe', () => {
  it('parses a packed GLB with named children', async () => {
    const gltf = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'rig_walker', children: [1] }, { name: 'Bone', rotation: [0, 0, 0, 1] }],
    };
    const buffer = buildGlb(gltf, new Uint8Array(0));
    const loader = new GLTFLoader();
    const parsed = await loader.parseAsync(buffer, '');
    const names: string[] = [];
    parsed.scene.traverse((o: THREE.Object3D) => names.push(o.name || o.type));
    console.log('PROBE scene children:', parsed.scene.children.map((c) => c.name || c.type), 'names:', names);
    console.log('PROBE found rig_walker:', parsed.scene.getObjectByName('rig_walker') !== undefined);
  });
});