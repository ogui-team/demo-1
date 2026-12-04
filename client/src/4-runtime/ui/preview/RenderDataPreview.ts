import * as THREE from 'three';
import { getEngineLogger } from '@engine/0-foundation/logging';
import { getPreviewModel, resolveModel } from '../../../2-systems/gameplay/systems/assets/GltfModelCache';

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

/**
 * Reframes the preview camera so the WHOLE object fits, whatever its size.
 *
 * The fixed `createPreviewCamera` pose (0, 1.4, 3.2) frames a ~1.6 m prop. A
 * 4 m castle battlement overflows it, so the card shows a close-up of the
 * middle — and as the hover loop rotates the object, different parts swing
 * through the frame and it reads as a "mashed mess". Fitting to the object's
 * bounding sphere keeps the whole silhouette visible at every rotation angle,
 * for a garland and a battlement alike.
 */
export function fitPreviewCameraToObject(
  camera: THREE.PerspectiveCamera,
  object: THREE.Object3D,
): void {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(0.1, sphere.radius);
  // Distance so the sphere fits the vertical FOV with a little padding.
  const fov = (camera.fov * Math.PI) / 180;
  const distance = (radius / Math.sin(fov / 2)) * 1.15;
  // Keep the same 3/4 viewing direction the fixed pose used.
  const dir = new THREE.Vector3(0, 0.35, 1).normalize();
  camera.position.copy(sphere.center).addScaledVector(dir, distance);
  camera.lookAt(sphere.center);
  camera.updateMatrixWorld(true);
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
  return resolveModel(assetKey).state === 'loading' ? assetKey : null;
}

/**
 * A Garry's Mod-style red 404 checkerboard, shown in the preview when an
 * authored `.glb` is not loaded.
 *
 * The renderer's procedural stand-in reads as a "buggy model" and hides which
 * assets are actually broken. This is unmistakable: a red/black checkerboard
 * slab with "404" so a missing or still-loading asset is obvious at a glance,
 * and the card re-renders once the real model lands.
 */
function create404Placeholder(): THREE.Object3D {
  const group = new THREE.Group();

  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const size = 16;
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#d32020' : '#1a1a1a';
        ctx.fillRect(x * size, y * size, size, size);
      }
    }
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 64px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('404', 64, 64);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;

  const material = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.6,
    metalness: 0.0,
    flatShading: true,
  });
  const slab = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 1.2), material);
  slab.castShadow = true;
  slab.receiveShadow = true;
  group.add(slab);
  return group;
}

const missingLogged = new Set<string>();

/**
 * A GREY "MISSING" slab for a key with no `.glb` AND no procedural template.
 * Distinct from the red 404 (still loading) and from a procedural stand-in
 * (which reads as a buggy model): a dangling key says so, once.
 */
function createMissingGlyph(key: string): THREE.Object3D {
  if (!missingLogged.has(key)) {
    missingLogged.add(key);
    getEngineLogger().warn('Render', `Missing model asset "${key}" — no .glb and no procedural template.`);
  }
  const group = new THREE.Group();
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#3a3a3a';
    ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = '#8a8a8a';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 4, 120, 120);
    ctx.fillStyle = '#c8c8c8';
    ctx.font = 'bold 22px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('MISSING', 64, 64);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  const material = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.85, flatShading: true });
  const slab = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 1.2), material);
  slab.castShadow = true;
  group.add(slab);
  return group;
}

export function buildRenderDataPreview(renderData: PreviewRenderData): THREE.Object3D | null {
  if (renderData.meshType === 'custom') {
    const assetKey = String(renderData.geometry.assetKey ?? '');
    if (!assetKey) return null;
    // THE one resolution rule (loaded / loading / missing), via the NON-EVICTING
    // preview cache — a card that drew the real model never flips to a 404 on
    // hover (the old path re-resolved through the evictable world LRU).
    const preview = getPreviewModel(assetKey);
    if (preview) return preview;
    const res = resolveModel(assetKey);
    if (res.state === 'missing') return createMissingGlyph(assetKey);
    return create404Placeholder(); // loading — re-rendered when it lands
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
