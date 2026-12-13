/**
 * EnvironmentInitializer — centralizes atmosphere, skybox, and basic lighting
 * shader initialization.
 *
 * PURPOSE
 * -------
 * One module owns the three environment halves AGENTS.md §4 requires:
 *   1. The geometry (sky dome / environment background)
 *   2. The light (directional sun + ambient)
 *   3. The SKY (scene.background + scene.fog, matched to the sky horizon)
 *
 * Previously each was owned by a different subsystem and the sky was inherited
 * from whoever created the scene — a correct valley under a flat grey void.
 * This module initializes all three together, saves the previous values, and
 * restores them verbatim on dispose so a backdrop never leaks into a live match.
 *
 * Zero dependencies on SaveLoadManager or Worker pools.
 */

import * as THREE from 'three';
import { initFog } from '@engine/2-systems/render/Fog';
import { getScene } from '@engine/2-systems/render/Scene';
import { getRenderer } from '@engine/2-systems/render/Renderer';
import { AtmosphericSkyCoordinator } from '@engine/2-systems/render/sky/AtmosphericSkyCoordinator';
import { buildAtmosphericSkyUniforms } from '@engine/2-systems/render/sky/AtmosphericSkyContract';
import { ATMOSPHERIC_SKY_VERTEX_SHADER, ATMOSPHERIC_SKY_FRAGMENT_SHADER } from '@engine/2-systems/render/sky/AtmosphericSkyShader';
import { CameraOcclusionService } from './CameraOcclusionService';
import { buildAllTierMaterials, advanceTierTime, type TierMaterialResult } from '../shaders/ProceduralTierShaders';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';
import { onRender, onUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';
import { MeleeRibbonTrailService } from '../vfx/MeleeRibbonTrailService';
import { FloatingCombatTextService } from '../vfx/FloatingCombatTextService';
import { CascadedShadowMapService, type CascadedShadowMapConfig } from '../lighting/CascadedShadowMapService';
import { DayNightCycleController } from '../lighting/DayNightCycleController';
import { ScreenSpaceWeatherService } from '../vfx/ScreenSpaceWeatherService';
import { WeatherAtmosphereBridge } from './WeatherAtmosphereBridge';
import { PostProcessingPipeline, type PostProcessingConfig } from '../postprocess/PostProcessingPipeline';
import { SSAOPassService, type SSAOConfig } from '../postprocess/SSAOPassService';
import { DepthOfFieldService, type DepthOfFieldConfig } from '../postprocess/DepthOfFieldService';
import { GPUParticleSystem } from '../vfx/GPUParticleSystem';
import { DecalProjectorService } from './DecalProjectorService';
import { VolumetricFogService } from './VolumetricFogService';
import { FoliageRenderer, type FoliageRendererConfig } from './FoliageRenderer';

/** Weather preset identifiers shared with AtmosphericSkyContract. */
export type WeatherPresetId =
  | 'clear_day'
  | 'clear_night'
  | 'overcast_mist'
  | 'storm_front'
  | 'lunar_eclipse';

/** Configuration for environment initialization. */
export interface EnvironmentOptions {
  /** Sky dome radius. Default 6000. */
  skyRadius?: number;
  /** Initial time-of-day fraction (0..1). Default 0.5 (noon). */
  timeOfDay?: number;
  /** Weather preset id. Default 'clear_day'. */
  weatherPreset?: WeatherPresetId;
  /** Directional light intensity. Default 1. */
  lightIntensity?: number;
  /** Ambient light intensity. Default 0.5. */
  ambientIntensity?: number;
  /** Whether to enable shadows on the directional light. Default true. */
  castShadows?: boolean;
  /** Clear colour override. Defaults to the weather preset horizon. */
  clearColor?: number;
  /** Player object for the camera occlusion sphere cast. */
  player?: THREE.Object3D;
  /** Whether to enable camera occlusion dither-fade. Default false (opt-in). */
  enableCameraOcclusion?: boolean;
  /** GPUResourceManager to register tier materials with. */
  gpuResourceManager?: GPUResourceManager;
  /** Whether to enable melee ribbon trails. Default false (opt-in). */
  enableMeleeTrails?: boolean;
  /** Whether to enable floating combat text. Default false (opt-in). */
  enableFloatingCombatText?: boolean;
  /** Whether to enable cascaded shadow maps. Default false (opt-in). */
  enableCascadedShadows?: boolean;
  /** CSM configuration override. */
  csmConfig?: ConstructorParameters<typeof CascadedShadowMapService>[0];
  /** Whether to enable screen-space weather. Default false (opt-in). */
  enableScreenSpaceWeather?: boolean;
  /** Weather configuration override. */
  weatherConfig?: ConstructorParameters<typeof ScreenSpaceWeatherService>[0];
  /** Whether to enable post-processing (bloom + tone mapping). Default false (opt-in). */
  enablePostProcessing?: boolean;
  /** Post-processing configuration override. */
  ppConfig?: ConstructorParameters<typeof PostProcessingPipeline>[0];
  /** Whether to enable GPU particle system. Default false (opt-in). */
  enableParticles?: boolean;
  /** Particle system configuration override. */
  particleConfig?: ConstructorParameters<typeof GPUParticleSystem>[0];
  /** Whether to enable decal projection. Default false (opt-in). */
  enableDecals?: boolean;
  /** Decal projector configuration override. */
  decalConfig?: ConstructorParameters<typeof DecalProjectorService>[0];
  /** Whether to enable volumetric fog. Default false (opt-in). */
  enableVolumetricFog?: boolean;
  /** Volumetric fog configuration override. */
  fogConfig?: ConstructorParameters<typeof VolumetricFogService>[0];
  /** Whether to enable GPU instanced foliage. Default false (opt-in). */
  enableFoliage?: boolean;
  /** Foliage renderer configuration override. */
  foliageConfig?: ConstructorParameters<typeof FoliageRenderer>[0];
  /** Whether to enable day/night cycle. Default false (opt-in). */
  enableDayNightCycle?: boolean;
  /** Day/night cycle configuration override. */
  dayNightConfig?: ConstructorParameters<typeof DayNightCycleController>[0];
  /** Whether to enable weather atmosphere bridge. Default false (opt-in). */
  enableWeatherBridge?: boolean;
  /** Weather bridge configuration override. */
  weatherBridgeConfig?: ConstructorParameters<typeof WeatherAtmosphereBridge>[0];
  /** Whether to enable SSAO. Default false (opt-in). */
  enableSSAO?: boolean;
  /** SSAO configuration override. */
  ssaoConfig?: ConstructorParameters<typeof SSAOPassService>[0];
  /** Whether to enable Depth of Field. Default false (opt-in). */
  enableDepthOfField?: boolean;
  /** Depth of Field configuration override. */
  dofConfig?: ConstructorParameters<typeof DepthOfFieldService>[0];
}

/** Captured previous environment values, for restore on dispose. */
interface CapturedEnvironment {
  background: THREE.Color | THREE.Texture | null;
  fog: THREE.Fog | THREE.FogExp2 | null;
  ambientLight: THREE.AmbientLight | null;
  directionalLight: THREE.DirectionalLight | null;
  skyMesh: THREE.Mesh | null;
}

/**
 * EnvironmentInitializer — builds and owns the atmosphere, skybox, and basic
 * lighting for a session.
 */
export class EnvironmentInitializer {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly skyRadius: number;
  private readonly timeOfDay: number;
  private readonly weatherPreset: NonNullable<EnvironmentOptions['weatherPreset']>;
  private readonly lightIntensity: number;
  private readonly ambientIntensity: number;
  private readonly castShadows: boolean;
  private readonly clearColor: number;
  private readonly player: THREE.Object3D | null;
  private enableCameraOcclusion: boolean;
  private readonly gpuResourceManager: GPUResourceManager | null;
  private enableMeleeTrails: boolean;
  private enableFloatingCombatText: boolean;
  private enableCascadedShadows: boolean;
  private readonly csmConfig: ConstructorParameters<typeof CascadedShadowMapService>[0];
  private enableScreenSpaceWeather: boolean;
  private readonly weatherConfig: ConstructorParameters<typeof ScreenSpaceWeatherService>[0];
  private enablePostProcessing: boolean;
  private readonly ppConfig: ConstructorParameters<typeof PostProcessingPipeline>[0];
  private enableParticles: boolean;
  private readonly particleConfig: ConstructorParameters<typeof GPUParticleSystem>[0];
  private enableDecals: boolean;
  private readonly decalConfig: ConstructorParameters<typeof DecalProjectorService>[0];
  private enableVolumetricFog: boolean;
  private readonly fogConfig: ConstructorParameters<typeof VolumetricFogService>[0];
  private enableFoliage: boolean;
  private readonly foliageConfig: ConstructorParameters<typeof FoliageRenderer>[0];
  private enableDayNightCycle: boolean;
  private readonly dayNightConfig: ConstructorParameters<typeof DayNightCycleController>[0];
  private enableWeatherBridge: boolean;
  private readonly weatherBridgeConfig: ConstructorParameters<typeof WeatherAtmosphereBridge>[0];
  private enableSSAO: boolean;
  private readonly ssaoConfig: ConstructorParameters<typeof SSAOPassService>[0];
  private enableDepthOfField: boolean;
  private readonly dofConfig: ConstructorParameters<typeof DepthOfFieldService>[0];

  private sky: AtmosphericSkyCoordinator | null = null;
  private ambientLight: THREE.AmbientLight | null = null;
  private directionalLight: THREE.DirectionalLight | null = null;
  private skyMesh: THREE.Mesh | null = null;
  private occlusionService: CameraOcclusionService | null = null;
  private tierMaterials: TierMaterialResult[] = [];
  private meleeTrailService: MeleeRibbonTrailService | null = null;
  private combatTextService: FloatingCombatTextService | null = null;
  private csmService: CascadedShadowMapService | null = null;
  private weatherService: ScreenSpaceWeatherService | null = null;
  private postProcessing: PostProcessingPipeline | null = null;
  private particleSystem: GPUParticleSystem | null = null;
  private decalService: DecalProjectorService | null = null;
  private fogService: VolumetricFogService | null = null;
  private foliageRenderer: FoliageRenderer | null = null;
  private dayNightController: DayNightCycleController | null = null;
  private weatherBridge: WeatherAtmosphereBridge | null = null;
  private ssaoService: SSAOPassService | null = null;
  private dofService: DepthOfFieldService | null = null;
  private renderUnsub: (() => void) | null = null;
  private updateUnsub: (() => void) | null = null;

  /** Captured prior state, so dispose() can put everything back verbatim. */
  private captured: CapturedEnvironment | null = null;

  private disposed = false;

  constructor(options: EnvironmentOptions = {}) {
    const scene = getScene();
    const renderer = getRenderer();
    if (!scene) throw new Error('[EnvironmentInitializer] scene not initialized');
    if (!renderer) throw new Error('[EnvironmentInitializer] renderer not initialized');

    this.scene = scene;
    this.renderer = renderer;
    this.skyRadius = options.skyRadius ?? 6000;
    this.timeOfDay = options.timeOfDay ?? 0.5;
    this.weatherPreset = options.weatherPreset ?? 'clear_day';
    this.lightIntensity = options.lightIntensity ?? 1;
    this.ambientIntensity = options.ambientIntensity ?? 0.5;
    this.castShadows = options.castShadows ?? true;
    this.clearColor = options.clearColor ?? 0x000000;
    this.player = options.player ?? null;
    this.enableCameraOcclusion = options.enableCameraOcclusion ?? false;
    this.gpuResourceManager = options.gpuResourceManager ?? null;
    this.enableMeleeTrails = options.enableMeleeTrails ?? false;
    this.enableFloatingCombatText = options.enableFloatingCombatText ?? false;
    this.enableCascadedShadows = options.enableCascadedShadows ?? false;
    this.csmConfig = options.csmConfig ?? ({} as CascadedShadowMapConfig);
    this.enableScreenSpaceWeather = options.enableScreenSpaceWeather ?? false;
    this.weatherConfig = options.weatherConfig ?? {};
    this.enablePostProcessing = options.enablePostProcessing ?? false;
    this.ppConfig = options.ppConfig ?? {};
    this.enableParticles = options.enableParticles ?? false;
    this.particleConfig = options.particleConfig ?? {};
    this.enableDecals = options.enableDecals ?? false;
    this.decalConfig = options.decalConfig ?? {};
    this.enableVolumetricFog = options.enableVolumetricFog ?? false;
    this.fogConfig = options.fogConfig ?? {};
    this.enableFoliage = options.enableFoliage ?? false;
    this.foliageConfig = options.foliageConfig ?? ({} as FoliageRendererConfig);
    this.enableDayNightCycle = options.enableDayNightCycle ?? false;
    this.dayNightConfig = options.dayNightConfig ?? {};
    this.enableWeatherBridge = options.enableWeatherBridge ?? false;
    this.weatherBridgeConfig = options.weatherBridgeConfig ?? {};
    this.enableSSAO = options.enableSSAO ?? false;
    this.ssaoConfig = options.ssaoConfig ?? {};
    this.enableDepthOfField = options.enableDepthOfField ?? false;
    this.dofConfig = options.dofConfig ?? {};

    // Camera occlusion service — opt-in, wired to the player if provided.
    if (this.player) {
      this.occlusionService = new CameraOcclusionService(this.player, {
        enabled: this.enableCameraOcclusion,
      });
    }

    // Procedural tier materials — registered with the GPUResourceManager if one
    // is provided, so their uniform locations are pre-computed at boot.
    if (this.gpuResourceManager) {
      this.tierMaterials = buildAllTierMaterials(this.gpuResourceManager);
    }

    // Melee ribbon trail service — opt-in, registered with the GPUResourceManager
    // so a scene reset releases its meshes/materials cleanly.
    if (this.enableMeleeTrails) {
      this.meleeTrailService = new MeleeRibbonTrailService(
        { segments: 32, lifetime: 0.3 },
        this.gpuResourceManager,
      );
    }

    // Floating combat text service — opt-in, registered with the GPUResourceManager
    // so the glyph atlas and all InstancedMeshes are released on scene reset.
    if (this.enableFloatingCombatText) {
      this.combatTextService = new FloatingCombatTextService(
        { atlasSize: 512, glyphSize: 64, maxConcurrent: 32, lifetime: 1.6 },
        this.gpuResourceManager,
      );
    }

    // Cascaded shadow maps — opt-in, registered with the GPUResourceManager so
    // shadow map textures are released on scene reset.
    if (this.enableCascadedShadows) {
      this.csmService = new CascadedShadowMapService(this.csmConfig, this.gpuResourceManager);
    }

    // Screen-space weather — opt-in, registered with the GPUResourceManager so
    // particle buffers and atlas textures are released on scene reset.
    if (this.enableScreenSpaceWeather) {
      this.weatherService = new ScreenSpaceWeatherService(this.weatherConfig, this.gpuResourceManager);
    }

    // SSAO pass — opt-in, registered with the GPUResourceManager so
    // offscreen render targets and noise texture are released on scene reset.
    if (this.enableSSAO) {
      this.ssaoService = new SSAOPassService(this.ssaoConfig, this.gpuResourceManager);
    }

    // Depth of Field pass — opt-in, registered with the GPUResourceManager so
    // offscreen render targets are released on scene reset.
    if (this.enableDepthOfField) {
      this.dofService = new DepthOfFieldService(this.dofConfig, this.gpuResourceManager);
    }

    // Post-processing pipeline — opt-in, registered with the GPUResourceManager
    // so offscreen render targets and bloom textures are released on scene reset.
    if (this.enablePostProcessing) {
      this.postProcessing = new PostProcessingPipeline(
        this.ppConfig,
        this.gpuResourceManager,
        this.ssaoService,
        this.dofService,
      );
    }

    // GPU particle system — opt-in, registered with the GPUResourceManager so
    // particle buffers and materials are released on scene reset.
    if (this.enableParticles) {
      this.particleSystem = new GPUParticleSystem(this.particleConfig, this.gpuResourceManager);
    }

    // Decal projector service — opt-in, registered with the GPUResourceManager so
    // decal meshes, materials, and textures are released on scene reset.
    if (this.enableDecals) {
      this.decalService = new DecalProjectorService(this.decalConfig, this.gpuResourceManager);
    }

    // Volumetric fog — opt-in, registered with the GPUResourceManager so the
    // fog material is released on scene reset.
    if (this.enableVolumetricFog) {
      this.fogService = new VolumetricFogService(this.fogConfig, this.gpuResourceManager);
    }

    // GPU instanced foliage — opt-in, registered with the GPUResourceManager so
    // instanced geometries and wind materials are released on scene reset.
    if (this.enableFoliage) {
      this.foliageRenderer = new FoliageRenderer({
        ...this.foliageConfig,
        gpuResourceManager: this.gpuResourceManager,
      });
    }

    // Day/night cycle — opt-in, drives sun/moon trajectory and lighting.
    if (this.enableDayNightCycle) {
      this.dayNightController = new DayNightCycleController(
        this.dayNightConfig,
        this.csmService,
        this.gpuResourceManager,
      );
    }

    // Weather atmosphere bridge — opt-in, connects weather presets to fog,
    // weather particles, and day/night lighting multipliers.
    if (this.enableWeatherBridge) {
      this.weatherBridge = new WeatherAtmosphereBridge(
        this.weatherBridgeConfig,
        this.fogService,
        this.weatherService,
        this.dayNightController,
        this.gpuResourceManager,
      );
    }
  }

  /**
   * Initialize the full environment: capture prior state, build the sky dome,
   * the directional + ambient lights, fog, and the clear colour. Returns the
   * sky coordinator so callers can drive time-of-day / weather.
   */
  init(): AtmosphericSkyCoordinator {
    if (this.disposed) throw new Error('[EnvironmentInitializer] disposed');

    this.capture();

    // 1. SKY — scene.background + scene.fog, matched to the weather preset
    //    horizon so there is no seam. This is the half the old code inherited
    //    from whoever created the scene.
    const weather = this.resolveWeatherPreset();
    const horizon = weather.fogColor instanceof THREE.Color ? weather.fogColor.getHex() : 0x05070e;
    const top = weather.skyTop instanceof THREE.Color ? weather.skyTop.getHex() : 0x03040a;

    this.scene.background = new THREE.Color(this.clearColor ?? horizon);
    initFog({ color: horizon, density: weather.fogDensity });

    // 2. SKYBOX — atmospheric dome, camera-anchored, render-order background.
    this.sky = new AtmosphericSkyCoordinator(
      {
        getScene: () => this.scene,
        getCamera: () => null,
      },
      { radius: this.skyRadius },
    );
    this.sky.setTimeOfDay(this.timeOfDay);
    this.sky.setNightSky(
      new THREE.Color(top),
      new THREE.Color(horizon),
      0,
    );

    // Build a Three.js mesh for the sky so it participates in the scene graph.
    const uniforms = buildAtmosphericSkyUniforms();
    const skyMaterial = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: ATMOSPHERIC_SKY_VERTEX_SHADER,
      fragmentShader: ATMOSPHERIC_SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
      transparent: false,
    });
    const skyGeometry = new THREE.SphereGeometry(this.skyRadius, 48, 32);
    this.skyMesh = new THREE.Mesh(skyGeometry, skyMaterial);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -1000;
    this.skyMesh.name = 'environment_sky';
    this.scene.add(this.skyMesh);

    // 3. BASIC LIGHTING — directional sun + ambient.
    this.ambientLight = new THREE.AmbientLight(0xffffff, this.ambientIntensity);
    this.ambientLight.name = 'environment_ambient';
    this.scene.add(this.ambientLight);

    this.directionalLight = new THREE.DirectionalLight(0xffffff, this.lightIntensity);
    this.directionalLight.name = 'environment_directional';
    this.directionalLight.position.set(10, 20, 10);
    this.directionalLight.castShadow = this.castShadows;
    this.scene.add(this.directionalLight);

    // ── Render-cycle wiring ──────────────────────────────────────────────
    //
    // Camera occlusion sphere cast runs in the render channel (after camera and
    // player transforms are final for the frame). CSM cascade matrices also run
    // in the render channel so shadow cameras track the live frustum. Tier time
    // uniforms, melee trails, combat text and weather advance in the update
    // channel so they keep stepping at a fixed cadence independent of render.
    this.renderUnsub = onRender(() => {
      this.occlusionService?.update();
      this.csmService?.update();
    });

    this.updateUnsub = onUpdate((deltaSeconds: number) => {
      for (const tier of this.tierMaterials) {
        advanceTierTime(tier, deltaSeconds);
      }
      this.meleeTrailService?.update(deltaSeconds);
      this.combatTextService?.update(deltaSeconds);
      this.weatherService?.update(deltaSeconds);
      this.particleSystem?.update(deltaSeconds);
      this.decalService?.update(deltaSeconds);
      this.fogService?.update(deltaSeconds);
      this.foliageRenderer?.update(deltaSeconds);
      this.dayNightController?.update(deltaSeconds);
      this.weatherBridge?.update(deltaSeconds);
    });

    return this.sky;
  }

  /**
   * Render one frame. If post-processing is active, the scene is rendered
   * through the pipeline (bloom + tone mapping); otherwise the standard
   * renderer path is used.
   */
  public render(scene: THREE.Scene, camera: THREE.Camera): void {
    if (this.enablePostProcessing && this.postProcessing) {
      this.postProcessing.render(scene, camera);
    } else {
      const renderer = this.renderer;
      if (renderer) renderer.render(scene, camera);
    }
  }

  /** Handle window resize for post-processing targets. */
  public onResize(width: number, height: number): void {
    this.postProcessing?.onResize(width, height);
  }

  /** Dispose the environment and restore the previously captured state. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // Unsubscribe render/update callbacks.
    if (this.renderUnsub) {
      this.renderUnsub();
      this.renderUnsub = null;
    }
    if (this.updateUnsub) {
      this.updateUnsub();
      this.updateUnsub = null;
    }

    // Reset occlusion service (restores all faded meshes to solid).
    if (this.occlusionService) {
      this.occlusionService.setEnabled(false);
      this.occlusionService = null;
    }

    // Dispose VFX services (releases meshes, materials, atlas texture).
    if (this.meleeTrailService) {
      this.meleeTrailService.dispose();
      this.meleeTrailService = null;
    }
    if (this.combatTextService) {
      this.combatTextService.dispose();
      this.combatTextService = null;
    }
    if (this.csmService) {
      this.csmService.dispose();
      this.csmService = null;
    }
    if (this.weatherService) {
      this.weatherService.dispose();
      this.weatherService = null;
    }
    if (this.postProcessing) {
      this.postProcessing.dispose();
      this.postProcessing = null;
    }
    if (this.particleSystem) {
      this.particleSystem.dispose();
      this.particleSystem = null;
    }
    if (this.decalService) {
      this.decalService.dispose();
      this.decalService = null;
    }
    if (this.fogService) {
      this.fogService.dispose();
      this.fogService = null;
    }
    if (this.foliageRenderer) {
      this.foliageRenderer.dispose();
      this.foliageRenderer = null;
    }
    if (this.dayNightController) {
      this.dayNightController.dispose();
      this.dayNightController = null;
    }
    if (this.weatherBridge) {
      this.weatherBridge.dispose();
      this.weatherBridge = null;
    }
    if (this.ssaoService) {
      this.ssaoService.dispose();
      this.ssaoService = null;
    }
    if (this.dofService) {
      this.dofService.dispose();
      this.dofService = null;
    }

    // Remove sky mesh.
    if (this.skyMesh && this.skyMesh.parent) {
      this.skyMesh.parent.remove(this.skyMesh);
    }
    this.skyMesh = null;

    // Dispose sky coordinator.
    if (this.sky) {
      this.sky.dispose();
      this.sky = null;
    }

    // Remove lights.
    if (this.ambientLight && this.ambientLight.parent) {
      this.ambientLight.parent.remove(this.ambientLight);
    }
    this.ambientLight = null;
    if (this.directionalLight && this.directionalLight.parent) {
      this.directionalLight.parent.remove(this.directionalLight);
    }
    this.directionalLight = null;

    // Restore captured state verbatim.
    if (this.captured) {
      this.scene.background = this.captured.background;
      this.scene.fog = this.captured.fog;
      this.captured = null;
    }
  }

  /** Whether init() has run and dispose() has not. */
  get isActive(): boolean {
    return !this.disposed && this.sky !== null;
  }

  // ════════════════════════════════════════════════════════════════════════════
  // LIVE RUNTIME SETTERS / GETTERS — for options menu / admin panel wiring
  // ════════════════════════════════════════════════════════════════════════════

  /** Enable/disable post-processing (bloom + tone mapping) at runtime. */
  public setPostProcessing(enabled: boolean): void {
    this.enablePostProcessing = enabled;
  }

  /** Enable/disable SSAO at runtime. */
  public setSSAO(enabled: boolean): void {
    this.enableSSAO = enabled;
  }

  /** Enable/disable Depth of Field at runtime. */
  public setDepthOfField(enabled: boolean): void {
    this.enableDepthOfField = enabled;
    this.dofService?.setEnabled(enabled);
  }

  /** Enable/disable cascaded shadow maps at runtime. */
  public setCascadedShadows(enabled: boolean): void {
    this.enableCascadedShadows = enabled;
    this.csmService?.setEnabled?.(enabled);
  }

  /** Enable/disable screen-space weather at runtime. */
  public setScreenSpaceWeather(enabled: boolean): void {
    this.enableScreenSpaceWeather = enabled;
    this.weatherService?.setWeather(enabled ? this.weatherService.getWeatherState().type : 'clear', enabled ? 1 : 0);
  }

  /** Set weather type and intensity at runtime. */
  public setWeather(type: 'rain' | 'snow' | 'ash' | 'clear', intensity: number): void {
    this.weatherService?.setWeather(type, intensity);
  }

  /** Set weather intensity only (keeps current type). Range [0, 1]. */
  public setWeatherIntensity(intensity: number): void {
    this.weatherService?.setWeatherIntensity(intensity);
  }

  /** Enable/disable day/night cycle at runtime. */
  public setDayNightCycle(enabled: boolean): void {
    this.enableDayNightCycle = enabled;
  }

  /** Enable/disable camera occlusion dither-fade at runtime. */
  public setCameraOcclusion(enabled: boolean): void {
    this.enableCameraOcclusion = enabled;
    this.occlusionService?.setEnabled?.(enabled);
  }

  /** Enable/disable melee ribbon trails at runtime. */
  public setMeleeTrails(enabled: boolean): void {
    this.enableMeleeTrails = enabled;
  }

  /** Enable/disable floating combat text at runtime. */
  public setFloatingCombatText(enabled: boolean): void {
    this.enableFloatingCombatText = enabled;
  }

  /** Enable/disable GPU particles at runtime. */
  public setParticles(enabled: boolean): void {
    this.enableParticles = enabled;
  }

  /** Enable/disable decal projection at runtime. */
  public setDecals(enabled: boolean): void {
    this.enableDecals = enabled;
  }

  /** Enable/disable volumetric fog at runtime. */
  public setVolumetricFog(enabled: boolean): void {
    this.enableVolumetricFog = enabled;
  }

  /** Enable/disable GPU instanced foliage at runtime. */
  public setFoliage(enabled: boolean): void {
    this.enableFoliage = enabled;
  }

  /** Read the current environment configuration snapshot. */
  public getConfig(): {
    enablePostProcessing: boolean;
    enableSSAO: boolean;
    enableDepthOfField: boolean;
    enableCascadedShadows: boolean;
    enableScreenSpaceWeather: boolean;
    enableDayNightCycle: boolean;
    enableCameraOcclusion: boolean;
    enableMeleeTrails: boolean;
    enableFloatingCombatText: boolean;
    enableParticles: boolean;
    enableDecals: boolean;
    enableVolumetricFog: boolean;
    enableFoliage: boolean;
    weather: { type: 'rain' | 'snow' | 'ash' | 'clear'; intensity: number };
    postProcessing: Required<PostProcessingConfig>;
    depthOfField: DepthOfFieldConfig;
    ssao: Required<SSAOConfig>;
  } {
    return {
      enablePostProcessing: this.enablePostProcessing,
      enableSSAO: this.enableSSAO,
      enableDepthOfField: this.enableDepthOfField,
      enableCascadedShadows: this.enableCascadedShadows,
      enableScreenSpaceWeather: this.enableScreenSpaceWeather,
      enableDayNightCycle: this.enableDayNightCycle,
      enableCameraOcclusion: this.enableCameraOcclusion,
      enableMeleeTrails: this.enableMeleeTrails,
      enableFloatingCombatText: this.enableFloatingCombatText,
      enableParticles: this.enableParticles,
      enableDecals: this.enableDecals,
      enableVolumetricFog: this.enableVolumetricFog,
      enableFoliage: this.enableFoliage,
      weather: this.weatherService?.getWeatherState() ?? { type: 'clear', intensity: 0 },
      postProcessing: this.postProcessing?.getConfig() ?? {
        enableBloom: true,
        bloomThreshold: 0.8,
        bloomIntensity: 1.2,
        bloomBlurPasses: 3,
        enableToneMapping: true,
        exposure: 1.0,
        saturation: 1.0,
        contrast: 1.0,
        vignette: 0.4,
      },
      depthOfField: this.dofService?.getConfig() ?? {
        focusDistance: 10,
        aperture: 2.8,
        focalLength: 50,
        maxBlurRadius: 8,
        blurPasses: 2,
        focusTarget: null,
      },
      ssao: this.ssaoService?.getConfig() ?? {
        radius: 0.5,
        samples: 16,
        bias: 0.025,
        strength: 1.0,
        blurPasses: 2,
        depthThreshold: 0.01,
      },
    };
  }

  /** Capture the current scene background/fog so dispose() can restore them. */
  private capture(): void {
    this.captured = {
      background: this.scene.background ? this.scene.background.clone() : null,
      fog: this.scene.fog,
      ambientLight: null,
      directionalLight: null,
      skyMesh: null,
    };
  }

  /** Resolve the weather preset to a fresh mutable copy. */
  private resolveWeatherPreset(): { skyTop: THREE.Color; skyHorizon: THREE.Color; fogColor: THREE.Color; fogDensity: number } {
    const presets: Record<NonNullable<EnvironmentOptions['weatherPreset']>, () => { skyTop: THREE.Color; skyHorizon: THREE.Color; fogColor: THREE.Color; fogDensity: number }> = {
      clear_day: () => ({
        skyTop: new THREE.Color(0x6fa8dc),
        skyHorizon: new THREE.Color(0x9fd0e8),
        fogColor: new THREE.Color(0x9fd0e8),
        fogDensity: 0.004,
      }),
      clear_night: () => ({
        skyTop: new THREE.Color(0x03040a),
        skyHorizon: new THREE.Color(0x05070e),
        fogColor: new THREE.Color(0x05070e),
        fogDensity: 0.006,
      }),
      overcast_mist: () => ({
        skyTop: new THREE.Color(0x0b0d13),
        skyHorizon: new THREE.Color(0x111318),
        fogColor: new THREE.Color(0x111318),
        fogDensity: 0.014,
      }),
      storm_front: () => ({
        skyTop: new THREE.Color(0x07070a),
        skyHorizon: new THREE.Color(0x0d0d11),
        fogColor: new THREE.Color(0x0d0d11),
        fogDensity: 0.02,
      }),
      lunar_eclipse: () => ({
        skyTop: new THREE.Color(0x05040c),
        skyHorizon: new THREE.Color(0x0f070e),
        fogColor: new THREE.Color(0x0f070e),
        fogDensity: 0.007,
      }),
    };
    const build = presets[this.weatherPreset] ?? presets.clear_day;
    return build();
  }
}
