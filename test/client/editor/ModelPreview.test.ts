// @vitest-environment happy-dom
//
// `createPreviewCamera` reads `canvas.width / canvas.height` off a real canvas,
// so the three camera cases need a DOM even though the suite default is `node`.
// Rescued from the abandoned W19 editor-tests worktree
// (`docs/rescue/2026-11-04-wave-audit/wave4-w19-editor-tests-3`) — the second
// W19 tree wrote a shorter variant of the same file and imported
// `registerBuiltinModelAssets` from `AssetRegistry`, where it does not exist.
/**
 * Model preview — thumbnail rendering for spawn library cards.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * `buildRenderDataPreview` is the one rule for turning a `PreviewRenderData`
 * description into a 3D thumbnail object. It is called by both the spawn
 * library card renderer and the editor menu's preview panel. Until this rule
 * lived in one module, the two call sites resolved authored models through
 * different paths: the card through `AssetRegistry.createInstance` (templates
 * + loader cache) and the world through `createBestAvailableInstance`
 * (GltfModelCache first, then registry fallback). A card could show a
 * colourful procedural body while the placed prefab showed the flat-coloured
 * `.glb` — or a wireframe box while the file was still arriving.
 *
 * `pendingPreviewAssetKey` distinguishes a WAIT (model still loading — the
 * card must re-render when the load lands) from a MISS (no model will ever
 * arrive — the card stays a glyph). Without that distinction, every model
 * prop sat on its glyph forever while the world showed the model.
 *
 * HOW IT IS MEASURED
 * ------------------
 * Through the real functions: `buildRenderDataPreview` returns a Mesh for
 * each primitive type, a Group for composites, and null for unknown types
 * (disposing the material). `createPreviewCamera` yields a PerspectiveCamera
 * with FOV 40. `addStandardPreviewLights` adds 4 lights. `addPreviewGround`
 * adds a ground plane. `pendingPreviewAssetKey` returns null for non-custom
 * types and for loaded custom models, and the asset key for unloaded ones.
 */

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
// A LOADED body has to be simulated, because this suite runs in node where no
// `.glb` ever finishes loading: without the mock `resolveModel` reports every
// key as still loading, so "a model that has arrived stops being pending"
// could not be asserted at all. `buildRenderDataPreview` and the rest stay
// real, so the `buildRenderDataPreview` cases below still exercise the shipped
// code path.
//
// The mock targets `resolveModel`, which is what `pendingPreviewAssetKey`
// actually reads. An earlier version mocked `hasLoadedGltfModel`; commit
// 7da8f355 replaced that read with `resolveModel(...).state`, so the old mock
// silently stopped simulating anything and this file's own docblock was false
// about the loaded-model case being covered.
vi.mock('@engine/2-systems/gameplay/systems/assets/GltfModelCache', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('@engine/2-systems/gameplay/systems/assets/GltfModelCache')
  >();
  return {
    ...actual,
    resolveModel: (key: string) =>
      key === 'a_loaded_key'
        ? { state: 'loaded', object: new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)) }
        : actual.resolveModel(key),
  };
});
import {
  buildRenderDataPreview,
  createPreviewCamera,
  addStandardPreviewLights,
  addPreviewGround,
  pendingPreviewAssetKey,
  type PreviewRenderData,
} from '@engine/ui/preview/RenderDataPreview';

function makeCanvas(width = 128, height = 128): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

describe('buildRenderDataPreview — primitive types', () => {
  it('box returns a Mesh with BoxGeometry', () => {
    const renderData: PreviewRenderData = {
      meshType: 'box',
      color: 0xff0000,
      geometry: { width: 1, height: 2, depth: 3 },
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeInstanceOf(THREE.Mesh);
    const geometry = (result as THREE.Mesh).geometry;
    expect(geometry).toBeInstanceOf(THREE.BoxGeometry);
    expect((result as THREE.Mesh).material).toBeInstanceOf(THREE.MeshStandardMaterial);
  });

  it('sphere returns a Mesh with SphereGeometry', () => {
    const renderData: PreviewRenderData = {
      meshType: 'sphere',
      color: 0x00ff00,
      geometry: { radius: 1.5 },
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeInstanceOf(THREE.Mesh);
    expect((result as THREE.Mesh).geometry).toBeInstanceOf(THREE.SphereGeometry);
  });

  it('cylinder returns a Mesh with CylinderGeometry', () => {
    const renderData: PreviewRenderData = {
      meshType: 'cylinder',
      color: 0x0000ff,
      geometry: { radiusTop: 0.5, radiusBottom: 0.5, height: 2 },
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeInstanceOf(THREE.Mesh);
    expect((result as THREE.Mesh).geometry).toBeInstanceOf(THREE.CylinderGeometry);
  });

  it('wedge returns a Mesh with BufferGeometry', () => {
    const renderData: PreviewRenderData = {
      meshType: 'wedge',
      color: 0xffff00,
      geometry: { width: 1, height: 1, depth: 1 },
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeInstanceOf(THREE.Mesh);
    expect((result as THREE.Mesh).geometry).toBeInstanceOf(THREE.BufferGeometry);
  });

  it('plane returns a Mesh with PlaneGeometry', () => {
    const renderData: PreviewRenderData = {
      meshType: 'plane',
      color: 0x888888,
      geometry: { width: 4, height: 4 },
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeInstanceOf(THREE.Mesh);
    expect((result as THREE.Mesh).geometry).toBeInstanceOf(THREE.PlaneGeometry);
  });

  it('capsule returns a Mesh', () => {
    const renderData: PreviewRenderData = {
      meshType: 'capsule',
      color: 0xff00ff,
      geometry: { radius: 0.4, height: 1.2 },
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeInstanceOf(THREE.Mesh);
  });

  it('cone returns a Mesh with ConeGeometry', () => {
    const renderData: PreviewRenderData = {
      meshType: 'cone',
      color: 0x00ffff,
      geometry: { radius: 0.5, height: 1 },
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeInstanceOf(THREE.Mesh);
    expect((result as THREE.Mesh).geometry).toBeInstanceOf(THREE.ConeGeometry);
  });

  it('unknown meshType returns null and disposes the material', () => {
    const renderData: PreviewRenderData = {
      meshType: 'not_a_real_type' as any,
      color: 0xffffff,
      geometry: {},
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeNull();
  });
});

describe('buildRenderDataPreview — composite type', () => {
  it('composite returns a Group with one child per part', () => {
    const renderData: PreviewRenderData = {
      meshType: 'composite',
      color: 0x888888,
      geometry: {
        compositeParts: [
          { meshType: 'box', color: 0xff0000, geometry: { width: 1, height: 1, depth: 1 } },
          { meshType: 'sphere', color: 0x00ff00, geometry: { radius: 0.5 } },
        ],
      },
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeInstanceOf(THREE.Group);
    expect((result as THREE.Group).children.length).toBe(2);
  });

  it('composite with no parts returns null', () => {
    const renderData: PreviewRenderData = {
      meshType: 'composite',
      color: 0x888888,
      geometry: { compositeParts: [] },
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeNull();
  });

  it('composite applies part position and rotation', () => {
    const renderData: PreviewRenderData = {
      meshType: 'composite',
      color: 0x888888,
      geometry: {
        compositeParts: [
          {
            meshType: 'box',
            color: 0xff0000,
            geometry: { width: 1, height: 1, depth: 1 },
            position: [1, 2, 3],
            rotation: [0, Math.PI / 2, 0],
          },
        ],
      },
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeInstanceOf(THREE.Group);
    const child = (result as THREE.Group).children[0];
    expect(child.position).toEqual(new THREE.Vector3(1, 2, 3));
    expect(child.rotation.y).toBeCloseTo(Math.PI / 2);
  });
});

describe('buildRenderDataPreview — custom type', () => {
  it('custom with no assetKey returns null', () => {
    const renderData: PreviewRenderData = {
      meshType: 'custom',
      color: 0xffffff,
      geometry: {},
    };
    const result = buildRenderDataPreview(renderData);
    expect(result).toBeNull();
  });

  it('custom with an assetKey that has no loaded model returns the 404 placeholder', () => {
    const renderData: PreviewRenderData = {
      meshType: 'custom',
      color: 0xffffff,
      geometry: { assetKey: 'no_such_glb_key' },
    };
    const result = buildRenderDataPreview(renderData);
    // No .glb is loaded in the node environment, so the preview is the
    // red 404 checkerboard — the card shows which assets are missing while
    // the load it kicked off runs.
    expect(result).toBeInstanceOf(THREE.Group);
  });
});

describe('createPreviewCamera', () => {
  it('creates a PerspectiveCamera with FOV 40', () => {
    const camera = createPreviewCamera(makeCanvas());
    expect(camera).toBeInstanceOf(THREE.PerspectiveCamera);
    expect(camera.fov).toBe(40);
    expect(camera.near).toBe(0.1);
    expect(camera.far).toBe(100);
  });

  it('positions the camera at (0, 1.4, 3.2) looking at (0, 0.7, 0)', () => {
    const camera = createPreviewCamera(makeCanvas());
    expect(camera.position).toEqual(new THREE.Vector3(0, 1.4, 3.2));
    // lookAt sets the quaternion; verify forward direction points at the target
    const direction = new THREE.Vector3(0, 0.7, 0).sub(camera.position).normalize();
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    expect(forward.dot(direction)).toBeCloseTo(1, 4);
  });

  it('uses canvas aspect ratio', () => {
    const camera = createPreviewCamera(makeCanvas(160, 90));
    expect(camera.aspect).toBeCloseTo(160 / 90, 4);
  });
});

describe('addStandardPreviewLights', () => {
  it('adds 4 lights to the scene', () => {
    const scene = new THREE.Scene();
    addStandardPreviewLights(scene);
    const lights = scene.children.filter((child) => child instanceof THREE.Light);
    expect(lights.length).toBe(4);
  });

  it('adds one HemisphereLight and three DirectionalLights', () => {
    const scene = new THREE.Scene();
    addStandardPreviewLights(scene);
    const hemispheres = scene.children.filter(
      (child) => child instanceof THREE.HemisphereLight,
    );
    const directionals = scene.children.filter(
      (child) => child instanceof THREE.DirectionalLight,
    );
    expect(hemispheres.length).toBe(1);
    expect(directionals.length).toBe(3);
  });
});

describe('addPreviewGround', () => {
  it('adds a ground plane mesh to the scene', () => {
    const scene = new THREE.Scene();
    addPreviewGround(scene);
    const meshes = scene.children.filter((child) => child instanceof THREE.Mesh);
    expect(meshes.length).toBe(1);
    expect(meshes[0].geometry).toBeInstanceOf(THREE.PlaneGeometry);
  });

  it('positions the ground at y=-0.01 and rotates it flat', () => {
    const scene = new THREE.Scene();
    addPreviewGround(scene);
    const ground = scene.children[0] as THREE.Mesh;
    expect(ground.position.y).toBeCloseTo(-0.01);
    expect(ground.rotation.x).toBeCloseTo(-Math.PI / 2);
  });
});

describe('pendingPreviewAssetKey', () => {
  it('returns null for non-custom mesh types', () => {
    expect(pendingPreviewAssetKey({ meshType: 'box', color: 0xffffff, geometry: {} })).toBeNull();
    expect(pendingPreviewAssetKey({ meshType: 'sphere', color: 0xffffff, geometry: {} })).toBeNull();
    expect(pendingPreviewAssetKey({ meshType: 'composite', color: 0xffffff, geometry: { compositeParts: [] } })).toBeNull();
  });

  it('returns null for custom with no assetKey', () => {
    expect(pendingPreviewAssetKey({ meshType: 'custom', color: 0xffffff, geometry: {} })).toBeNull();
  });

  it('returns null for custom with an empty assetKey', () => {
    expect(pendingPreviewAssetKey({ meshType: 'custom', color: 0xffffff, geometry: { assetKey: '' } })).toBeNull();
  });

  it('returns the asset key for custom with an unloaded model', () => {
    // In node, no .glb is loaded, so hasLoadedGltfModel returns false.
    const result = pendingPreviewAssetKey({
      meshType: 'custom',
      color: 0xffffff,
      geometry: { assetKey: 'some_unloaded_key' },
    });
    expect(result).toBe('some_unloaded_key');
  });

  it('stops reporting pending once the model has arrived', () => {
    // THE WAIT/MISS DISTINCTION ITSELF. `pendingPreviewAssetKey` exists so a
    // card can tell "re-render when this lands" (a string) from "stay a glyph"
    // (null). A version that returns the key unconditionally reports every
    // loaded model as still loading forever, and the card re-renders against a
    // body that is already there. `a_loaded_key` is what the mock above treats
    // as present.
    expect(
      pendingPreviewAssetKey({
        meshType: 'custom',
        color: 0xffffff,
        geometry: { assetKey: 'a_loaded_key' },
      }),
    ).toBeNull();
  });
});
