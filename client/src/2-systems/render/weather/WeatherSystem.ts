/**
 * WeatherSystem — viewport-local precipitation (rain / snow) for the Aurelia
 * frontier.
 *
 * The emitter origin is snapped to the camera every frame, so rain and snow
 * always paint inside the viewport and follow the player. Particles are
 * InstancedMesh billboards facing the camera; they fall, drift sideways, and
 * are recycled once they drop below the view band.
 *
 * Region mode (`auto`) reads the terrain height under the player: above
 * `snowThreshold` it snows, below it rains. A manual mode (`rain` / `snow`)
 * overrides the region, and `off` disables both emitters.
 *
 * Layer: 2-systems. Reads player position and terrain height through callbacks
 * so it never reaches up into 4-runtime. Owns its scene nodes and disposes
 * them on teardown.
 */

import * as THREE from 'three';
import type { WeatherPresetId } from '../sky/AtmosphericSkyContract';
import { getQualityTierProfile } from '../QualityTier';

export type WeatherMode = 'off' | 'rain' | 'snow' | 'auto';

export interface WeatherSystemOptions {
  scene: THREE.Scene;
  camera: THREE.Camera;
  /** Player world position, read each frame for region detection + emitter origin. */
  getPlayerPosition: () => { x: number; y: number; z: number } | null;
  /** Terrain height at (x, z), used for elevation-based region detection. */
  getTerrainHeight: (x: number, z: number) => number;
  /** Elevation (m) above which auto mode produces snow. Default 30. */
  snowThreshold?: number;
  /** Particles per emitter. Default 400. */
  capacity?: number;
}

interface Particle {
  active: boolean;
  age: number;
  lifetime: number;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  size: number;
}

interface Emitter {
  id: string;
  mesh: THREE.InstancedMesh;
  particles: Particle[];
  accumulator: number;
  config: Required<EmitterConfig>;
}

interface EmitterConfig {
  label: string;
  spawnRate: number;
  lifetime: { min: number; max: number };
  size: { min: number; max: number };
  velocity: { x: number; y: number; z: number };
  velocitySpread: { x: number; y: number; z: number };
  drift: number;
  gravity: number;
  colorStart: number;
  colorEnd: number;
  volume: { x: number; y: number; z: number };
  minHeight: number;
  maxHeight: number;
}

const DEFAULT_CAPACITY = 200;   // was 400 — half the particles per emitter
const DEFAULT_SNOW_THRESHOLD = 30;

/** Rain: fast, small, blue-grey, short-lived. */
const RAIN_CONFIG: EmitterConfig = {
  label: 'Rain',
  spawnRate: 60,   // was 260 — 4x fewer particles per second
  lifetime: { min: 0.4, max: 0.9 },
  size: { min: 0.05, max: 0.12 },
  velocity: { x: 0, y: -10, z: 0 },
  velocitySpread: { x: 0.6, y: 0, z: 0.6 },
  drift: 0.5,
  gravity: 0,
  colorStart: 0x9fb3c8,
  colorEnd: 0x6b83a0,
  volume: { x: 30, y: 14, z: 30 },
  minHeight: -12,
  maxHeight: 16,
};

/** Snow: slow, larger, white, long-lived, drifts sideways. */
const SNOW_CONFIG: EmitterConfig = {
  label: 'Snow',
  spawnRate: 30,   // was 110 — fewer particles per second
  lifetime: { min: 1.2, max: 2.4 },
  size: { min: 0.14, max: 0.3 },
  velocity: { x: 0, y: -2.2, z: 0 },
  velocitySpread: { x: 0.9, y: 0.4, z: 0.9 },
  drift: 1.4,
  gravity: 0,
  colorStart: 0xe8edf2,
  colorEnd: 0xb9c6d4,
  volume: { x: 34, y: 18, z: 34 },
  minHeight: -14,
  maxHeight: 20,
};

const colorScratch = new THREE.Color();
const positionScratch = new THREE.Vector3();
const quatScratch = new THREE.Quaternion();
const scaleScratch = new THREE.Vector3();
const matrixScratch = new THREE.Matrix4();

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export class WeatherSystem {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly getPlayerPosition: () => { x: number; y: number; z: number } | null;
  private readonly getTerrainHeight: (x: number, z: number) => number;
  private readonly snowThreshold: number;

  private mode: WeatherMode = 'off';   // was 'off' — weather starts disabled until a preset drives it
  private intensity = 0;               // was 1 — no precipitation until a sky preset enables it
  private active = false;
  private rain: Emitter | null = null;
  private snow: Emitter | null = null;
  private unsubUpdate: (() => void) | null = null;

  constructor(options: WeatherSystemOptions) {
    this.scene = options.scene;
    this.camera = options.camera;
    this.getPlayerPosition = options.getPlayerPosition;
    this.getTerrainHeight = options.getTerrainHeight;
    this.snowThreshold = options.snowThreshold ?? DEFAULT_SNOW_THRESHOLD;

    this.rain = this.createEmitter('rain', RAIN_CONFIG, options.capacity ?? DEFAULT_CAPACITY);
    this.snow = this.createEmitter('snow', SNOW_CONFIG, options.capacity ?? DEFAULT_CAPACITY);

    // Both meshes start invisible; update() shows the one matching the region.
    this.rain.mesh.visible = false;
    this.snow.mesh.visible = false;
    this.scene.add(this.rain.mesh);
    this.scene.add(this.snow.mesh);
  }

  /**
   * Force a weather mode. `auto` derives rain/snow from terrain elevation.
   */
  setMode(mode: WeatherMode): void {
    this.mode = mode;
    this.refreshVisibility();
  }

  /**
   * Map a sky weather preset to a weather mode. `null` disables precipitation.
   *
   * Precipitation intensity is scaled by the quality tier's
   * `particleCapacityMultiplier` — read HERE, at preset-apply time, so a tier
   * change takes effect on the next preset change rather than rebuilding
   * emitters mid-storm. `setIntensity` stays absolute for direct callers/tests.
   */
  setWeatherPreset(preset: WeatherPresetId | null): void {
    if (!preset) {
      this.setMode('off');
      this.setIntensity(0);
      return;
    }
    const tierMultiplier = getQualityTierProfile().particleCapacityMultiplier;
    switch (preset) {
      case 'clear_day':
        this.setMode('off');
        this.setIntensity(0);
        break;
      case 'clear_night':
        this.setMode('off');
        this.setIntensity(0);
        break;
      case 'overcast_mist':
        this.setMode('rain');
        this.setIntensity(0.35 * tierMultiplier);
        break;
      case 'storm_front':
        this.setMode('rain');
        this.setIntensity(1 * tierMultiplier);
        break;
      case 'lunar_eclipse':
        this.setMode('off');
        this.setIntensity(0);
        break;
    }
  }

  /** 0 disables precipitation, 1 is full spawn rate. */
  setIntensity(intensity: number): void {
    this.intensity = clamp01(intensity);
    this.refreshVisibility();
  }

  /** Pump particles one frame. Called from the game loop. */
  update(dt: number): void {
    if (!this.active || dt <= 0) return;

    const player = this.getPlayerPosition();
    const cam = this.camera.position;
    const originX = cam.x;
    const originY = cam.y;
    const originZ = cam.z;

    // Region: elevation above the threshold means snow, otherwise rain.
    let region: 'rain' | 'snow' | null = null;
    if (player) {
      const ground = this.getTerrainHeight(player.x, player.z);
      region = ground > this.snowThreshold ? 'snow' : 'rain';
    }

    const wantRain = this.mode === 'rain' || (this.mode === 'auto' && region === 'rain');
    const wantSnow = this.mode === 'snow' || (this.mode === 'auto' && region === 'snow');

    this.refreshVisibility(wantRain, wantSnow);

    if (wantRain && this.rain) this.updateEmitter(this.rain, dt, originX, originY, originZ);
    if (wantSnow && this.snow) this.updateEmitter(this.snow, dt, originX, originY, originZ);
  }

  getState(): {
    mode: WeatherMode;
    intensity: number;
    region: 'rain' | 'snow' | null;
    active: boolean;
    rainParticles: number;
    snowParticles: number;
  } {
    let region: 'rain' | 'snow' | null = null;
    if (this.getPlayerPosition) {
      const player = this.getPlayerPosition();
      if (player) {
        const ground = this.getTerrainHeight(player.x, player.z);
        region = ground > this.snowThreshold ? 'snow' : 'rain';
      }
    }
    return {
      mode: this.mode,
      intensity: this.intensity,
      region,
      active: this.active,
      rainParticles: this.rain ? this.countActive(this.rain) : 0,
      snowParticles: this.snow ? this.countActive(this.snow) : 0,
    };
  }

  /** Attach to the game loop so particles tick every frame. Returns a disposer. */
  attach(onUpdate: (cb: (dt: number) => void) => () => void): () => void {
    this.active = true;
    this.unsubUpdate = onUpdate((dt) => this.update(dt));
    return () => {
      this.unsubUpdate?.();
      this.unsubUpdate = null;
      this.active = false;
    };
  }

  dispose(): void {
    this.unsubUpdate?.();
    this.unsubUpdate = null;
    this.active = false;
    for (const emitter of [this.rain, this.snow]) {
      if (!emitter) continue;
      this.scene.remove(emitter.mesh);
      emitter.mesh.geometry.dispose();
      (emitter.mesh.material as THREE.Material).dispose();
    }
    this.rain = null;
    this.snow = null;
  }

  // ── internals ───────────────────────────────────────────────────────────

  private createEmitter(id: string, config: EmitterConfig, capacity: number): Emitter {
    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      vertexColors: true,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
    });
    const geometry = new THREE.PlaneGeometry(1, 1);
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = true;   // was false — cull weather emitters outside the frustum
    mesh.count = 0;
    mesh.userData.isWeatherEmitter = true;
    mesh.name = `weather_${id}`;

    const particles: Particle[] = Array.from({ length: capacity }, () => ({
      active: false,
      age: 0,
      lifetime: 0,
      position: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      size: 0,
    }));

    return { id, mesh, particles, accumulator: 0, config: config as Required<EmitterConfig> };
  }

  private refreshVisibility(wantRain?: boolean, wantSnow?: boolean): void {
    const rain = this.intensity > 0 && (wantRain ?? this.mode === 'rain');
    const snow = this.intensity > 0 && (wantSnow ?? this.mode === 'snow');
    if (this.rain) this.rain.mesh.visible = rain;
    if (this.snow) this.snow.mesh.visible = snow;
  }

  private updateEmitter(emitter: Emitter, dt: number, originX: number, originY: number, originZ: number): void {
    const cfg = emitter.config;
    const { particles } = emitter;

    // Spawn new particles.
    if (cfg.spawnRate > 0 && this.intensity > 0) {
      emitter.accumulator += dt * cfg.spawnRate * this.intensity;
      while (emitter.accumulator >= 1) {
        emitter.accumulator -= 1;
        this.spawnParticle(emitter, originX, originY, originZ);
      }
    }

    let activeCount = 0;
    const cutOffY = originY + cfg.minHeight;

    for (const p of particles) {
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.lifetime) {
        p.active = false;
        continue;
      }

      // Fall + sideways drift.
      p.velocity.y += cfg.gravity * dt;
      p.position.addScaledVector(p.velocity, dt);
      p.position.x += Math.sin(p.age * 2 + p.position.z) * cfg.drift * dt;

      // Recycle once below the view band.
      if (p.position.y < cutOffY) {
        this.spawnParticle(emitter, originX, originY, originZ, p);
        continue;
      }

      const t = p.age / p.lifetime;
      colorScratch.setHex(cfg.colorStart).lerp(new THREE.Color(cfg.colorEnd), t);

      positionScratch.copy(p.position);
      quatScratch.copy(this.camera.quaternion);
      matrixScratch.compose(positionScratch, quatScratch, scaleScratch.set(p.size, p.size, p.size));
      emitter.mesh.setMatrixAt(activeCount, matrixScratch);
      emitter.mesh.setColorAt(activeCount, colorScratch);
      activeCount += 1;
    }

    emitter.mesh.count = activeCount;
    emitter.mesh.instanceMatrix.needsUpdate = true;
    if (emitter.mesh.instanceColor) {
      emitter.mesh.instanceColor.needsUpdate = true;
    }

    if (activeCount === 0) emitter.mesh.count = 0;
  }

  private spawnParticle(
    emitter: Emitter,
    originX: number,
    originY: number,
    originZ: number,
    reuse?: Particle,
  ): Particle | null {
    const cfg = emitter.config;
    const p = reuse ?? this.nextFreeParticle(emitter);
    if (!p) return null;

    const vol = cfg.volume;
    p.active = true;
    p.age = 0;
    p.lifetime = lerp(cfg.lifetime.min, cfg.lifetime.max, Math.random());
    p.size = lerp(cfg.size.min, cfg.size.max, Math.random());
    p.position.set(
      originX + (Math.random() - 0.5) * vol.x,
      originY + cfg.maxHeight - Math.random() * (cfg.maxHeight - cfg.minHeight),
      originZ + (Math.random() - 0.5) * vol.z,
    );
    p.velocity.set(
      cfg.velocity.x + (Math.random() - 0.5) * cfg.velocitySpread.x,
      cfg.velocity.y + (Math.random() - 0.5) * cfg.velocitySpread.y,
      cfg.velocity.z + (Math.random() - 0.5) * cfg.velocitySpread.z,
    );
    return p;
  }

  private nextFreeParticle(emitter: Emitter): Particle | null {
    for (const p of emitter.particles) {
      if (!p.active) return p;
    }
    return null;
  }

  private countActive(emitter: Emitter): number {
    let n = 0;
    for (const p of emitter.particles) if (p.active) n += 1;
    return n;
  }
}
