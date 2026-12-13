import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { onUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';
import type { TeardownRegistry } from '@engine/1-kernel/core/TeardownRegistry';
import { getCamera } from '@engine/2-systems/render/Camera';

const EDITOR_HELPER_TAG = 'editorLightingHelper';

export const EDITOR_LIGHTING_SETTINGS = Object.freeze({
  exposure: 1.2,
  hemisphereIntensity: 1.2,
  ambientIntensity: 0.5,
  headlightIntensity: 0.4,
});

interface EditorLightingSetupConfig {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
}

/**
 * Editor-only IBL and fill lighting. Existing world lights remain untouched.
 * The generated environment and renderer settings are removed on play entry.
 */
export class EditorLightingSetup {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly helpers = new THREE.Group();
  private readonly cameraHeadlight: THREE.DirectionalLight;
  private readonly cameraHeadlightTarget = new THREE.Object3D();
  private readonly forward = new THREE.Vector3();
  private readonly cameraWorldQuaternion = new THREE.Quaternion();
  private readonly environmentTexture: THREE.Texture;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly previousEnvironment: THREE.Texture | null;
  private readonly previousToneMapping: THREE.ToneMapping;
  private readonly previousExposure: number;
  private readonly previousOutputColorSpace: THREE.ColorSpace;
  private active = false;

  constructor(config: EditorLightingSetupConfig) {
    this.scene = config.scene;
    this.renderer = config.renderer;
    this.previousEnvironment = this.scene.environment;
    this.previousToneMapping = this.renderer.toneMapping;
    this.previousExposure = this.renderer.toneMappingExposure;
    // @types/three widens outputColorSpace to string; the renderer only ever
    // holds ColorSpace constants, so narrow at this capture boundary.
    this.previousOutputColorSpace = this.renderer.outputColorSpace as THREE.ColorSpace;

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader();
    const roomEnvironment = new RoomEnvironment();
    this.environmentTexture = this.pmremGenerator.fromScene(roomEnvironment).texture;
    roomEnvironment.dispose();

    const hemisphere = new THREE.HemisphereLight(0xffffff, 0x777777, EDITOR_LIGHTING_SETTINGS.hemisphereIntensity);
    hemisphere.position.set(0, 50, 0);
    const ambient = new THREE.AmbientLight(0xffffff, EDITOR_LIGHTING_SETTINGS.ambientIntensity);
    this.helpers.add(hemisphere, ambient);

    this.cameraHeadlight = new THREE.DirectionalLight(0xffffff, EDITOR_LIGHTING_SETTINGS.headlightIntensity);
    this.cameraHeadlight.castShadow = false;
    this.helpers.add(this.cameraHeadlight, this.cameraHeadlightTarget);

    this.helpers.name = 'editor-lighting-helpers';
    this.helpers.userData.editorTransient = true;
    this.helpers.userData.isEditorHelper = true;
    for (const child of this.helpers.children) {
      child.userData.editorTransient = true;
      child.userData.isEditorHelper = true;
    }
  }

  setActive(active: boolean): void {
    if (this.active === active) {
      if (active) this.ensureSceneBindings();
      return;
    }
    this.active = active;
    if (active) {
      this.scene.environment = this.environmentTexture;
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = EDITOR_LIGHTING_SETTINGS.exposure;
      this.ensureSceneBindings();
      this.update();
    } else {
      if (this.scene.environment === this.environmentTexture) {
        this.scene.environment = this.previousEnvironment;
      }
      if (this.scene.environment === null && this.previousEnvironment !== null) {
        this.scene.environment = this.previousEnvironment;
      }
      this.renderer.toneMapping = this.previousToneMapping;
      this.renderer.toneMappingExposure = this.previousExposure;
      this.renderer.outputColorSpace = this.previousOutputColorSpace;
      this.scene.remove(this.helpers);
    }
  }

  update(): void {
    if (!this.active) return;
    this.ensureSceneBindings();

    const camera = getCamera();
    if (!camera) return;
    camera.updateMatrixWorld();
    this.cameraHeadlight.position.copy(camera.position);
    camera.getWorldQuaternion(this.cameraWorldQuaternion);
    this.forward.set(0, 0, -1).applyQuaternion(this.cameraWorldQuaternion).normalize();
    this.cameraHeadlightTarget.position.copy(camera.position).add(this.forward);
    this.cameraHeadlightTarget.updateMatrixWorld();
  }

  private ensureSceneBindings(): void {
    if (this.scene.environment !== this.environmentTexture) {
      this.scene.environment = this.environmentTexture;
    }
    if (!this.helpers.parent) {
      this.scene.add(this.helpers);
    }
  }

  dispose(): void {
    if (this.scene.environment === this.environmentTexture) {
      this.scene.environment = this.previousEnvironment;
    }
    this.scene.remove(this.helpers);
    this.renderer.toneMapping = this.previousToneMapping;
    this.renderer.toneMappingExposure = this.previousExposure;
    this.renderer.outputColorSpace = this.previousOutputColorSpace;
    this.environmentTexture.dispose();
    this.pmremGenerator.dispose();
    this.active = false;
  }
}

interface BootstrapEditorLightingOptions {
  teardown: TeardownRegistry;
  modeManager?: {
    registerListener(listener: {
      onEnterPlay?(): void;
      onEnterEditor?(): void;
    }): unknown;
  } | null;
}

export function bootstrapEditorLighting(options: BootstrapEditorLightingOptions): EditorLightingSetup | null {
  const scene = Engine.getEngineScene();
  const renderer = Engine.getEngineRenderer();
  if (!scene || !renderer) {
    console.warn('[EditorLighting] Not bound: renderer or scene unavailable');
    return null;
  }

  const lighting = new EditorLightingSetup({ scene, renderer });
  lighting.setActive(Engine.getEngineController()?.getRuntimeMode?.() !== 'play');

  options.teardown.register(lighting);
  options.teardown.register(onUpdate(() => lighting.update()));

  if (options.modeManager) {
    const unsubscribe = options.modeManager.registerListener({
      onEnterPlay: () => lighting.setActive(false),
      onEnterEditor: () => lighting.setActive(true),
    }) as (() => void) | void;
    if (typeof unsubscribe === 'function') options.teardown.register(unsubscribe);
  }

  return lighting;
}
