import * as THREE from 'three';
import { createBestAvailableInstance, hasLoadedGltfModel } from '../../../2-systems/gameplay/systems/assets/GltfModelCache';

export interface PreviewRenderData {
  meshType: string;
  color: number;
  geometry: Record<string, unknown>;
}

export function createPreviewCamera(canvas: HTMLCanvasElement): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(40, canvas.width / canvas.height, 0.1, 100);
  camera.position.set(0, 1.4, 3.2);
  camera.lookAt(0, 0.7, 0);
  return camera;
}

export function addStandardPreviewLights(scene: THREE.Scene): void {
  const ambientLight = new THREE.HemisphereLight(0xffffff, 0x111122, 0.35);
  const keyLight = new THREE.DirectionalLight(0xffffff, 0.95);
  keyLight.position.set(2.5, 3.0, 2.5);
  keyLight.castShadow = false;

  const fillLight = new THREE.DirectionalLight(0x9fb8ff, 0.35);
  fillLight.position.set(-1.8, 1.6, 2.2);

  const rimLight = new THREE.DirectionalLight(0x7a8cff, 0.35);
  rimLight.position.set(-1.5, 2.2, -2.5);

  scene.add(ambientLight, keyLight, fillLight, rimLight);
}

export function addPreviewGround(scene: THREE.Scene): void {
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 20),
    new THREE.MeshStandardMaterial({
      color: 0x0c1018,
      roughness: 0.8,
      metalness: 0.0,
      opacity: 0.9,
      transparent: true,
    }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.01;
  ground.receiveShadow = true;
  scene.add(ground);
}

function createPreviewMaterial(color: THREE.Color): THREE.MeshStandardMaterial {
  const brightness = color.r * 0.299 + color.g * 0.587 + color.b * 0.114;
  const emissive = brightness < 0.25 ? new THREE.Color(0x202838) : new THREE.Color(0x0a0a0a);
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.35,
    metalness: 0.2,
    emissive,
    emissiveIntensity: 0.08,
    flatShading: true,
  });
}

/**
 * The asset key this preview is waiting on, or null if it is not waiting.
 *
 * A `custom` build returns null until the `.glb` is in `GltfModelCache` — the
 * cache the world draws from. The card has to be able to tell a WAIT from a
 * MISS: a wait must re-render when the load lands, a miss should stay a glyph.
 * Without that distinction every model prop sat on its glyph forever while the
 * world showed the model, because a thumbnail is rendered once, at card
 * creation, and nothing drew it again except a hover.
 */
export function pendingPreviewAssetKey(renderData: PreviewRenderData): string | null {
  if (renderData.meshType !== 'custom') return null;
  const assetKey = String(renderData.geometry.assetKey ?? '');
  if (!assetKey) return null;
  return hasLoadedGltfModel(assetKey) ? null : assetKey;
}

export function buildRenderDataPreview(renderData: PreviewRenderData): THREE.Object3D | null {
  if (renderData.meshType === 'custom') {
    const assetKey = String(renderData.geometry.assetKey ?? '');
    if (!assetKey) return null;
    // THE SAME CALL THE RENDERER MAKES, ON PURPOSE.
    //
    // This used to resolve through `AssetRegistry.createInstance` alone, which
    // reads `AssetLoader`/templates. The world draws through
    // `createBestAvailableInstance`, which prefers `GltfModelCache` and only then
    // falls back to the registry. Two different answers to "which body is this
    // key", so a card could show a colourful procedural body while the placed
    // prefab showed the flat-coloured `.glb` (or a wireframe box while the file
    // was still arriving) — and the user reads that as "textured in the library,
    // not in the game".
    //
    // One rule, called by both. The load it kicks off is a bonus: it is the same
    // fetch the placement would have made, and a hover re-renders this card.
    return createBestAvailableInstance(assetKey);
  }

  const color = new THREE.Color(renderData.color ?? 0x888888);
  const material = createPreviewMaterial(color);
  switch (renderData.meshType) {
    case 'composite': {
      const group = new THREE.Group();
      const parts = Array.isArray(renderData.geometry.compositeParts)
        ? renderData.geometry.compositeParts as Array<Record<string, unknown>>
        : [];
      for (const part of parts) {
        const meshType = String(part.meshType ?? part.type ?? 'box');
        const partData: PreviewRenderData = {
          meshType,
          color: typeof part.color === 'number'
            ? part.color
            : part.color
              ? new THREE.Color(String(part.color)).getHex()
              : renderData.color,
          geometry: part as Record<string, unknown>,
        };
        const partObject = buildRenderDataPreview(partData);
        if (!partObject) continue;
        if (Array.isArray(part.position) && part.position.length >= 3) {
          partObject.position.set(
            Number(part.position[0]) || 0,
            Number(part.position[1]) || 0,
            Number(part.position[2]) || 0,
          );
        }
        if (Array.isArray(part.rotation) && part.rotation.length >= 3) {
          partObject.rotation.set(
            Number(part.rotation[0]) || 0,
            Number(part.rotation[1]) || 0,
            Number(part.rotation[2]) || 0,
          );
        }
        group.add(partObject);
      }
      return group.children.length ? group : null;
    }
    case 'box': {
      const scale = Array.isArray(renderData.geometry.scale) ? renderData.geometry.scale : undefined;
      const width = Number(renderData.geometry.width ?? scale?.[0] ?? 1);
      const height = Number(renderData.geometry.height ?? scale?.[1] ?? 1);
      const depth = Number(renderData.geometry.depth ?? scale?.[2] ?? 1);
      const geometry = new THREE.BoxGeometry(width, height, depth);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    }
    case 'wedge': {
      const width = Number(renderData.geometry.width ?? 1);
      const height = Number(renderData.geometry.height ?? 1);
      const depth = Number(renderData.geometry.depth ?? 1);
      const halfWidth = width * 0.5;
      const halfHeight = height * 0.5;
      const halfDepth = depth * 0.5;
      const positions = new Float32Array([
        -halfWidth, -halfHeight, -halfDepth,
         halfWidth, -halfHeight, -halfDepth,
         halfWidth, -halfHeight,  halfDepth,
        -halfWidth, -halfHeight,  halfDepth,
        -halfWidth,  halfHeight,  halfDepth,
         halfWidth,  halfHeight,  halfDepth,
      ]);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setIndex([0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 5, 4, 3, 4, 5, 3, 5, 2, 0, 4, 3, 1, 2, 5]);
      geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    }
    case 'sphere': {
      const scale = Array.isArray(renderData.geometry.scale) ? renderData.geometry.scale : undefined;
      const radius = Number(renderData.geometry.radius ?? scale?.[0] ?? 0.8);
      const segments = Number(renderData.geometry.segments ?? 24);
      const geometry = new THREE.SphereGeometry(radius, segments, segments);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    }
    case 'cylinder': {
      const scale = Array.isArray(renderData.geometry.scale) ? renderData.geometry.scale : undefined;
      const radiusTop = Number(renderData.geometry.radiusTop ?? renderData.geometry.radius ?? scale?.[0] ?? 0.2);
      const radiusBottom = Number(renderData.geometry.radiusBottom ?? renderData.geometry.radius ?? scale?.[0] ?? 0.2);
      const height = Number(renderData.geometry.height ?? scale?.[1] ?? 1);
      const radialSegments = Number(renderData.geometry.segments ?? 16);
      const geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    }
    case 'cone': {
      const scale = Array.isArray(renderData.geometry.scale) ? renderData.geometry.scale : undefined;
      const radius = Number(renderData.geometry.radius ?? scale?.[0] ?? 0.4);
      const height = Number(renderData.geometry.height ?? scale?.[1] ?? 1);
      const radialSegments = Number(renderData.geometry.segments ?? 16);
      const geometry = new THREE.ConeGeometry(radius, height, radialSegments);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    }
    case 'plane': {
      const width = Number(renderData.geometry.width ?? 2);
      const height = Number(renderData.geometry.height ?? 2);
      const geometry = new THREE.PlaneGeometry(width, height);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.05;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    }
    case 'capsule': {
      const radius = Number(renderData.geometry.radius ?? 0.4);
      const height = Number(renderData.geometry.height ?? 1.2);
      let geometry: THREE.BufferGeometry;
      try {
        geometry = new THREE.CapsuleGeometry(radius, Math.max(0, height - radius * 2), 4, 12);
      } catch {
        geometry = new THREE.BoxGeometry(radius * 2, height, radius * 2);
      }
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    }
    default:
      material.dispose();
      return null;
  }
}
