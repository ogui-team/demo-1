/**
 * Phase 5: UI Runtime
 * 
 * Creates UI systems with full idempotency guarantee:
 * - HUDSystem (in-game heads-up display)
 * - InventorySystem (player inventory management)
 * 
 * All event listeners tracked and removable.
 * All DOM nodes owned and removable.
 * 
 * Returns PhaseResult with all systems + dispose
 */

import * as THREE from 'three';
import type { BootstrapPhaseContext } from './phase1-core';
import type { PhaseResult } from './phase3-gameplay';
import { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import { InventorySystem } from '../../../2-systems/gameplay/systems/inventory/InventorySystem';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import * as Engine from '../../../4-runtime/runtime/foundation/Engine';
import {
  setActiveAdaptiveQualityEnabled,
  getActiveAdaptiveQualityState,
  setActiveManualResolutionScale,
  getActiveRenderLook,
} from '@engine/2-systems/render/PS1RenderingPipeline';
import {
  AdminPanelController,
  type EngineSceneLike,
} from '../../../2-systems/editor/admin/AdminPanelController';
import { AdminVisualizer } from '../../../2-systems/editor/admin/AdminVisualizer';
import { AdminPanelUI } from '../../ui/admin/AdminPanelUI';
import { SkillPanel } from '../../ui/SkillPanel';
import { CharacterStatsPanel } from '../../ui/CharacterStatsPanel';
import { StaminaRuntime } from '../../../2-systems/gameplay/systems/progression/CharacterStats';
import { loadFrontierCharacterProfile } from '../../ui/AureliaAttributeAllocator';
import { TerrainHeightProvider } from '@engine/0-foundation/foundation/TerrainHeightProvider';
import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';
import { onUpdate, onRender } from '../../../4-runtime/runtime/foundation/GameLoop';
import { gameBus } from '@engine/1-kernel/core/public-api';

/**
 * Reused THREE.Vector3 for the camera-forward query. Kept module-scoped so the
 * per-frame telemetry path allocates nothing.
 */
const _cameraScratch = new THREE.Vector3();

export function Phase5_UIRuntime(
  ctx: BootstrapPhaseContext,
  healthSystem: HealthSystem,
  weaponSystem: WeaponSystem,
  prefabSystem: PrefabSystem,
): PhaseResult {
  const { stateManager } = ctx;
  const listeners: Array<() => void> = [];
  const roots: HTMLElement[] = [];

  // Helper: track all event listeners for cleanup
  function trackListener(target: EventTarget, event: string, handler: EventListener) {
    target.addEventListener(event, handler);
    listeners.push(() => target.removeEventListener(event, handler));
  }

  // Helper: track DOM root ownership
  function trackRoot(el: HTMLElement): HTMLElement {
    roots.push(el);
    return el;
  }

  // Create HUD system
  const gameHUD = new HUDSystem({ stateManager });
  gameHUD.mount();

  // Wire mana + tome awareness into the HUD (bottom-right, under ammo).
  // Both are injected here because HUDSystem (2-systems) may not import
  // Engine (4-runtime) directly — the layer boundary is respected by passing
  // live instances down from the bootstrap phase.
  const toolbar = Engine.getToolbarSystem();
  const attributes = Engine.getGasAttributeStore();
  if (toolbar) gameHUD.setToolbar(toolbar);
  if (attributes && typeof gameHUD.setAttributes === 'function') gameHUD.setAttributes(attributes);

  // Satchel fill bar: reports backpack fill level to the HUD. Resolved through
  // the Engine facade so 4-runtime stays below the HUD's layer boundary.
  const gasItems = Engine.getGasItemSystem();
  if (gasItems) {
    gameHUD.setSatchel({
      getFillFraction: () => {
        const pid = Engine.getRuntimePlayerId();
        if (!pid) return 0;
        const inv = gasItems.getInventory(pid);
        if (!inv) return 0;
        return inv.maxBackpackSize > 0 ? inv.backpack.length / inv.maxBackpackSize : 0;
      },
      getItemCount: () => {
        const pid = Engine.getRuntimePlayerId();
        if (!pid) return 0;
        const inv = gasItems.getInventory(pid);
        return inv ? inv.backpack.length : 0;
      },
      getCapacity: () => {
        const pid = Engine.getRuntimePlayerId();
        if (!pid) return 0;
        const inv = gasItems.getInventory(pid);
        return inv ? inv.maxBackpackSize : 0;
      },
    });
  }


  // Create Inventory system
  const inventorySystem = new InventorySystem({
    health: healthSystem,
    weapons: weaponSystem,
    state: stateManager,
    prefabSystem,
    enableLogging: false,
  });
  inventorySystem.defineDefaults();

  // Track UI containers if they exist in DOM
  const hudContainer = document.querySelector('[data-hud-root]') as HTMLElement | null;
  if (hudContainer) trackRoot(hudContainer);

  const inventoryContainer = document.querySelector('[data-inventory-root]') as HTMLElement | null;
  if (inventoryContainer) trackRoot(inventoryContainer);

  const systems: Record<string, any> = {
    hud: gameHUD,
    inventory: inventorySystem,
  };

  // ── Unified Admin & Debug Panel ──────────────────────────────────────────
  // Every dependency is resolved through the Engine facade / system registry.
  // The panel contains zero window.* / globalThis.* access, and all timestamps
  // come from the engine time shim.
  let adminPanelUI: AdminPanelUI | null = null;
  const engineUnsubscribe: Array<() => void> = [];

  /**
   * Standing-capsule dimensions used for the player hitbox overlay when the
   * session registered no physics body. These match the default collider the
   * kernel integration creates, so the drawn volume lines up with where the
   * character actually stands rather than being an arbitrary placeholder.
   */
  const PLAYER_HITBOX_RADIUS = 0.4;
  const PLAYER_HITBOX_HALF_EXTENTS = { x: 0.4, y: 0.9, z: 0.4 };

  const registry = Engine.getSystemRegistry();
  if (!registry) {
    console.warn('[Phase 5] Admin panel skipped: system registry unavailable');
  } else {
    const findLocalPlayer = () => Engine.getEntityManager()
      ?.getEntities()
      .find((entity) => entity.hasComponent('localPlayer'));

    // ── Player collider for the RENDER tab's hitbox overlay ────────────────
    // Used to inspect the third-person camera rig (shoulder offset, pitch,
    // head height, ground contact).
    //
    // Two sources, in order of fidelity:
    //  1. The physics body, when the session registered one.
    //  2. The `localPlayer` entity's transform with a standard standing-capsule
    //     size. Local play frequently registers no body at all, and that must
    //     NOT disable the overlay — the camera relationship is still perfectly
    //     readable from the transform, which is the thing you want to inspect.
    //
    // Shared by the visualizer (which draws it) and the controller (which only
    // needs to know whether drawing is possible) so the two cannot disagree.
    const resolvePlayerHitbox = (): {
      position: { x: number; y: number; z: number };
      radius?: number;
      halfExtents?: { x: number; y: number; z: number };
    } | null => {
      const playerId = Engine.getRuntimePlayerId();
      const physics = registry.getSystem<{
        getBody?: (id: string) => {
          position: { x: number; y: number; z: number };
          shape: { shape: 'aabb' | 'sphere'; radius?: number; halfExtents?: { x: number; y: number; z: number } };
        } | undefined;
      }>('physicsSystem');
      const body = playerId ? physics?.getBody?.(playerId) : undefined;
      if (body) {
        return body.shape.shape === 'sphere'
          ? { position: body.position, radius: body.shape.radius ?? 0.5 }
          : { position: body.position, halfExtents: body.shape.halfExtents };
      }
      const position = findLocalPlayer()?.getPosition?.();
      if (!position) return null;
      return { position, radius: PLAYER_HITBOX_RADIUS, halfExtents: PLAYER_HITBOX_HALF_EXTENTS };
    };

    // The visualizer owns real Three geometry for the RENDER tab. Built here so
    // it shares the same scene/camera handles as the controller.
    const visualizer = new AdminVisualizer({
      getScene: () => Engine.getEngineScene(),
      // The overlay describes LEVEL geometry, so it is parented to the level group —
      // the node the floating origin offsets. Parented to the scene instead, it sat a
      // whole origin away from the geometry it annotates, and the collision wireframe
      // (`depthTest: false`, `renderOrder: 999`) then drew over the real world, which
      // read as invisible geometry and as mobs vanishing.
      getMapRootNode: () => {
        const worldRuntime = registry.getSystem<{
          getMapRootNode?: () => THREE.Object3D | null;
        }>('worldRuntime');
        return worldRuntime?.getMapRootNode?.() ?? null;
      },
      getCamera: () => Engine.getEngineCamera(),
      getCollisionBoxes: () => {
        const collision = registry.getSystem<{
          getCombinedCollisionBoxes?: () => unknown[];
        }>('collisionAuthoritySystem');
        return (collision?.getCombinedCollisionBoxes?.() ?? []) as never[];
      },
      getNavGrid: () => {
        const pathfinding = registry.getSystem<{
          getStaticGridDiagnostics?: () => Record<string, unknown>;
          isWalkable?: (gx: number, gz: number) => boolean;
        }>('pathfindingSystem');
        const diagnostics = pathfinding?.getStaticGridDiagnostics?.();
        if (!diagnostics) return null;
        const width = Number(diagnostics.gridWidth);
        const height = Number(diagnostics.gridHeight);
        const cellSize = Number(diagnostics.cellSize);
        if (!width || !height || !cellSize) return null;
        return {
          width, height, cellSize,
          originX: -(width * cellSize) / 2,
          originZ: -(height * cellSize) / 2,
          // The nav system exposes per-CELL walkability, not a bulk blocked
          // read, so the overlay asks per cell while building instances.
          isBlocked: (gx: number, gz: number) => !pathfinding?.isWalkable?.(gx, gz),
        };
      },
      getSpatialGridInfo: () => {
        const collision = registry.getSystem<{
          getBounds?: () => { halfWidth: number; halfDepth: number } | null;
        }>('collisionAuthoritySystem');
        const bounds = collision?.getBounds?.();
        if (!bounds) return null;
        return {
          cellSize: 64,
          min: { x: -bounds.halfWidth, z: -bounds.halfDepth },
          max: { x: bounds.halfWidth, z: bounds.halfDepth },
        };
      },
      // Drapes the NAVMESH / SPATIAL GRID overlays over the heightfield. Reads
      // the same provider the movement floor uses, so a walkable cell shown as
      // green really is reachable by the player. On a flat world this returns
      // 0 and the overlays behave exactly as before.
      getGroundHeight: (x: number, z: number) => TerrainHeightProvider.getHeightAt(x, z, 0),
      getPlayerHitbox: () => resolvePlayerHitbox(),
    });

    const controller = new AdminPanelController({
      registry: {
        getSystem: <T = unknown>(id: string): T | null => registry.getSystem<T>(id),
      },
      now: () => engineTime.now(),
      getLocalPlayerId: () => Engine.getRuntimePlayerId(),
      getLocalPlayerPosition: () => findLocalPlayer()?.getPosition() ?? null,
      // The controller only needs to know whether the overlay CAN draw, so it
      // shares the visualizer's resolver rather than re-deriving the body.
      getPlayerHitbox: () => resolvePlayerHitbox(),
      getCamera: () => {
        const camera = Engine.getEngineCamera();
        if (!camera) return null;
        return {
          position: camera.position,
          getWorldDirection: (target) => {
            // Three requires a THREE.Vector3 out-param; copy into the plain
            // vector the controller handed us so no THREE type leaks upward.
            camera.getWorldDirection(_cameraScratch);
            target.x = _cameraScratch.x;
            target.y = _cameraScratch.y;
            target.z = _cameraScratch.z;
            return target;
          },
        };
      },
      getScene: () => Engine.getEngineScene() as unknown as EngineSceneLike | null,
      getConsole: () => Engine.getConsole() as never,
      getPlayController: () => Engine.getPlayController() as never,
      setTimeScale: (scale) => Engine.setEngineTimeScale(scale),
      requestFrameStep: (frames) => Engine.requestEngineFrameStep(frames),
      setFogDensity: (density) => {
        Engine.setEngineFogDensity(density);
        // Aurelia/frontier worlds may own scene fog separately from the global
        // Fog module. Apply directly so the raw fog slider is visible in admin/debug.
        const scene = Engine.getEngineScene() as THREE.Scene | null;
        const fog = scene?.fog;
        if (fog && fog instanceof THREE.FogExp2) fog.density = density;
      },
      getFogDensity: () => {
        const fog = Engine.getEngineFogConfig();
        if (typeof fog?.density === 'number') return fog.density;
        const sceneFog = (Engine.getEngineScene() as THREE.Scene | null)?.fog;
        return sceneFog instanceof THREE.FogExp2 ? sceneFog.density : null;
      },
      setSunAngles: (azimuth, elevation) => Engine.setEngineSunAngles(azimuth, elevation),
      setSunIntensity: (intensity) => {
        Engine.setEngineSunIntensity(intensity);
        const scene = Engine.getEngineScene() as THREE.Scene | null;
        if (!scene) return;
        scene.traverse((obj) => {
          const light = obj as THREE.Light & { isDirectionalLight?: boolean };
          if (obj.name === 'aurelia_sun' && light.isDirectionalLight) {
            (light as THREE.DirectionalLight).intensity = intensity;
          }
        });
      },
      setAmbientIntensity: (intensity) => {
        Engine.setEngineAmbientIntensity(intensity);
        const scene = Engine.getEngineScene() as THREE.Scene | null;
        if (!scene) return;
        scene.traverse((obj) => {
          const light = obj as THREE.Light & { isAmbientLight?: boolean; isHemisphereLight?: boolean };
          if (obj.name === 'aurelia_ambient_light' && light.isAmbientLight) {
            (light as THREE.AmbientLight).intensity = intensity;
          }
          if (obj.name === 'aurelia_hemisphere_light' && light.isHemisphereLight) {
            (light as THREE.HemisphereLight).intensity = intensity;
          }
        });
      },
      // Aurelia builds its own lights and its own FogExp2, so the global
      // setters above cannot darken the world the player is looking at. Route
      // the Darkness/Visibility sliders to the world environment controller,
      // which owns those objects. Resolved through the system registry like
      // every other dependency in this file, so the panel stays free of
      // direct coordinator references.
      setWorldEnvironment: (darkness, visibilityMeters) => {
        registry.getSystem<{
          setWorldEnvironment?: (darkness: number, visibilityMeters: number) => void;
        }>('worldRuntime')?.setWorldEnvironment?.(darkness, visibilityMeters);
      },
      // ── Graphics effects (GRAPHICS tab) ────────────────────────────────
      setGraphicsLook: (look) => Engine.setGraphicsLook(look),
      getGraphicsLook: () => getActiveRenderLook(),
      setPostProcessingEnabled: (enabled) => Engine.setEnginePostProcessingEnabled(enabled),
      getPostProcessingEnabled: () => null,
      setFogEnabled: (enabled) => Engine.setEngineFogEnabled(enabled),
      getFogEnabled: () => null,
      setLightingEnabled: (enabled) => Engine.setEngineLightingEnabled(enabled),
      getLightingEnabled: () => null,
      setCameraEffectsEnabled: (enabled) => Engine.setEngineCameraEffectsEnabled(enabled),
      getCameraEffectsEnabled: () => null,
      setPipelineEnabled: (enabled) => Engine.setEnginePipelineEnabled(enabled),
      getPipelineEnabled: () => Engine.isEnginePipelineEnabled?.(),
      setFilmGrainIntensity: (intensity) => Engine.setEnginePipelineFilmGrain(intensity),
      getFilmGrainIntensity: () => null,
      setVignetteIntensity: (intensity) => Engine.setEnginePipelineVignette(intensity),
      getVignetteIntensity: () => null,
      setPipelineFogIntensity: (intensity) => Engine.setEnginePipelineFog(intensity),
      getPipelineFogIntensity: () => null,
      setPipelineDithering: (intensity) => Engine.setEnginePipelineDithering(intensity),
      getPipelineDithering: () => null,
      setPipelineColorBits: (bits) => Engine.setEnginePipelineColorBits(bits),
      getPipelineColorBits: () => null,
      setCrunchySettings: (settings) => Engine.setEngineCrunchySettings(settings),
      getCrunchySettings: () => null,
      setAdaptiveQualityEnabled: (enabled) => setActiveAdaptiveQualityEnabled(enabled),
      getAdaptiveQualityEnabled: () => {
        const state = getActiveAdaptiveQualityState();
        return state?.enabled ?? null;
      },
      setManualResolutionScale: (scale) => setActiveManualResolutionScale(scale),
      getManualResolutionScale: () => {
        const state = getActiveAdaptiveQualityState();
        return state?.scale ?? null;
      },
      setSSAOEnabled: (enabled) => {
        const env = registry.getSystem<{ setSSAO?: (enabled: boolean) => void }>('environmentInitializer');
        env?.setSSAO?.(enabled);
      },
      getSSAOEnabled: () => null,
      setSSAORadius: (radius) => null,
      getSSAORadius: () => null,
      setSSAOStrength: (strength) => null,
      getSSAOStrength: () => null,
      setSSAOBias: (bias) => null,
      getSSAOBias: () => null,
      setSSAOSamples: (samples) => null,
      getSSAOSamples: () => null,
      setSSAOBlurPasses: (passes) => null,
      getSSAOBlurPasses: () => null,
      // ── Depth of Field ──
      setDepthOfFieldEnabled: (enabled) => {
        const env = registry.getSystem<{ setDepthOfField?: (enabled: boolean) => void }>('environmentInitializer');
        env?.setDepthOfField?.(enabled);
      },
      getDepthOfFieldEnabled: () => null,
      setDOFFocusDistance: (distance) => {
        const env = registry.getSystem<{ setDOFFocusDistance?: (distance: number) => void }>('environmentInitializer');
        env?.setDOFFocusDistance?.(distance);
      },
      getDOFFocusDistance: () => null,
      setDOFAperture: (aperture) => {
        const env = registry.getSystem<{ setDOFAperture?: (aperture: number) => void }>('environmentInitializer');
        env?.setDOFAperture?.(aperture);
      },
      getDOFAperture: () => null,
      setDOFFocalLength: (focalLength) => {
        const env = registry.getSystem<{ setDOFFocalLength?: (focalLength: number) => void }>('environmentInitializer');
        env?.setDOFFocalLength?.(focalLength);
      },
      getDOFFocalLength: () => null,
      setDOFMaxBlurRadius: (radius) => {
        const env = registry.getSystem<{ setDOFMaxBlurRadius?: (radius: number) => void }>('environmentInitializer');
        env?.setDOFMaxBlurRadius?.(radius);
      },
      getDOFMaxBlurRadius: () => null,
      setDOFBlurPasses: (passes) => {
        const env = registry.getSystem<{ setDOFBlurPasses?: (passes: number) => void }>('environmentInitializer');
        env?.setDOFBlurPasses?.(passes);
      },
      getDOFBlurPasses: () => null,
      // ── Post-processing / Bloom / Tone mapping ──
      setPostProcessEnabled: (enabled) => {
        const env = registry.getSystem<{ setPostProcessing?: (enabled: boolean) => void }>('environmentInitializer');
        env?.setPostProcessing?.(enabled);
      },
      getPostProcessEnabled: () => null,
      setBloomEnabled: (enabled) => null,
      getBloomEnabled: () => null,
      setBloomThreshold: (threshold) => null,
      getBloomThreshold: () => null,
      setBloomIntensity: (intensity) => null,
      getBloomIntensity: () => null,
      setExposure: (exposure) => null,
      getExposure: () => null,
      setSaturation: (saturation) => null,
      getSaturation: () => null,
      setContrast: (contrast) => null,
      getContrast: () => null,
      setPostProcessVignette: (vignette) => null,
      getPostProcessVignette: () => null,
      // ── Volumetric Fog ──
      setVolumetricFogEnabled: (enabled) => {
        const env = registry.getSystem<{ setVolumetricFog?: (enabled: boolean) => void }>('environmentInitializer');
        env?.setVolumetricFog?.(enabled);
      },
      getVolumetricFogEnabled: () => null,
      setVolumetricFogDensity: (density) => null,
      getVolumetricFogDensity: () => null,
      setVolumetricFogHeightScale: (scale) => null,
      getVolumetricFogHeightScale: () => null,
      setVolumetricFogDistanceScale: (scale) => null,
      getVolumetricFogDistanceScale: () => null,
      setVolumetricFogColor: (color) => null,
      getVolumetricFogColor: () => null,
      // ── Cascaded Shadows ──
      setCascadedShadowsEnabled: (enabled) => {
        const env = registry.getSystem<{ setCascadedShadows?: (enabled: boolean) => void }>('environmentInitializer');
        env?.setCascadedShadows?.(enabled);
      },
      getCascadedShadowsEnabled: () => null,
      // ── Screen Space Weather ──
      setScreenSpaceWeatherEnabled: (enabled) => {
        const env = registry.getSystem<{ setScreenSpaceWeather?: (enabled: boolean) => void }>('environmentInitializer');
        env?.setScreenSpaceWeather?.(enabled);
      },
      getScreenSpaceWeatherEnabled: () => null,
      setWeatherType: (type) => {
        const env = registry.getSystem<{ setWeather?: (type: 'rain' | 'snow' | 'ash' | 'clear', intensity: number) => void }>('environmentInitializer');
        env?.setWeather?.(type, 1);
      },
      getWeatherType: () => null,
      setWeatherIntensity: (intensity) => {
        const env = registry.getSystem<{ setWeatherIntensity?: (intensity: number) => void }>('environmentInitializer');
        env?.setWeatherIntensity?.(intensity);
      },
      getWeatherIntensity: () => null,
      teleport: (position) => {
        const player = findLocalPlayer();
        if (player) {
          player.setPosition(position);
          return;
        }
        // No player entity yet: move the camera so the teleport is observable.
        Engine.getEngineCamera()?.position.set(position.x, position.y, position.z);
      },
      notify: (message) => gameHUD.showNotification(message, 1.6),
    }, visualizer);

    const ui = new AdminPanelUI({
      controller,
      // Ctrl+Shift+D is the only combo not already owned by another overlay:
      // F1=DebugManager, F2=DebugOverlay, F3=inspector, F4=DOD,
      // F6=legacy DebugMenu, Digit0=GameConsole. See ADMIN_HOTKEYS.
      hotkey: 'ctrl+shift+d',
      notify: (message) => gameHUD.showNotification(message, 1.6),
    });

    adminPanelUI = ui;
    systems.adminPanelController = controller;
    systems.adminPanel = ui;
    // force=true: a phase5 hot reload re-enters this function, and without it
    // the registry logs a warning and keeps the STALE controller (and its
    // dead console subscription) alive.
    Engine.replaceRuntimeSystem('adminPanelController', controller, 'phase5');

    // Per-frame maintenance driven by the engine loop, not a private rAF, so
    // the panel stays in lockstep with simulation time.
    engineUnsubscribe.push(onUpdate(() => {
      controller.syncGodMode();
    }));
    engineUnsubscribe.push(onRender(() => {
      // Visualizers refresh every frame regardless of panel visibility: a
      // gizmo that stops updating the moment the window is closed looks
      // broken when you re-open it.
      controller.updateVisualizers();
      if (!ui.isOpen()) return;
      ui.refresh();
      const pending = Engine.getGameLoopStats().pendingStepFrames;
      controller.acknowledgeSteppedFrames(
        Math.max(0, controller.simulation.stepQueue - pending),
      );
    }));
  }

  console.log(`[Phase 5] ✓ UI runtime created (${Object.keys(systems).length} systems)`);

  // ── Character stats sheet (C key) + the stamina it bars ──────────────────
  // One StaminaRuntime answers BOTH questions — the sheet's Stamina bar and the
  // sprint gate the movement intent consults. A second instance would render a
  // pool that is not the pool that drains. Installed on the play controller so
  // prediction, the server command and the movement techniques all inherit the
  // same decision through the one intent object (see CharacterStats.ts).
  // Vitality is read from the PERSISTED sheet: modes where no character sheet
  // exists fall back to the base pool (20 + 0), which is honest — a body with
  // no sheet is exactly what the arithmetic says.
  let staminaGate: StaminaRuntime | null = new StaminaRuntime(loadFrontierCharacterProfile()?.allocation.vitality ?? 0);
  Engine.getPlayController()?.setSprintGate(staminaGate);
  systems['staminaGate'] = staminaGate;

  // One HTTP-base getter for every roster-consuming panel: the skill tree and
  // the character sheet spend or read against the SAME server, and a single
  // closure keeps them agreeing on which server that is mid-reconnect.
  const getServerHttpUrl = (): string | null => {
    const mpClient = registry?.getSystem<{
      getServerHttpBaseUrl?: () => string | null;
    }>('multiplayerClient');
    try {
      return mpClient?.getServerHttpBaseUrl?.() ?? null;
    } catch {
      return null;
    }
  };

  // ── Skill tree panel (T key) ─────────────────────────────────────────────
  // Resolved lazily through the Engine facade and the system registry: the panel must not
  // hold a multiplayer client that does not exist yet (singleplayer, editor), so every
  // dependency is a provider called at open/spend time rather than a captured reference.
  // A captured client from bootstrap would be the pre-connect instance — and a panel wired
  // to a stale client spends against nothing.
  let skillPanel: SkillPanel | null = null;
  if (registry) {
    skillPanel = new SkillPanel({
      getHttpUrl: getServerHttpUrl,
      getLocalPlayerId: () => Engine.getRuntimePlayerId(),
      getAttributeStore: () => Engine.getGasAttributeStore(),
      onLevelUp: (callback) => {
        const mpClient = registry.getSystem<{
          on?: (event: string, callback: (data: never) => void) => void;
          off?: (event: string, callback: (data: never) => void) => void;
        }>('multiplayerClient');
        const handler = (data: never): void => {
          callback(data as unknown as {
            playerId: string; level: number; levelsGained: number; creditsEarned: number; skillCredits: number;
          });
        };
        try {
          mpClient?.on?.('player_leveled_up', handler);
        } catch {
          return () => {};
        }
        return () => {
          try {
            mpClient?.off?.('player_leveled_up', handler);
          } catch {
            // Teardown must not throw: a panel outliving its client is normal on world reset.
          }
        };
      },
    });
    systems['skillPanel'] = skillPanel;

    // Right-clicking a tome in the inventory grid emits INVENTORY_OPEN_SKILL_TREE;
    // open that tome's per-tome tree in the SkillPanel.
    listeners.push(
      gameBus.on('INVENTORY_OPEN_SKILL_TREE', ({ skillId }) => {
        skillPanel?.openTome(skillId);
      }),
    );

  }

  // ── Character stats sheet (C key) ────────────────────────────────────────
  // Same lazy-getter discipline as the skill panel: nothing captured at
  // bootstrap (player id, attribute store, the HELD weapon all change), and
  // every provider is called at open/refresh time. The toolBar can switch the
  // held weapon any frame, so the weapon key is read per RENDER, never
  // remembered.
  let characterStatsPanel: CharacterStatsPanel | null = null;
  if (registry) {
    characterStatsPanel = new CharacterStatsPanel({
      getHttpUrl: getServerHttpUrl,
      getAttributeStore: () => Engine.getGasAttributeStore(),
      getLocalPlayerId: () => Engine.getRuntimePlayerId(),
      getStaminaGate: () => staminaGate,
      getEquippedWeaponKey: (() => {
        // Bound once, read every render: `getEquipped` is the same def-key
        // resolver the HUD and the aux assembly consume.
        return (): string | null => {
          const localId = Engine.getRuntimePlayerId();
          if (!localId) return null;
          try {
            return weaponSystem.getEquipped(localId) ?? null;
          } catch {
            return null;
          }
        };
      })(),
    });
    systems['characterStatsPanel'] = characterStatsPanel;
  }

  return {
    systems,
    dispose: () => {
      console.log('[Phase 5] Disposing UI runtime');

      // 1. Remove all event listeners
      listeners.forEach(remove => remove());

      // 2. Tear down the admin panel (DOM nodes, AbortSignal-bound hotkey and
      //    drag handlers); the controller also undoes any active cheats.
      adminPanelUI?.dispose();
      adminPanelUI = null;
      // Skill panel: key handler, level-up subscription, DOM root.
      skillPanel?.destroy();
      skillPanel = null;
      // Character sheet: key handler, click-outside, DOM root — and the sprint
      // gate comes OFF the controller with it, so a mode where the runtime was
      // torn down cannot keep draining a pool nothing re-ticks.
      characterStatsPanel?.destroy();
      characterStatsPanel = null;
      Engine.getPlayController()?.setSprintGate(null);
      staminaGate = null;
      engineUnsubscribe.forEach(unsubscribe => unsubscribe());
      engineUnsubscribe.length = 0;
      // 3. Remove all DOM nodes
      roots.forEach(el => {
        try {
          el.remove();
        } catch (e) {
          // Element might already be removed
        }
      });

      // 3. Dispose all systems
      Object.values(systems).forEach(sys => {
        (sys as any).dispose?.();
      });

      // 4. Clear arrays
      listeners.length = 0;
      roots.length = 0;

      console.log('[Phase 5] disposed cleanly');
    }
  };
}
