/**
 * EngineShowcaseGame — Game 54, a tech-demo diorama for the `client/src/engine`
 * environment stack that the main game never adopted.
 *
 * ENGINE FEATURE: `engine-environment-showcase` (wave 1) — the EnvironmentInitializer
 * module and the services it opts into. The diorama exercises, in one framed
 * scene: sky dome + fog capture/restore, directional/ambient lighting,
 * CascadedShadowMapService, DayNightCycleController, WeatherAtmosphereBridge
 * (fog + screen weather + day/night multipliers), screen-space weather,
 * VolumetricFogService, CameraOcclusionService, plus the game-owned pieces the
 * initializer has no world layout for: TerrainChunkRenderer (BiomeBlend splat
 * layers + LODCrossFade), FoliageRenderer (FoliageWind material), a
 * WaterSurfaceShader pond, and ProceduralTierShaders equipment materials on a
 * rotating rack (the one module with no live equivalent anywhere else).
 *
 * HONEST LIMITS (stage physics, not bugs):
 * - The stage suspends shadow casting on the game group every frame and renders
 *   the stage layer only. CSM/DayNight therefore drive the engine-GLOBAL sun
 *   by their documented design and are exercised (constructed, ticked,
 *   disposed) without their shadows landing on this diorama; the visible sun
 *   here is the initializer's own directional, stamped onto the stage layer.
 * - Services add meshes to the scene root on the default layer; this game
 *   stamps each construction's additions onto the stage layer (same diff trick
 *   as MinigameStage) or the sky/lights/terrain would be invisible.
 * - Foliage scatters at y=0 (module behaviour); terrain amplitude is kept
 *   gentle so instances sit acceptably.
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../types';
import { getScene } from '@engine/2-systems/render/Scene';
import { getRenderer } from '@engine/2-systems/render/Renderer';
import { EnvironmentInitializer } from '@engine/engine/rendering/EnvironmentInitializer';
import { TerrainChunkRenderer, type TerrainChunkRendererConfig } from '@engine/engine/rendering/TerrainChunkRenderer';
import { FoliageRenderer } from '@engine/engine/rendering/FoliageRenderer';
import { GPUResourceManager } from '@engine/engine/gpu/GPUResourceManager';
import { buildWaterSurfaceMaterial, advanceWaterTime, type WaterSurfaceMaterial } from '@engine/engine/shaders/WaterSurfaceShader';
import {
  buildTierMaterial,
  advanceTierTime,
  type TierMaterialResult,
  type EquipmentTier,
} from '@engine/engine/shaders/ProceduralTierShaders';

const POND_CENTER = { x: 9, z: 7 };
const POND_RADIUS = 3.4;
const PLINTH_POS = { x: -9, z: -7 };

/** Seeded LCG so the diorama is identical on every load (and in tests). */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s >>> 0) / 0xffffffff;
  };
}

/** Gentle rolling height with a flattened pond basin carved at POND_CENTER. */
function terrainHeight(x: number, z: number): number {
  let h = 1.5 * Math.sin(x * 0.11) * Math.cos(z * 0.13) + 0.65 * Math.sin(x * 0.31 + z * 0.21);
  const dPond = Math.hypot(x - POND_CENTER.x, z - POND_CENTER.z);
  if (dPond < 6) {
    const t = Math.min(1, Math.max(0, (dPond - 3.4) / 2.6));
    const smooth = t * t * (3 - 2 * t);
    h = -1.6 + (h + 1.6) * smooth;
  }
  const dPlinth = Math.hypot(x - PLINTH_POS.x, z - PLINTH_POS.z);
  if (dPlinth < 5) {
    const t = Math.min(1, Math.max(0, (dPlinth - 3) / 2));
    const smooth = t * t * (3 - 2 * t);
    h = 0.35 + (h - 0.35) * smooth;
  }
  return h;
}

export class EngineShowcaseGame implements Minigame {
  readonly id = minigameId('engine_showcase');

  private time = 0;
  private env: EnvironmentInitializer | null = null;
  private terrain: TerrainChunkRenderer | null = null;
  private foliage: FoliageRenderer | null = null;
  private manager: GPUResourceManager | null = null;
  private water: WaterSurfaceMaterial | null = null;
  private tierMaterials: TierMaterialResult[] = [];
  private pond: THREE.Mesh | null = null;
  private rack: THREE.Group | null = null;
  private beacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.time = 0;
    this.env = null;
    this.terrain = null;
    this.foliage = null;
    this.manager = null;
    this.water = null;
    this.tierMaterials = [];
    this.pond = null;
    this.rack = null;
    this.beacon = null;

    const scene = getScene();
    const cameraPos = ctx.camera
      ? { x: ctx.camera.position.x, y: ctx.camera.position.y, z: ctx.camera.position.z }
      : { x: 24, y: 16, z: 24 };

    // One shared GPU owner for every registration this game makes. Null only
    // where no renderer exists yet (headless tests) — services that require
    // one are then skipped, the diorama props below still build.
    const renderer = getRenderer();
    const gl = renderer?.getContext();
    if (gl) this.manager = new GPUResourceManager(gl);

    // ── Environment stack (sky, fog, lights, CSM, day/night, weather) ──────
    try {
      const before = scene ? new Set(scene.children) : null;
      this.env = new EnvironmentInitializer({
        skyRadius: 320,
        timeOfDay: 9.5,
        weatherPreset: 'clear_day',
        castShadows: true,
        player: ctx.scene,
        enableCascadedShadows: true,
        enableScreenSpaceWeather: true,
        enableDayNightCycle: true,
        enableWeatherBridge: true,
        enableVolumetricFog: true,
        enableCameraOcclusion: true,
      });
      this.env.init();
      this.env.setWeather('rain', 0.3);
      if (scene && before) this.stampAdditions(ctx, scene, before);
    } catch {
      this.env = null;
    }

    // ── Terrain chunk (biome splat layers + LOD cross-fade) ────────────────
    if (this.manager && scene) {
      try {
        const before = new Set(scene.children);
        const config: TerrainChunkRendererConfig = {
          biome: {
            grass: { texture: this.makeNoiseTexture(0x4a7c3a, 11), uvScale: 8 },
            dirt: { texture: this.makeNoiseTexture(0x8a6b4a, 23), uvScale: 8 },
            rock: { texture: this.makeNoiseTexture(0x7a7a80, 37), uvScale: 6 },
            snow: { texture: this.makeNoiseTexture(0xeef2f5, 53), uvScale: 6 },
            snowHeight: 6,
            grassHeight: 1.2,
            rockSlope: 0.55,
          },
          lod: { lodFadeFactor: 1 },
          gpuResourceManager: this.manager,
          cullDistance: 160,
        };
        this.terrain = new TerrainChunkRenderer(config);
        this.terrain.addChunk('showcase', this.makeTerrainGeometry(), { x: 0, y: 0, z: 0 });
        this.stampAdditions(ctx, scene, before);
      } catch {
        this.terrain = null;
      }

      // ── Foliage scatter (wind-shader instancing) ─────────────────────────
      try {
        const before = new Set(scene.children);
        this.foliage = new FoliageRenderer({
          gpuResourceManager: this.manager,
          maxInstancesPerType: 3000,
          baseDensity: { grass: 700, bush: 50, tree: 22, rock: 36 },
          densityFadeStart: 100,
          densityFadeEnd: 400,
        });
        this.foliage.scatter(
          'showcase',
          { x: 0, y: 0, z: 0 },
          15,
          { grass: 1, dirt: 0.35, rock: 0.45, snow: 0 },
          cameraPos,
        );
        this.stampAdditions(ctx, scene, before);
      } catch {
        this.foliage = null;
      }
    }

    // ── Pond (water surface shader, game-owned mesh in the stage group) ────
    try {
      this.water = buildWaterSurfaceMaterial(
        { deepColor: 0x0b3d5c, shallowColor: 0x3f8fb5, foamColor: 0xdff2ff },
        this.manager,
      );
      const pondGeo = new THREE.CircleGeometry(POND_RADIUS, 40);
      pondGeo.rotateX(-Math.PI / 2);
      this.pond = new THREE.Mesh(pondGeo, this.water.material);
      this.pond.position.set(POND_CENTER.x, -0.7, POND_CENTER.z);
      ctx.scene.add(this.pond);
      ctx.registerTeardown(pondGeo);
    } catch {
      this.water = null;
      this.pond = null;
    }

    // ── Tier material rack (ProceduralTierShaders) ─────────────────────────
    this.rack = new THREE.Group();
    this.rack.position.set(PLINTH_POS.x, terrainHeight(PLINTH_POS.x, PLINTH_POS.z), PLINTH_POS.z);
    ctx.scene.add(this.rack);
    ctx.registerTeardown(() => ctx.scene?.remove(this.rack!));
    const plinthGeo = new THREE.BoxGeometry(7.5, 0.5, 1.8);
    const plinthMat = new THREE.MeshLambertMaterial({ color: 0x5a5348 });
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.y = 0.1;
    this.rack.add(plinth);
    ctx.registerTeardown(plinthGeo);
    ctx.registerTeardown(plinthMat);
    for (let tier = 0; tier <= 4; tier++) {
      const geo = new THREE.BoxGeometry(0.95, 0.95, 0.95);
      let material: THREE.Material;
      if (this.manager) {
        try {
          const built = buildTierMaterial(tier as EquipmentTier, this.manager);
          this.tierMaterials.push(built);
          material = built.material;
        } catch {
          material = new THREE.MeshLambertMaterial({ color: 0x999999 });
        }
      } else {
        material = new THREE.MeshLambertMaterial({ color: 0x999999 });
      }
      const cube = new THREE.Mesh(geo, material);
      cube.position.set(-2.8 + tier * 1.4, 0.85, 0);
      this.rack.add(cube);
      ctx.registerTeardown(geo);
      ctx.registerTeardown(material);
    }

    // ── Beacon (score/time marker) ─────────────────────────────────────────
    const beaconGeo = new THREE.OctahedronGeometry(0.32);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffd166 });
    this.beacon = new THREE.Mesh(beaconGeo, beaconMat);
    this.beacon.position.set(0, 4.2, 0);
    ctx.scene.add(this.beacon);
    ctx.registerTeardown(() => ctx.scene?.remove(this.beacon!));
    ctx.registerTeardown(beaconGeo);
    ctx.registerTeardown(beaconMat);
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    this.time += dt;
    const cam = ctx.camera?.position ?? new THREE.Vector3(24, 16, 24);
    this.terrain?.update({ x: cam.x, y: cam.y, z: cam.z });
    this.foliage?.update(dt);
    if (this.water) advanceWaterTime(this.water, dt);
    for (const tier of this.tierMaterials) advanceTierTime(tier, dt);
    if (this.rack) {
      const boosting = input?.pointerDown === true || (input?.keys.has('Space') ?? false);
      this.rack.rotation.y += dt * (boosting ? 1.6 : 0.35);
    }
    if (this.beacon) {
      this.beacon.position.y = 4.2 + Math.sin(this.time * 2.1) * 0.18;
      this.beacon.rotation.y += dt * 1.8;
    }
    // Weather bridge exercise: gentle intensity breathing.
    this.env?.setWeatherIntensity(0.32 + 0.18 * Math.sin(this.time * 0.13));
  }

  getScore(): number {
    return Math.floor(this.time);
  }

  teardown(ctx: MinigameContext): void {
    this.env?.dispose();
    this.env = null;
    this.terrain?.dispose();
    this.terrain = null;
    this.foliage?.dispose();
    this.foliage = null;
    if (this.water) {
      this.water.material.dispose();
      this.water = null;
    }
    for (const tier of this.tierMaterials) tier.material.dispose();
    this.tierMaterials = [];
    if (this.pond) {
      ctx.scene?.remove(this.pond);
      this.pond = null;
    }
    if (this.rack) {
      ctx.scene?.remove(this.rack);
      this.rack = null;
    }
    if (this.beacon) {
      ctx.scene?.remove(this.beacon);
      this.beacon = null;
    }
    // Shared owner last: releases whatever terrain/foliage/tier registered.
    this.manager?.dispose();
    this.manager = null;
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  /**
   * Stamp scene-root additions (services add there on the default layer)
   * onto every layer bit the stage group carries, so the stage camera sees
   * them. The group mask is read, never hard-coded — the layer is owned by
   * the stage, not by this game.
   */
  private stampAdditions(ctx: MinigameContext, scene: THREE.Scene, before: ReadonlySet<THREE.Object3D>): void {
    const mask = ctx.scene.layers.mask;
    for (const child of scene.children) {
      if (before.has(child)) continue;
      child.traverse((object) => {
        for (let bit = 0; bit < 31; bit++) {
          if (mask & (1 << bit)) object.layers.enable(bit);
        }
      });
    }
  }

  private makeTerrainGeometry(): THREE.BufferGeometry {
    const geo = new THREE.PlaneGeometry(34, 34, 40, 40);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, terrainHeight(x, z));
    }
    geo.computeVertexNormals();
    return geo;
  }

  /** Speckled canvas texture in one base colour (seeded → identical diorama). */
  private makeNoiseTexture(baseHex: number, seed: number): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d');
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    if (!g) return tex;
    const base = new THREE.Color(baseHex);
    const img = g.createImageData(size, size);
    const rnd = makeRng(seed * 7919 + 13);
    for (let i = 0; i < img.data.length; i += 4) {
      const shade = 0.82 + rnd() * 0.36;
      img.data[i] = Math.min(255, base.r * 255 * shade);
      img.data[i + 1] = Math.min(255, base.g * 255 * shade);
      img.data[i + 2] = Math.min(255, base.b * 255 * shade);
      img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    tex.needsUpdate = true;
    return tex;
  }
}
