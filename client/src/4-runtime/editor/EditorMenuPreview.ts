import * as THREE from 'three';
import { addPreviewGround, addStandardPreviewLights, buildRenderDataPreview, createPreviewCamera } from '../ui/preview/RenderDataPreview';
import type { EditorSpawnEntry } from './EditorMenu';

export interface PreviewRendererState {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  objectRoot: THREE.Group;
  canvas: HTMLCanvasElement;
}

export interface EditorMenuPreviewState {
  previewAnimationHandle: number | null;
  previewRenderers: Map<string, PreviewRendererState>;
  previewRendererCanvas: HTMLCanvasElement | null;
  previewRenderer: THREE.WebGLRenderer | null;
  setPreviewAnimationHandle: (handle: number | null) => void;
  setPreviewRendererCanvas: (canvas: HTMLCanvasElement | null) => void;
  setPreviewRenderer: (renderer: THREE.WebGLRenderer | null) => void;
}

export function disposePreviewRenderers(context: EditorMenuPreviewState): void {
  if (context.previewAnimationHandle !== null) {
    cancelAnimationFrame(context.previewAnimationHandle);
    context.setPreviewAnimationHandle(null);
  }
  context.previewRenderers.clear();
  if (context.previewRenderer) {
    context.previewRenderer.dispose();
    context.setPreviewRenderer(null);
  }
  if (context.previewRendererCanvas && context.previewRendererCanvas.parentNode) {
    context.previewRendererCanvas.parentNode.removeChild(context.previewRendererCanvas);
  }
  context.setPreviewRendererCanvas(null);
}

export function startPreviewLoop(context: EditorMenuPreviewState): void {
  if (context.previewAnimationHandle !== null) return;
  if (context.previewRenderers.size === 0) return;
  if (!ensureSharedPreviewRenderer(context)) return;

  const loop = (): void => {
    const time = performance.now() * 0.001;
    const sharedCanvas = context.previewRendererCanvas;
    const sharedRenderer = context.previewRenderer;
    if (!sharedCanvas || !sharedRenderer) {
      context.setPreviewAnimationHandle(requestAnimationFrame(loop));
      return;
    }

    for (const preview of context.previewRenderers.values()) {
      preview.objectRoot.rotation.y = time * 0.5;
      preview.camera.aspect = sharedCanvas.width / sharedCanvas.height;
      preview.camera.updateProjectionMatrix();
      sharedRenderer.render(preview.scene, preview.camera);

      const targetCtx = preview.canvas.getContext('2d');
      if (targetCtx) {
        targetCtx.clearRect(0, 0, preview.canvas.width, preview.canvas.height);
        targetCtx.drawImage(sharedCanvas, 0, 0, preview.canvas.width, preview.canvas.height);
      }
    }

    context.setPreviewAnimationHandle(requestAnimationFrame(loop));
  };

  context.setPreviewAnimationHandle(requestAnimationFrame(loop));
}

export function createPreviewRenderer(
  context: EditorMenuPreviewState,
  canvas: HTMLCanvasElement,
  entry: EditorSpawnEntry,
): void {
  const scene = new THREE.Scene();
  const camera = createPreviewCamera(canvas);
  addStandardPreviewLights(scene);
  addPreviewGround(scene);

  const objectRoot = new THREE.Group();
  objectRoot.position.y = -0.2;
  const previewObject = buildSpawnPreviewObject(entry);
  objectRoot.add(previewObject);
  scene.add(objectRoot);

  context.previewRenderers.set(entry.id, { scene, camera, objectRoot, canvas });
}

export function ensureSharedPreviewRenderer(context: EditorMenuPreviewState): boolean {
  if (context.previewRenderer && context.previewRendererCanvas) return true;

  const canvas = document.createElement('canvas');
  canvas.width = 260;
  canvas.height = 120;
  canvas.style.display = 'none';
  document.body.appendChild(canvas);

  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setClearColor(0x090909, 1);
  renderer.setSize(canvas.width, canvas.height, false);
  renderer.setPixelRatio(window.devicePixelRatio ?? 1);

  context.setPreviewRendererCanvas(canvas);
  context.setPreviewRenderer(renderer);
  return true;
}

export function buildSpawnPreviewObject(entry: EditorSpawnEntry): THREE.Object3D {
  const previewPosition = { x: 0, y: 0, z: 0 };
  const spawnRequest = entry.buildSpawnRequest?.(previewPosition);
  if (spawnRequest?.renderData) {
    const object = buildRenderDataPreview(spawnRequest.renderData);
    if (object) {
      object.rotation.set(-0.18, 0.25, 0);
      return object;
    }
  }
  return createMissingPreview();
}

export function createMissingPreview(): THREE.Object3D {
  const group = new THREE.Group();
  const warningMaterial = new THREE.MeshPhongMaterial({ color: 0xff2f2f, flatShading: true });
  const slab = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.18, 1.2), warningMaterial);
  group.add(slab);

  const crossMaterial = new THREE.MeshPhongMaterial({ color: 0xffffff, flatShading: true });
  const crossA = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.7, 0.12), crossMaterial);
  crossA.rotation.z = Math.PI * 0.25;
  const crossB = crossA.clone();
  crossB.rotation.z = -Math.PI * 0.25;
  group.add(crossA, crossB);

  const warningDot = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 12), new THREE.MeshPhongMaterial({ color: 0xffffff }));
  warningDot.position.set(0, 0.4, 0);
  group.add(warningDot);

  return group;
}
