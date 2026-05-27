import * as THREE from 'three';
import { getCamera } from './Camera';

/**
 * Renderer module
 * Handles WebGL renderer initialization and rendering
 */

let renderer: THREE.WebGLRenderer | null = null;
let scene: THREE.Scene | null = null;
let camera: THREE.Camera | null = null;

export function initRenderer(
  canvasElement: HTMLCanvasElement,
  sceneRef: THREE.Scene,
  cameraRef: THREE.Camera,
  containerElement?: HTMLElement
): THREE.WebGLRenderer {
  scene = sceneRef;
  camera = cameraRef;

  renderer = new THREE.WebGLRenderer({
    canvas: canvasElement,
    antialias: false, // PS1 aesthetic
    powerPreference: 'high-performance',
  });
  canvasElement.dataset.engineCanvas = 'true';

  // PS1-style output gains nothing from high-DPI backbuffers, and the extra fill cost
  // dominates empty-scene frame time in production sampling.
  renderer.setPixelRatio(1);
  
  // If a container is provided (editor layout), size to fit it; otherwise fullscreen
  if (containerElement) {
    const rect = containerElement.getBoundingClientRect();
    renderer.setSize(rect.width, rect.height);
  } else {
    renderer.setSize(window.innerWidth, window.innerHeight);
  }
  
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  return renderer;
}

export function render(): void {
  if (!renderer || !scene) return;
  const activeCamera = getCamera() ?? camera;
  if (!activeCamera) return;
  renderer.render(scene, activeCamera);
}

export function setRendererSize(width: number, height: number): void {
  if (!renderer) return;
  renderer.setSize(width, height);
}

export function getRenderer(): THREE.WebGLRenderer | null {
  return renderer;
}
