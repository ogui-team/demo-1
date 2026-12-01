import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import {
  FOG_DEFAULTS,
  resolveFogAtmosphere,
  shouldAdoptFogColorAsSky,
} from '@engine/2-systems/render/fogDefaults';
import { CollisionVisualizer } from './CollisionVisualizer';
import { getEditorRuntimeContext } from './EditorRuntimeContext';

interface ModeManagerAdapter {
  registerListener(listener: {
    onEnterEditor?(): void;
    onExitEditor?(): void;
    onEnterPlay?(): void;
    onExitPlay?(): void;
  }): () => void;
  isEditorMode?(): boolean;
}

interface PhysicsSystemAdapter {
  setGravityY?(gravityY: number): void;
  gravity?: { x: number; y: number; z: number };
}

interface WorldEnvironmentServiceOptions {
  modeManager: ModeManagerAdapter | null;
}

/**
 * `Engine.getEngineState(path)` is untyped end-to-end: it delegates to
 * `StateManager.getState(path)`, which is declared as returning
 * `Record<string, any>` even though it actually resolves to a scalar leaf.
 * Comparing that directly against a boolean literal therefore fails to
 * compile ("no overlap"), and `THREE.DirectionalLight | null` narrows to
 * `never` inside the `if` because TS treats the closure assignment in
 * `scene.traverse` as unreachable-after-assignment.
 *
 * These narrow readers restore the intended scalar semantics without
 * changing any engine API signatures.
 */
function readStateScalar(path: string): unknown {
  return Engine.getEngineState(path) as unknown;
}

function readStateNumber(path: string, fallback: number): number {
  const value = readStateScalar(path);
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readStateBoolean(path: string, fallback: boolean): boolean {
  const value = readStateScalar(path);
  return typeof value === 'boolean' ? value : fallback;
}

/** Applies persisted world-environment state to the live scene and physics. */
export class WorldEnvironmentService {
  private readonly collisionVisualizer: CollisionVisualizer;
  private readonly disposers: Array<() => void> = [];
  private readonly modeManager: ModeManagerAdapter | null;
  private destroyed = false;

  constructor(options: WorldEnvironmentServiceOptions) {
    this.modeManager = options.modeManager;
    const scene = Engine.getEngineScene();
    const entityManager = Engine.getEntityManager();
    if (!scene || !entityManager) {
      throw new Error('[WorldEnvironmentService] Scene and EntityManager are required.');
    }
    this.collisionVisualizer = new CollisionVisualizer({ scene, entityManager });
    this.bindState();
    if (options.modeManager) {
      this.disposers.push(options.modeManager.registerListener({
        onEnterPlay: () => this.setCollidersEnabled(false, true),
        onExitPlay: () => this.applyAll(),
        onEnterEditor: () => this.applyAll(),
      }));
    }
    if (typeof window !== 'undefined') {
      const onKeyDown = (event: KeyboardEvent): void => this.handleHotkey(event);
      window.addEventListener('keydown', onKeyDown, true);
      this.disposers.push(() => window.removeEventListener('keydown', onKeyDown, true));
    }
    this.applyAll();
  }

  setCollidersEnabled(enabled: boolean, forceDisable = false): void {
    if (forceDisable && enabled) enabled = false;
    Engine.setEngineState('debug.showColliders', enabled);
    this.collisionVisualizer.setEnabled(enabled);
  }

  getCollisionVisualizer(): CollisionVisualizer {
    return this.collisionVisualizer;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const disposer of this.disposers.splice(0)) disposer();
    this.collisionVisualizer.setVisible(false);
    this.collisionVisualizer.destroy();
  }

  private bindState(): void {
    this.disposers.push(
      Engine.subscribeToEngineState('fog', () => {
        if (this.isEditorAtmosphereOwner()) this.applyFog();
      }),
      Engine.subscribeToEngineState('lighting', () => {
        if (this.isEditorAtmosphereOwner()) this.applyLighting();
      }),
      Engine.subscribeToEngineState('physics.gravity', (value) => this.applyGravity(value)),
      Engine.subscribeToEngineState('debug.showColliders', (value) => this.collisionVisualizer.setEnabled(value === true)),
    );
  }

  /**
   * True when this service's atmosphere is the one that should be in the scene.
   *
   * These are EDITOR settings. While the game is being played the world builder
   * owns `scene.fog` and `scene.background` — the arena authors its own linear
   * fog, the frontier authors its own — and a state write during play used to
   * reach straight through this service and replace the world's atmosphere with
   * the editor's. That is a second owner writing a scene global in someone
   * else's mode, and it is how a playtest came back dark.
   *
   * Only the SUBSCRIPTIONS are gated. `applyAll()` still runs on the mode
   * transitions (`onExitPlay`, `onEnterEditor`), which is when the editor is
   * entitled to take the atmosphere back.
   */
  private isEditorAtmosphereOwner(): boolean {
    return this.modeManager?.isEditorMode?.() !== false;
  }

  private applyAll(): void {
    this.applyFog();
    this.applyLighting();
    const gravity = readStateScalar('physics.gravity');
    this.applyGravity(gravity);
    const showColliders = readStateBoolean('debug.showColliders', false)
      && this.modeManager?.isEditorMode?.() !== false;
    this.collisionVisualizer.setEnabled(showColliders);
  }

  private applyFog(): void {
    const scene = Engine.getEngineScene();
    if (!scene) return;
    const enabled = readStateBoolean('fog.enabled', true);
    if (!enabled) {
      scene.fog = null;
      scene.background = new THREE.Color(0x909090);
      return;
    }

    // ONE OWNER FOR THE DEFAULTS. These used to be a private `0x334444` /
    // `0.02` fallback, which was the previous dark atmosphere: at density 0.02
    // the level is 63 % opaque at 50 m and 98 % at 100 m, so disabling fog was
    // the only way to see it. The schema said the same thing, so the reader and
    // the default agreed with each other and with neither `Fog.ts` nor the
    // adopted day sky.
    const atmosphere = resolveFogAtmosphere(
      enabled,
      readStateNumber('fog.color', FOG_DEFAULTS.color),
      readStateNumber('fog.density', FOG_DEFAULTS.density),
    );

    if (!scene.fog) {
      scene.fog = new THREE.FogExp2(atmosphere.color, atmosphere.density);
    } else {
      scene.fog.color.set(atmosphere.color);
      if (scene.fog instanceof THREE.FogExp2) {
        scene.fog.density = atmosphere.density;
      }
    }

    // A BACKDROP HAS THREE HALVES: geometry, light and sky. This method owned
    // the fog and left the sky to whoever created the scene — `initScene()` sets
    // it to `0x909090`, so a blue fog met a grey sky and painted a seam at the
    // horizon. Adopt the fog colour ONLY when the background is a plain colour;
    // a texture background is a skybox owned by a backdrop (the login vista),
    // and recolouring it is not ours to do. See `shouldAdoptFogColorAsSky`.
    if (shouldAdoptFogColorAsSky(scene.background)) {
      scene.background = new THREE.Color(atmosphere.color);
    }

    Engine.setEngineFogColor(atmosphere.color);
    Engine.setEngineFogDensity(atmosphere.density);
  }

  private applyLighting(): void {
    const azimuth = readStateNumber('lighting.sunAzimuth', 45);
    const elevation = readStateNumber('lighting.sunElevation', 55);
    const intensity = readStateNumber('lighting.directionalIntensity', 0.8);
    const ambient = readStateNumber('lighting.ambientIntensity', 0.4);
    const color = readStateNumber('lighting.sunColor', 0xfff1d6);
    Engine.setEngineSunAngles(azimuth, elevation);
    Engine.setEngineSunIntensity(intensity);
    Engine.setEngineSunColor(color);
    Engine.setEngineAmbientIntensity(ambient);
    this.applyAuthoredSceneLights(azimuth, elevation, intensity, ambient, color);
  }

  private applyAuthoredSceneLights(
    azimuthDegrees: number,
    elevationDegrees: number,
    intensity: number,
    ambientIntensity: number,
    color: number,
  ): void {
    const scene = Engine.getEngineScene();
    const camera = Engine.getEngineCamera();
    if (!scene) return;

    // Collected via a list, not via a closure-assigned `let`: TypeScript
    // narrows a `let x: T | null` to `never` inside the `if (x)` block when the
    // only assignment happens inside a callback, which produced eight bogus
    // "Property does not exist on type 'never'" errors here.
    const directionalLights: THREE.DirectionalLight[] = [];
    const hemisphereLights: THREE.HemisphereLight[] = [];
    scene.traverse((object) => {
      if (object.userData?.globalWorldLightFallback === true) return;
      if (object instanceof THREE.DirectionalLight) directionalLights.push(object);
      if (object instanceof THREE.HemisphereLight) hemisphereLights.push(object);
    });

    const primarySun = directionalLights[0] ?? null;
    const skyLight = hemisphereLights[0] ?? null;

    const target = camera?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3();
    const azimuth = THREE.MathUtils.degToRad(THREE.MathUtils.euclideanModulo(azimuthDegrees, 360));
    const elevation = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(elevationDegrees, 10, 85));
    const distance = 28;
    if (primarySun) {
      primarySun.color.set(color);
      primarySun.intensity = intensity;
      primarySun.position.set(
        target.x + Math.sin(azimuth) * Math.cos(elevation) * distance,
        target.y + Math.sin(elevation) * distance,
        target.z + Math.cos(azimuth) * Math.cos(elevation) * distance,
      );
      primarySun.target.position.copy(target);
      primarySun.target.updateMatrixWorld();
    }
    if (skyLight) skyLight.intensity = ambientIntensity;
  }

  private applyGravity(rawValue: unknown): void {
    const gravityY = typeof rawValue === 'number' && Number.isFinite(rawValue) && rawValue <= 0 ? rawValue : -9.81;
    const physics = Engine.getSystemRegistry()?.getSystem<PhysicsSystemAdapter>('physicsSystem');
    if (physics?.setGravityY) {
      physics.setGravityY(gravityY);
      return;
    }
    if (physics?.gravity) physics.gravity.y = gravityY;
  }

  private handleHotkey(event: KeyboardEvent): void {
    if (event.code !== 'KeyC' || !event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    if (this.modeManager?.isEditorMode?.() === false) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('input, select, textarea, button, [contenteditable="true"]')) return;
    event.preventDefault();
    event.stopPropagation();
    this.setCollidersEnabled(!this.collisionVisualizer.isEnabled());
    this.renderWorldSettingsIfVisible();
  }

  private renderWorldSettingsIfVisible(): void {
    const state = Engine.getSelectionSystem()?.getSelected?.();
    if (!state) {
      const globalSelection = document.querySelector('[data-suite-panel="Inspector"]');
      if (globalSelection) getEditorRuntimeContext().notifyWorldSettingsRefresh();
    }
  }
}
