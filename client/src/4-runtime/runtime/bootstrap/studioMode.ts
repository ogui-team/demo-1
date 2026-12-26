/**
 * Studio mode asset preview.
 *
 * When the URL carries `?studio=asset&id=<id>&seed=<n>`, the bootloader
 * hands the canvas to this standalone Three.js bootstrap instead of the
 * engine kernel. It mounts the requested procedural hero recipe, sets up a
 * neutral studio backdrop (ground plane, grid, ART_BIBLE lighting), frames
 * the camera from the asset's bounding box, and exposes:
 *   window.__studioSetView('front' | 'threeQuarter' | 'side' | 'back')
 *   window.__studioStats
 *   window.__studioReady (true after mount + 2 rAF renders)
 * A missing recipe id sets window.__studioError and throws.
 */

import * as THREE from 'three';
import { findRecipe, buildRecipe } from '../../../assets/recipes';

export interface StudioModeParseResult {
  enabled: boolean;
  assetId: string | null;
  seed: number;
}

export interface StudioStats {
  id: string;
  seed: number;
  tris: number;
  materials: number;
  drawCalls: number;
  bounds: { min: THREE.Vector3; max: THREE.Vector3 };
}

export interface StudioErrorInfo {
  message: string;
  id: string | null;
  seed: number;
}

export function parseStudioModeUrl(search: string): StudioModeParseResult {
  try {
    const params = new URLSearchParams(search);
    const studio = params.get('studio');
    if (!studio) return { enabled: false, assetId: null, seed: 1 };
    const id = params.get('id');
    const seedRaw = params.get('seed');
    const seed = seedRaw ? Number(seedRaw) : 1;
    return {
      enabled: studio === 'asset',
      assetId: id ?? null,
      seed: Number.isFinite(seed) && seed > 0 ? seed : 1,
    };
  } catch {
    return { enabled: false, assetId: null, seed: 1 };
  }
}

type StudioViewName = 'front' | 'threeQuarter' | 'side' | 'back';

const VIEW_POSES: Record<StudioViewName, { azimuthDeg: number; elevationDeg: number }> = {
  front: { azimuthDeg: 0, elevationDeg: 18 },
  threeQuarter: { azimuthDeg: 45, elevationDeg: 25 },
  side: { azimuthDeg: 90, elevationDeg: 18 },
  back: { azimuthDeg: 180, elevationDeg: 18 },
};

export function initStudioAssetPreview(canvas: HTMLCanvasElement, search: string): void {
  const mode = parseStudioModeUrl(search);
  if (!mode.enabled || !mode.assetId) return;

  const recipe = findRecipe(mode.assetId);
  if (!recipe) {
    const msg = `Studio mode: unknown recipe id '${mode.assetId}'.`;
    console.error(`[Studio Mode] ${msg}`);
    window.__studioError = { message: msg, id: mode.assetId, seed: mode.seed };
    throw new Error(msg);
  }

  const group = buildRecipe(mode.assetId, mode.seed);
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });

  // Scene with a neutral studio backdrop and ART_BIBLE rendering preset.
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe0e0e0);
  scene.fog = new THREE.FogExp2(0x4a90e2, 0.008);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const camera = new THREE.PerspectiveCamera(
    50,
    window.innerWidth / window.innerHeight,
    0.1,
    200,
  );

  // Neutral ground plane + subtle grid.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(64, 64),
    new THREE.MeshLambertMaterial({ color: 0xe0e0e0 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const grid = new THREE.GridHelper(64, 32, 0x808080, 0x525252);
  grid.position.y = 0.01;
  scene.add(grid);

  // Lighting per ART_BIBLE: sun + rim at 30° elevation.
  const sun = new THREE.DirectionalLight(0xffffff, 1.1);
  const sunAz = (45 * Math.PI) / 180;
  const sunEl = (30 * Math.PI) / 180;
  sun.position.set(
    Math.cos(sunEl) * Math.sin(sunAz) * 12,
    Math.sin(sunEl) * 12,
    Math.cos(sunEl) * Math.cos(sunAz) * 12,
  );
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.near = 0.5;
  sun.shadow.camera.far = 50;
  sun.shadow.bias = -0.0005;
  scene.add(sun);

  const rim = new THREE.DirectionalLight(0xffffff, 0.4);
  const rimAz = (225 * Math.PI) / 180;
  const rimEl = (30 * Math.PI) / 180;
  rim.position.set(
    Math.cos(rimEl) * Math.sin(rimAz) * 12,
    Math.sin(rimEl) * 12,
    Math.cos(rimEl) * Math.cos(rimAz) * 12,
  );
  scene.add(rim);

  scene.add(group);

  // Frame the camera from the asset's bounding box (~65% of frame).
  const box = new THREE.Box3().setFromObject(group);
  const center = new THREE.Vector3();
  box.getCenter(center);
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z);
  const radius = (maxDim / 2) || 1;
  const fit = 0.65;
  const fovRad = (50 * Math.PI) / 180;
  let distance = radius / (fit * Math.tan(fovRad / 2));

  let currentView: StudioViewName = 'front';
  const setView = (name: string): void => {
    const pose = VIEW_POSES[name as StudioViewName];
    if (!pose) return;
    const az = (pose.azimuthDeg * Math.PI) / 180;
    const el = (pose.elevationDeg * Math.PI) / 180;
    const x = center.x + distance * Math.cos(el) * Math.sin(az);
    const y = center.y + distance * Math.sin(el);
    const z = center.z + distance * Math.cos(el) * Math.cos(az);
    camera.position.set(x, y, z);
    camera.lookAt(center.x, center.y, center.z);
    currentView = name as StudioViewName;
    camera.updateProjectionMatrix();
  };
  setView(currentView);

  // Stats for the mounted group.
  const stats: StudioStats = {
    id: mode.assetId,
    seed: mode.seed,
    tris: 0,
    materials: 0,
    drawCalls: 0,
    bounds: { min: box.min.clone(), max: box.max.clone() },
  };
  const recomputeStats = (): void => {
    let tris = 0;
    const mats = new Set<THREE.Material>();
    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        const geo = child.geometry as THREE.BufferGeometry;
        if (geo.index) {
          tris += geo.index.count / 3;
        } else if (geo.attributes.position) {
          tris += geo.attributes.position.count / 3;
        }
        const mat = child.material;
        if (mat) mats.add(mat as THREE.Material);
      }
    });
    stats.tris = Math.floor(tris);
    stats.materials = mats.size;
  };
  recomputeStats();

  // Tiny corner readout (the only HUD in studio mode).
  const readout = document.createElement('div');
  readout.style.position = 'fixed';
  readout.style.top = '8px';
  readout.style.left = '8px';
  readout.style.fontFamily = 'Courier New, monospace';
  readout.style.fontSize = '11px';
  readout.style.color = '#222';
  readout.style.background = 'rgba(255,255,255,0.85)';
  readout.style.padding = '6px 10px';
  readout.style.borderRadius = '4px';
  readout.style.pointerEvents = 'none';
  readout.style.zIndex = '10000';
  document.body.appendChild(readout);
  const updateReadout = (): void => {
    readout.textContent = [
      `studio asset=${stats.id} seed=${stats.seed}`,
      `tris=${stats.tris} materials=${stats.materials} drawCalls=${stats.drawCalls}`,
      `view=${currentView}`,
      `bounds=[${stats.bounds.min.x.toFixed(1)},${stats.bounds.min.y.toFixed(1)},${stats.bounds.min.z.toFixed(1)} -> ${stats.bounds.max.x.toFixed(1)},${stats.bounds.max.y.toFixed(1)},${stats.bounds.max.z.toFixed(1)}]`,
    ].join('\n');
  };
  updateReadout();

  // Render loop (studio owns its own loop — no Engine.startEngineLoop).
  let frames = 0;
  let rafId: number | null = null;
  const tick = (): void => {
    rafId = requestAnimationFrame(tick);
    renderer.render(scene, camera);
    stats.drawCalls = renderer.info.render.calls;
    if (frames >= 2) {
      window.__studioReady = true;
    }
    frames++;
    updateReadout();
  };
  rafId = requestAnimationFrame(tick);

  window.__studioSetView = (name: string): void => {
    setView(name);
  };
  window.__studioStats = stats;

  window.addEventListener('resize', () => {
    const aspect = window.innerWidth / window.innerHeight;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
}

declare global {
  interface Window {
    __studioSetView?: (name: string) => void;
    __studioStats?: StudioStats;
    __studioReady?: boolean;
    __studioError?: StudioErrorInfo;
  }
}
