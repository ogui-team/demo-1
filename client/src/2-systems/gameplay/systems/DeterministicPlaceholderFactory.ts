import * as THREE from 'three';

const FNV_OFFSET_BASIS = 2166136261;
const FNV_PRIME = 16777619;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function getSubtleCrypto(): Promise<SubtleCrypto> {
  const globalCrypto = (globalThis as any).crypto;
  if (globalCrypto?.subtle) return globalCrypto.subtle;

  throw new Error('SHA-256 is not available in this environment');
}

export async function sha256Hash(data: ArrayBuffer | Blob): Promise<string> {
  const buffer = data instanceof Blob ? await data.arrayBuffer() : data;
  const subtle = await getSubtleCrypto();
  const digest = await subtle.digest('SHA-256', buffer);
  return bytesToHex(new Uint8Array(digest));
}

export function createContentAddressedAssetId(hash: string): string {
  return `asset-${hash.slice(0, 16)}`;
}

function createStableSeed(value: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash;
}

function nextSeed(seed: number): number {
  return (Math.imul(seed, 1664525) + 1013904223) >>> 0;
}

function pickInt(seed: number, min: number, maxInclusive: number): number {
  return min + (seed % (maxInclusive - min + 1));
}

function colorFromSeed(seed: number): number {
  const r = 80 + ((seed >> 8) & 0x5f);
  const g = 80 + ((seed >> 16) & 0x5f);
  const b = 80 + ((seed >> 24) & 0x5f);
  return (r << 16) | (g << 8) | b;
}

export function createDeterministicPlaceholder(assetId: string): THREE.Group {
  const seed = createStableSeed(assetId);
  const shapeType = seed % 3;
  const width = pickInt(nextSeed(seed), 1, 3);
  const height = pickInt(nextSeed(seed + 1), 1, 4);
  const depth = pickInt(nextSeed(seed + 2), 1, 3);
  const color = colorFromSeed(seed);

  const material = new THREE.MeshBasicMaterial({
    color,
    wireframe: true,
  });

  let mesh: THREE.Mesh;
  if (shapeType === 0) {
    mesh = new THREE.Mesh(
      new THREE.BoxGeometry(width, height, depth, 1, 1, 1),
      material,
    );
  } else if (shapeType === 1) {
    mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.4 + (width * 0.15), 0.4 + (depth * 0.15), height, 8, 1, true),
      material,
    );
  } else {
    mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.5 + (Math.min(width, depth) * 0.15), 12, 10),
      material,
    );
  }

  mesh.name = `${assetId}-placeholder-mesh`;
  mesh.userData = {
    placeholderAssetId: assetId,
    placeholder: true,
  };
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const root = new THREE.Group();
  root.name = `${assetId}-placeholder`;
  root.userData = {
    placeholderAssetId: assetId,
    placeholder: true,
  };
  root.add(mesh);

  return root;
}

export function createPlaceholderGLTF(assetId: string): { scene: THREE.Group; scenes: THREE.Group[]; animations: any[]; parser: null; cameras: any[]; asset: { version: string }; userData: Record<string, unknown> } {
  const scene = createDeterministicPlaceholder(assetId);
  return {
    scene,
    scenes: [scene],
    animations: [],
    parser: null,
    cameras: [],
    asset: { version: '2.0' },
    userData: {},
  };
}
