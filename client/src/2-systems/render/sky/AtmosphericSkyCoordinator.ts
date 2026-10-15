import * as THREE from 'three';
import { getScene, addToScene, removeFromScene } from '../Scene';
import { getCamera } from '../Camera';
import type { RenderOriginShift } from '../world/RenderOriginShift';
import { getAtmosphericSkyShader } from './AtmosphericSkyShader';
import {
  clonePreset,
  defaultSkyUniforms,
  SKY_WEATHER_PRESETS,
  type SkyCloudConfig,
  type SkyUniforms,
  type SkyWeatherPreset,
} from './AtmosphericSkyContract';

export interface AtmosphericSkyOptions {
  domeRadius?: number;
  weatherPreset?: keyof typeof SKY_WEATHER_PRESETS;
  renderOrder?: number;
  followCamera?: boolean;
}

export interface AtmosphericSkyState {
  presetId: string;
  timeSeconds: number;
  moonPhase: number;
  sunAzimuthDegrees: number;
  sunElevationDegrees: number;
  moonAzimuthDegrees: number;
  moonElevationDegrees: number;
  cloudsEnabled: boolean;
  cloudCoverage: number;
}

export class AtmosphericSkyCoordinator {
  private scene: THREE.Scene | null = null;
  private camera: THREE.Camera | null = null;
  private renderOrigin: RenderOriginShift | null = null;

  private skyMesh: THREE.Mesh | null = null;
  private skyMaterial: THREE.ShaderMaterial | null = null;
  private skyGeometry: THREE.SphereGeometry | null = null;

  private uniforms: SkyUniforms;
  private currentPreset: SkyWeatherPreset;
  private timeSeconds = 0;
  private deltaTime = 0;
  private disposedFlag = false;
  private followCamera = true;

  private sunDirection = new THREE.Vector3(0, 1, 0);
  private moonDirection = new THREE.Vector3(0, -1, 0);
  private cameraPosition = new THREE.Vector3(0, 0, 0);
  private renderOriginVec = new THREE.Vector3(0, 0, 0);

  constructor(options: AtmosphericSkyOptions = {}) {
    const presetKey = options.weatherPreset ?? 'clearNight';
    this.currentPreset = clonePreset(SKY_WEATHER_PRESETS[presetKey] as SkyWeatherPreset);
    this.uniforms = defaultSkyUniforms();
    this.followCamera = options.followCamera ?? true;
    this._applyPresetToUniforms();
    this._buildSky(options);
    this.scene = getScene();
    if (this.scene && this.skyMesh) {
      addToScene(this.skyMesh);
    }
    this.camera = getCamera();
  }

  private _applyPresetToUniforms(): void {
    const p = this.currentPreset;
    // atmosphere
    if (p.atmosphere.rayleighCoefficient) {
      this.uniforms.uRayleighCoeff.copy(p.atmosphere.rayleighCoefficient);
    }
    this.uniforms.uMieCoeff = p.atmosphere.mieCoefficient ?? this.uniforms.uMieCoeff;
    this.uniforms.uMieG = p.atmosphere.mieDirectionalG ?? this.uniforms.uMieG;
    this.uniforms.uRayleighBrightness = p.atmosphere.rayleighBrightness ?? this.uniforms.uRayleighBrightness;
    this.uniforms.uMieBrightness = p.atmosphere.mieBrightness ?? this.uniforms.uMieBrightness;
    this.uniforms.uExposure = p.atmosphere.exposure ?? this.uniforms.uExposure;
    this.uniforms.uOzone = p.atmosphere.ozoneContribution ?? this.uniforms.uOzone;
    this.uniforms.uTurbidity = p.atmosphere.turbidity ?? this.uniforms.uTurbidity;
    // stars
    this.uniforms.uStarsEnabled = p.starfield.enabled ? 1 : 0;
    this.uniforms.uStarsCount = p.starfield.count ?? this.uniforms.uStarsCount;
    this.uniforms.uStarTwinkleSpeed = p.starfield.twinkleSpeed ?? this.uniforms.uStarTwinkleSpeed;
    this.uniforms.uStarTwinkleAmp = p.starfield.twinkleAmplitude ?? this.uniforms.uStarTwinkleAmp;
    if (p.starfield.seed !== undefined) this.uniforms.uSeed = p.starfield.seed;
    // lunar
    this.uniforms.uLunarEnabled = p.lunar.enabled ? 1 : 0;
    this.uniforms.uLunarSize = p.lunar.size ?? this.uniforms.uLunarSize;
    this.uniforms.uLunarEarthshine = p.lunar.earthshine ?? this.uniforms.uLunarEarthshine;
    this.uniforms.uLunarCorona = p.lunar.corona ?? this.uniforms.uLunarCorona;
    this.uniforms.uLunarHalo = p.lunar.halo ?? this.uniforms.uLunarHalo;
    this.uniforms.uMoonPhase = p.lunar.phase ?? this.uniforms.uMoonPhase;
    // clouds
    this.uniforms.uCloudsEnabled = p.clouds.enabled ? 1 : 0;
    this.uniforms.uCloudSteps = p.clouds.steps ?? this.uniforms.uCloudSteps;
    this.uniforms.uCloudMaxDist = p.clouds.maxDistance ?? this.uniforms.uCloudMaxDist;
    this.uniforms.uCloudIntensity = p.clouds.intensity ?? this.uniforms.uCloudIntensity;
    const layers = p.clouds.layers || [];
    this.uniforms.uCloudLayerCount = Math.min(2, layers.length);
    if (layers[0]) {
      this.uniforms.uCloudAltitudes.x = layers[0].altitude;
      this.uniforms.uCloudAltitudes.y = layers[0].thickness;
      this.uniforms.uCloudCoverage = layers[0].coverage;
      this.uniforms.uCloudDensity = layers[0].density;
      this.uniforms.uCloudWind.set(layers[0].windDirection.x * layers[0].windSpeed, layers[0].windDirection.y * layers[0].windSpeed);
      this.uniforms.uCloudAnisotropy = layers[0].anisotropy;
      this.uniforms.uCloudScattering = layers[0].scattering;
      this.uniforms.uCloudAbsorption = layers[0].absorption;
    }
    if (layers[1]) {
      this.uniforms.uCloudAltitudes.z = layers[1].altitude;
      this.uniforms.uCloudAltitudes.w = layers[1].thickness;
    } else {
      this.uniforms.uCloudAltitudes.z = 0;
      this.uniforms.uCloudAltitudes.w = 0;
    }
  }

  private _buildSky(options: AtmosphericSkyOptions): void {
    const domeRadius = options.domeRadius ?? 10000;
    const { vertexShader, fragmentShader } = getAtmosphericSkyShader();
    this.skyGeometry = new THREE.SphereGeometry(domeRadius, 48, 32);
    this.skyMaterial = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: this._uniformsToThree(),
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
      transparent: false,
    });
    (this.skyMaterial as any).renderOrder = options.renderOrder ?? -1000;
    this.skyMesh = new THREE.Mesh(this.skyGeometry, this.skyMaterial);
    this.skyMesh.name = 'atmospheric-sky-dome';
    this.skyMesh.frustumCulled = false;
  }

  private _uniformsToThree(): Record<string, any> {
    const u = this.uniforms as any;
    return {
      uTime: { value: u.uTime },
      uDeltaTime: { value: u.uDeltaTime },
      uSeed: { value: u.uSeed },
      uSunDirection: { value: u.uSunDirection.clone() },
      uMoonDirection: { value: u.uMoonDirection.clone() },
      uCameraPosition: { value: u.uCameraPosition.clone() },
      uRenderOrigin: { value: u.uRenderOrigin.clone() },
      uMoonPhase: { value: u.uMoonPhase },
      uMoonIntensity: { value: u.uMoonIntensity },
      uSunIntensity: { value: u.uSunIntensity },
      uRayleighCoeff: { value: u.uRayleighCoeff.clone() },
      uMieCoeff: { value: u.uMieCoeff },
      uMieG: { value: u.uMieG },
      uRayleighBrightness: { value: u.uRayleighBrightness },
      uMieBrightness: { value: u.uMieBrightness },
      uExposure: { value: u.uExposure },
      uOzone: { value: u.uOzone },
      uTurbidity: { value: u.uTurbidity },
      uStarsEnabled: { value: u.uStarsEnabled },
      uStarsCount: { value: u.uStarsCount },
      uStarTwinkleSpeed: { value: u.uStarTwinkleSpeed },
      uStarTwinkleAmp: { value: u.uStarTwinkleAmp },
      uLunarEnabled: { value: u.uLunarEnabled },
      uLunarSize: { value: u.uLunarSize },
      uLunarEarthshine: { value: u.uLunarEarthshine },
      uLunarCorona: { value: u.uLunarCorona },
      uLunarHalo: { value: u.uLunarHalo },
      uCloudsEnabled: { value: u.uCloudsEnabled },
      uCloudSteps: { value: u.uCloudSteps },
      uCloudMaxDist: { value: u.uCloudMaxDist },
      uCloudCoverage: { value: u.uCloudCoverage },
      uCloudDensity: { value: u.uCloudDensity },
      uCloudWind: { value: u.uCloudWind.clone() },
      uCloudTime: { value: u.uCloudTime },
      uCloudIntensity: { value: u.uCloudIntensity },
      uCloudAnisotropy: { value: u.uCloudAnisotropy },
      uCloudScattering: { value: u.uCloudScattering },
      uCloudAbsorption: { value: u.uCloudAbsorption },
      uCloudAltitudes: { value: u.uCloudAltitudes.clone() },
      uCloudLayerCount: { value: u.uCloudLayerCount },
    };
  }

  private _syncUniformsToMaterial(): void {
    if (!this.skyMaterial) return;
    const m = this.skyMaterial.uniforms as any;
    const u = this.uniforms as any;
    m.uTime.value = u.uTime;
    m.uDeltaTime.value = u.uDeltaTime;
    m.uSeed.value = u.uSeed;
    m.uSunDirection.value.copy(u.uSunDirection);
    m.uMoonDirection.value.copy(u.uMoonDirection);
    m.uCameraPosition.value.copy(u.uCameraPosition);
    m.uRenderOrigin.value.copy(u.uRenderOrigin);
    m.uMoonPhase.value = u.uMoonPhase;
    m.uMoonIntensity.value = u.uMoonIntensity;
    m.uSunIntensity.value = u.uSunIntensity;
    m.uRayleighCoeff.value.copy(u.uRayleighCoeff);
    m.uMieCoeff.value = u.uMieCoeff;
    m.uMieG.value = u.uMieG;
    m.uRayleighBrightness.value = u.uRayleighBrightness;
    m.uMieBrightness.value = u.uMieBrightness;
    m.uExposure.value = u.uExposure;
    m.uOzone.value = u.uOzone;
    m.uTurbidity.value = u.uTurbidity;
    m.uStarsEnabled.value = u.uStarsEnabled;
    m.uStarsCount.value = u.uStarsCount;
    m.uStarTwinkleSpeed.value = u.uStarTwinkleSpeed;
    m.uStarTwinkleAmp.value = u.uStarTwinkleAmp;
    m.uLunarEnabled.value = u.uLunarEnabled;
    m.uLunarSize.value = u.uLunarSize;
    m.uLunarEarthshine.value = u.uLunarEarthshine;
    m.uLunarCorona.value = u.uLunarCorona;
    m.uLunarHalo.value = u.uLunarHalo;
    m.uCloudsEnabled.value = u.uCloudsEnabled;
    m.uCloudSteps.value = u.uCloudSteps;
    m.uCloudMaxDist.value = u.uCloudMaxDist;
    m.uCloudCoverage.value = u.uCloudCoverage;
    m.uCloudDensity.value = u.uCloudDensity;
    m.uCloudWind.value.copy(u.uCloudWind);
    m.uCloudTime.value = u.uCloudTime;
    m.uCloudIntensity.value = u.uCloudIntensity;
    m.uCloudAnisotropy.value = u.uCloudAnisotropy;
    m.uCloudScattering.value = u.uCloudScattering;
    m.uCloudAbsorption.value = u.uCloudAbsorption;
    m.uCloudAltitudes.value.copy(u.uCloudAltitudes);
    m.uCloudLayerCount.value = u.uCloudLayerCount;
    this.skyMaterial.needsUpdate = false;
  }

  private _updateDirectionsFromAngles(): void {
    const degToRad = THREE.MathUtils.degToRad;
    const azS = degToRad(this.sunAzimuthDegrees);
    const elS = degToRad(this.sunElevationDegrees);
    const horS = Math.cos(elS);
    this.sunDirection.set(Math.sin(azS) * horS, Math.sin(elS), Math.cos(azS) * horS);
    this.sunDirection.normalize();

    const azM = degToRad(this.moonAzimuthDegrees);
    const elM = degToRad(this.moonElevationDegrees);
    const horM = Math.cos(elM);
    this.moonDirection.set(Math.sin(azM) * horM, Math.sin(elM), Math.cos(azM) * horM);
    this.moonDirection.normalize();
  }

  setSunAngles(azimuthDegrees: number, elevationDegrees: number): void {
    this.sunAzimuthDegrees = THREE.MathUtils.euclideanModulo(azimuthDegrees, 360);
    this.sunElevationDegrees = THREE.MathUtils.clamp(elevationDegrees, -90, 90);
    this._updateDirectionsFromAngles();
  }

  setMoonAngles(azimuthDegrees: number, elevationDegrees: number, phase = this.currentPreset.lunar.phase ?? 0.25): void {
    this.moonAzimuthDegrees = THREE.MathUtils.euclideanModulo(azimuthDegrees, 360);
    this.moonElevationDegrees = THREE.MathUtils.clamp(elevationDegrees, -90, 90);
    this.currentPreset.lunar.phase = THREE.MathUtils.clamp(phase, 0, 1);
    this._updateDirectionsFromAngles();
  }

  setMoonPhase(phase: number): void {
    this.currentPreset.lunar.phase = THREE.MathUtils.clamp(phase, 0, 1);
    this.uniforms.uMoonPhase = this.currentPreset.lunar.phase;
  }

  setWeatherPreset(presetKey: keyof typeof SKY_WEATHER_PRESETS): void {
    this.currentPreset = clonePreset(SKY_WEATHER_PRESETS[presetKey] as SkyWeatherPreset);
    this._applyPresetToUniforms();
  }

  setCloudsConfig(cfg: Partial<SkyCloudConfig>): void {
    this.currentPreset.clouds = { ...this.currentPreset.clouds, ...cfg, layers: this.currentPreset.clouds.layers };
    this._applyPresetToUniforms();
  }

  setRenderOrigin(origin: RenderOriginShift | null): void {
    this.renderOrigin = origin;
  }

  getState(): AtmosphericSkyState {
    return {
      presetId: this.currentPreset.id,
      timeSeconds: this.timeSeconds,
      moonPhase: this.uniforms.uMoonPhase,
      sunAzimuthDegrees: this.sunAzimuthDegrees,
      sunElevationDegrees: this.sunElevationDegrees,
      moonAzimuthDegrees: this.moonAzimuthDegrees,
      moonElevationDegrees: this.moonElevationDegrees,
      cloudsEnabled: this.uniforms.uCloudsEnabled > 0,
      cloudCoverage: this.uniforms.uCloudCoverage,
    };
  }

  update(dt: number): void {
    if (this.disposedFlag) return;
    this.deltaTime = Math.max(0, dt);
    this.timeSeconds += this.deltaTime;
    this.uniforms.uTime = this.timeSeconds;
    this.uniforms.uDeltaTime = this.deltaTime;
    this.uniforms.uCloudTime = this.timeSeconds * 0.1;

    if (this.camera) {
      this.camera.getWorldPosition(this.cameraPosition);
    }
    if (this.renderOrigin) {
      this.renderOriginVec.set(this.renderOrigin.getOriginX(), this.renderOrigin.getOriginY(), this.renderOrigin.getOriginZ());
    } else {
      this.renderOriginVec.set(0, 0, 0);
    }

    this.uniforms.uCameraPosition.copy(this.cameraPosition);
    this.uniforms.uRenderOrigin.copy(this.renderOriginVec);
    this.uniforms.uSunDirection.copy(this.sunDirection);
    this.uniforms.uMoonDirection.copy(this.moonDirection);
    this.uniforms.uMoonPhase = this.currentPreset.lunar.phase ?? this.uniforms.uMoonPhase;

    if (this.skyMesh && this.followCamera) {
      this.skyMesh.position.copy(this.cameraPosition);
    }

    this._syncUniformsToMaterial();
  }

  dispose(): void {
    if (this.disposedFlag) return;
    if (this.skyMesh && this.scene) {
      removeFromScene(this.skyMesh);
    }
    this.skyMesh = null;
    if (this.skyMaterial) {
      this.skyMaterial.dispose();
      this.skyMaterial = null;
    }
    if (this.skyGeometry) {
      this.skyGeometry.dispose();
      this.skyGeometry = null;
    }
    this.scene = null;
    this.camera = null;
    this.renderOrigin = null;
    this.disposedFlag = true;
  }

  isDisposed(): boolean {
    return this.disposedFlag;
  }

  private sunAzimuthDegrees = 45;
  private sunElevationDegrees = 10;
  private moonAzimuthDegrees = 225;
  private moonElevationDegrees = 15;

  applyEnvironmentSync(data: {
    timeOfDay: number;
    sunAzimuth: number;
    sunElevation: number;
    moonAzimuth: number;
    moonElevation: number;
    moonPhase: number;
    timestamp: number;
  }): void {
    // Convert sun azimuth/elevation to our internal angles
    // Server uses 0=North, 90=East; Three.js uses different convention
    this.setSunAngles(data.sunAzimuth, data.sunElevation);
    this.setMoonAngles(data.moonAzimuth, data.moonElevation, data.moonPhase);
  }

}
