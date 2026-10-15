import type * as THREE from 'three';

export type SkyTimeOfDay = 'dawn' | 'day' | 'dusk' | 'night';

export interface SkyCelestialConfig {
  sunDirection: THREE.Vector3;
  moonDirection: THREE.Vector3;
  moonPhase: number; // 0.0 (new) to 1.0 (full)
  moonIntensity: number;
  sunIntensity: number;
  timeHours: number;
}

export interface SkyStarfieldConfig {
  enabled: boolean;
  count: number;
  minMagnitude: number;
  maxMagnitude: number;
  twinkleSpeed: number;
  twinkleAmplitude: number;
  seed: number;
}

export interface SkyAtmosphereConfig {
  rayleighCoefficient: THREE.Vector3;
  mieCoefficient: number;
  mieDirectionalG: number;
  rayleighBrightness: number;
  mieBrightness: number;
  exposure: number;
  ozoneContribution: number;
  turbidity: number;
}

export interface SkyLunarConfig {
  enabled: boolean;
  size: number;
  earthshine: number;
  corona: number;
  halo: number;
  phase: number;
}

export interface SkyCloudLayerConfig {
  enabled: boolean;
  altitude: number;
  thickness: number;
  coverage: number;
  density: number;
  windSpeed: number;
  windDirection: THREE.Vector2;
  anisotropy: number;
  scattering: number;
  absorption: number;
}

export interface SkyCloudConfig {
  enabled: boolean;
  resolutionScale: number;
  steps: number;
  maxDistance: number;
  intensity: number;
  layers: SkyCloudLayerConfig[];
}

export interface SkyWeatherPreset {
  id: string;
  name: string;
  starfield: Partial<SkyStarfieldConfig>;
  atmosphere: Partial<SkyAtmosphereConfig>;
  lunar: Partial<SkyLunarConfig>;
  clouds: Partial<SkyCloudConfig>;
  ambientTint: THREE.Color;
  fogTint: THREE.Color;
  fogDensityMultiplier: number;
}

export interface SkyUniforms {
  uTime: number;
  uDeltaTime: number;
  uSeed: number;
  uSunDirection: THREE.Vector3;
  uMoonDirection: THREE.Vector3;
  uCameraPosition: THREE.Vector3;
  uRenderOrigin: THREE.Vector3;
  uMoonPhase: number;
  uMoonIntensity: number;
  uSunIntensity: number;
  uRayleighCoeff: THREE.Vector3;
  uMieCoeff: number;
  uMieG: number;
  uRayleighBrightness: number;
  uMieBrightness: number;
  uExposure: number;
  uOzone: number;
  uTurbidity: number;
  uStarsEnabled: number;
  uStarsCount: number;
  uStarTwinkleSpeed: number;
  uStarTwinkleAmp: number;
  uLunarEnabled: number;
  uLunarSize: number;
  uLunarEarthshine: number;
  uLunarCorona: number;
  uLunarHalo: number;
  uCloudsEnabled: number;
  uCloudSteps: number;
  uCloudMaxDist: number;
  uCloudCoverage: number;
  uCloudDensity: number;
  uCloudWind: THREE.Vector2;
  uCloudTime: number;
  uCloudIntensity: number;
  uCloudAnisotropy: number;
  uCloudScattering: number;
  uCloudAbsorption: number;
  uCloudAltitudes: THREE.Vector4;
  uCloudLayerCount: number;
}

export const SKY_WEATHER_PRESETS: Record<string, SkyWeatherPreset> = {
  clearNight: {
    id: 'clearNight',
    name: 'Clear Night',
    starfield: { enabled: true, count: 4096, minMagnitude: 2.0, maxMagnitude: 8.0, twinkleSpeed: 0.3, twinkleAmplitude: 0.4, seed: 1234567 },
    atmosphere: {
      rayleighCoefficient: undefined as any,
      mieCoefficient: 0.00001,
      mieDirectionalG: 0.8,
      rayleighBrightness: 0.8,
      mieBrightness: 0.05,
      exposure: 0.6,
      ozoneContribution: 0.001,
      turbidity: 1.0,
    } as Partial<SkyAtmosphereConfig>,
    lunar: { enabled: true, size: 0.08, earthshine: 0.08, corona: 0.25, halo: 0.15, phase: 0.25 },
    clouds: { enabled: false, resolutionScale: 0.5, steps: 16, maxDistance: 5000.0, intensity: 0.6, layers: [] },
    ambientTint: new (globalThis as any).THREE.Color(0x050510),
    fogTint: new (globalThis as any).THREE.Color(0x050510),
    fogDensityMultiplier: 0.6,
  },
  overcastMist: {
    id: 'overcastMist',
    name: 'Overcast Mist',
    starfield: { enabled: false },
    atmosphere: {
      rayleighCoefficient: undefined as any,
      mieCoefficient: 0.00015,
      mieDirectionalG: 0.7,
      rayleighBrightness: 0.6,
      mieBrightness: 0.4,
      exposure: 0.8,
      ozoneContribution: 0.001,
      turbidity: 1.5,
    } as Partial<SkyAtmosphereConfig>,
    lunar: { enabled: false },
    clouds: {
      enabled: true,
      resolutionScale: 0.5,
      steps: 20,
      maxDistance: 4000.0,
      intensity: 0.9,
      layers: [
        {
          enabled: true,
          altitude: 1500.0,
          thickness: 800.0,
          coverage: 0.7,
          density: 0.5,
          windSpeed: 2.0,
          windDirection: new (globalThis as any).THREE.Vector2(1.0, 0.3),
          anisotropy: 0.8,
          scattering: 0.9,
          absorption: 0.1,
        },
        {
          enabled: true,
          altitude: 3000.0,
          thickness: 600.0,
          coverage: 0.5,
          density: 0.35,
          windSpeed: 3.0,
          windDirection: new (globalThis as any).THREE.Vector2(0.6, 0.8),
          anisotropy: 0.7,
          scattering: 0.9,
          absorption: 0.1,
        },
      ],
    },
    ambientTint: new (globalThis as any).THREE.Color(0x606060),
    fogTint: new (globalThis as any).THREE.Color(0x707070),
    fogDensityMultiplier: 1.2,
  },
  stormFront: {
    id: 'stormFront',
    name: 'Storm Front',
    starfield: { enabled: false },
    atmosphere: {
      rayleighCoefficient: undefined as any,
      mieCoefficient: 0.00025,
      mieDirectionalG: 0.65,
      rayleighBrightness: 0.4,
      mieBrightness: 0.6,
      exposure: 0.9,
      ozoneContribution: 0.001,
      turbidity: 2.0,
    } as Partial<SkyAtmosphereConfig>,
    lunar: { enabled: false },
    clouds: {
      enabled: true,
      resolutionScale: 0.5,
      steps: 24,
      maxDistance: 3500.0,
      intensity: 1.0,
      layers: [
        {
          enabled: true,
          altitude: 1200.0,
          thickness: 1000.0,
          coverage: 0.9,
          density: 0.7,
          windSpeed: 8.0,
          windDirection: new (globalThis as any).THREE.Vector2(1.2, 0.4),
          anisotropy: 0.85,
          scattering: 0.95,
          absorption: 0.15,
        },
      ],
    },
    ambientTint: new (globalThis as any).THREE.Color(0x404040),
    fogTint: new (globalThis as any).THREE.Color(0x505050),
    fogDensityMultiplier: 1.6,
  },
  lunarEclipse: {
    id: 'lunarEclipse',
    name: 'Lunar Eclipse',
    starfield: { enabled: true, count: 5000, seed: 7654321 },
    atmosphere: {
      rayleighCoefficient: undefined as any,
      mieCoefficient: 0.000005,
      mieDirectionalG: 0.8,
      rayleighBrightness: 0.5,
      mieBrightness: 0.02,
      exposure: 0.4,
      ozoneContribution: 0.001,
      turbidity: 0.8,
    } as Partial<SkyAtmosphereConfig>,
    lunar: { enabled: true, size: 0.09, earthshine: 0.25, corona: 0.1, halo: 0.05, phase: 0.5 },
    clouds: { enabled: false, resolutionScale: 0.5, steps: 12, maxDistance: 5000.0, intensity: 0.4, layers: [] },
    ambientTint: new (globalThis as any).THREE.Color(0x030306),
    fogTint: new (globalThis as any).THREE.Color(0x030306),
    fogDensityMultiplier: 0.4,
  },
} as any;

export function clonePreset(preset: SkyWeatherPreset): SkyWeatherPreset {
  return {
    id: preset.id,
    name: preset.name,
    starfield: { ...preset.starfield },
    atmosphere: {
      ...preset.atmosphere,
      rayleighCoefficient: preset.atmosphere.rayleighCoefficient.clone(),
    },
    lunar: { ...preset.lunar },
    clouds: {
      ...preset.clouds,
      layers: preset.clouds.layers.map((l) => ({
        ...l,
        windDirection: l.windDirection.clone(),
      })),
    },
    ambientTint: preset.ambientTint.clone(),
    fogTint: preset.fogTint.clone(),
    fogDensityMultiplier: preset.fogDensityMultiplier,
  };
}

export function defaultSkyUniforms(): SkyUniforms {
  return {
    uTime: 0,
    uDeltaTime: 0,
    uSeed: 1234567,
    uSunDirection: new (globalThis as any).THREE.Vector3(0, 1, 0),
    uMoonDirection: new (globalThis as any).THREE.Vector3(0, -1, 0),
    uCameraPosition: new (globalThis as any).THREE.Vector3(0, 0, 0),
    uRenderOrigin: new (globalThis as any).THREE.Vector3(0, 0, 0),
    uMoonPhase: 0.25,
    uMoonIntensity: 0.5,
    uSunIntensity: 1.0,
    uRayleighCoeff: new (globalThis as any).THREE.Vector3(0.0005, 0.0010, 0.0020),
    uMieCoeff: 0.00001,
    uMieG: 0.8,
    uRayleighBrightness: 0.8,
    uMieBrightness: 0.05,
    uExposure: 0.6,
    uOzone: 0.001,
    uTurbidity: 1.0,
    uStarsEnabled: 1,
    uStarsCount: 4096,
    uStarTwinkleSpeed: 0.3,
    uStarTwinkleAmp: 0.4,
    uLunarEnabled: 1,
    uLunarSize: 0.08,
    uLunarEarthshine: 0.08,
    uLunarCorona: 0.25,
    uLunarHalo: 0.15,
    uCloudsEnabled: 0,
    uCloudSteps: 16,
    uCloudMaxDist: 5000.0,
    uCloudCoverage: 0.5,
    uCloudDensity: 0.4,
    uCloudWind: new (globalThis as any).THREE.Vector2(1.0, 0.0),
    uCloudTime: 0,
    uCloudIntensity: 0.6,
    uCloudAnisotropy: 0.8,
    uCloudScattering: 0.9,
    uCloudAbsorption: 0.1,
    uCloudAltitudes: new (globalThis as any).THREE.Vector4(1500, 800, 3000, 600),
    uCloudLayerCount: 2,
  };
}
