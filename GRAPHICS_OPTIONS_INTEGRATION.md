# Graphics Options — Admin Menu Integration Contract

This document maps every UI control in the admin menu / options panel to the
engine service method it should call. All methods live inside the allowed
engine directories (`client/src/engine/{rendering,postprocess,gpu,shaders,vfx,lighting}`).

## How to Use

1. On menu open, call `EnvironmentInitializer.getConfig()` to populate all controls.
2. Wire each toggle/slider to the corresponding setter below.
3. On menu close (or on every change), persist the values to `localStorage`.
4. On menu re-open, read `localStorage` and apply via the setters.

---

## EnvironmentInitializer — Master Controls

All methods are on the `EnvironmentInitializer` instance returned by `init()`.

| UI Control | Type | Method | Notes |
|---|---|---|---|
| Post Processing | checkbox | `setPostProcessing(enabled: boolean)` | Toggles bloom + ACES tone mapping pipeline |
| SSAO | checkbox | `setSSAO(enabled: boolean)` | Toggles screen-space ambient occlusion |
| Depth of Field | checkbox | `setDepthOfField(enabled: boolean)` | Toggles bokeh DoF pass |
| Cascaded Shadows | checkbox | `setCascadedShadows(enabled: boolean)` | Toggles 3-cascade shadow maps |
| Screen-Space Weather | checkbox | `setScreenSpaceWeather(enabled: boolean)` | Toggles rain/snow/ash particles |
| Day/Night Cycle | checkbox | `setDayNightCycle(enabled: boolean)` | Toggles sun/moon trajectory |
| Camera Occlusion | checkbox | `setCameraOcclusion(enabled: boolean)` | Toggles dither-fade on occluding meshes |
| Melee Trails | checkbox | `setMeleeTrails(enabled: boolean)` | Toggles sword swing ribbons |
| Floating Combat Text | checkbox | `setFloatingCombatText(enabled: boolean)` | Toggles GPU billboard damage numbers |
| GPU Particles | checkbox | `setParticles(enabled: boolean)` | Toggles spell VFX particles |
| Decals | checkbox | `setDecals(enabled: boolean)` | Toggles blood/scorch decals |
| Volumetric Fog | checkbox | `setVolumetricFog(enabled: boolean)` | Toggles height-based fog |
| Foliage | checkbox | `setFoliage(enabled: boolean)` | Toggles GPU-instanced grass/trees |

### Read current state
```ts
const config = envInitializer.getConfig();
// Returns: { enablePostProcessing, enableSSAO, enableDepthOfField,
//            enableCascadedShadows, enableScreenSpaceWeather,
//            enableDayNightCycle, enableCameraOcclusion, enableMeleeTrails,
//            enableFloatingCombatText, enableParticles, enableDecals,
//            enableVolumetricFog, enableFoliage,
//            weather: { type, intensity },
//            postProcessing: Required<PostProcessingConfig>,
//            depthOfField: DepthOfFieldConfig,
//            ssao: Required<SSAOConfig> }
```

---

## Post-Processing Sub-controls

Access via `envInitializer.postProcessing` (the `PostProcessingPipeline` instance).
Only available when `enablePostProcessing` is true.

| UI Control | Type | Method | Default | Range |
|---|---|---|---|---|
| Bloom | checkbox | `setBloom(enabled)` | true | — |
| Bloom Threshold | slider | `setBloomThreshold(v)` | 0.8 | 0.0 – 2.0 |
| Bloom Intensity | slider | `setBloomIntensity(v)` | 1.2 | 0.0 – 4.0 |
| Tone Mapping | checkbox | `setToneMapping(enabled)` | true | — |
| Exposure | slider | `setExposure(v)` | 1.0 | 0.0 – 3.0 |
| Saturation | slider | `setSaturation(v)` | 1.0 | 0.0 – 2.0 |
| Contrast | slider | `setContrast(v)` | 1.0 | 0.0 – 2.0 |
| Vignette | slider | `setVignette(v)` | 0.4 | 0.0 – 1.0 |

### Read
```ts
const pp = envInitializer.postProcessing;
pp?.getConfig(); // Required<PostProcessingConfig>
```

---

## Depth of Field Sub-controls

Access via `envInitializer.dofService` (the `DepthOfFieldService` instance).
Only available when `enableDepthOfField` is true.

| UI Control | Type | Method | Default | Range |
|---|---|---|---|---|
| Focus Distance | slider | `setFocusDistance(v)` | 10 | 0.1 – 1000 |
| Aperture | slider | `setAperture(v)` | 2.8 | 0.1 – 16 |
| Focal Length | slider | `setFocalLength(v)` | 50 | 1 – 200 (mm) |
| Max Blur Radius | slider | `setMaxBlurRadius(v)` | 8 | 0 – 32 (px) |

### Read
```ts
const dof = envInitializer.dofService;
dof?.getConfig(); // DepthOfFieldConfig
```

---

## SSAO Sub-controls

Access via `envInitializer.ssaoService` (the `SSAOPassService` instance).
Only available when `enableSSAO` is true.

| UI Control | Type | Method | Default | Range |
|---|---|---|---|---|
| AO Radius | slider | `setRadius(v)` | 0.5 | 0.1 – 2.0 |
| AO Strength | slider | `setStrength(v)` | 1.0 | 0.0 – 3.0 |
| Bias | slider | `setBias(v)` | 0.025 | 0.0 – 0.1 |
| Blur Passes | slider | `setBlurPasses(v)` | 2 | 0 – 6 |
| Depth Threshold | slider | `setDepthThreshold(v)` | 0.01 | 0.001 – 0.1 |

### Read
```ts
const ssao = envInitializer.ssaoService;
ssao?.getConfig(); // Required<SSAOConfig>
```

---

## Weather Sub-controls

Access via `envInitializer.weatherService` (the `ScreenSpaceWeatherService` instance).

| UI Control | Type | Method | Default |
|---|---|---|---|
| Weather Type | select | `setWeather(type, intensity)` | 'clear' |
| Weather Intensity | slider | `setWeatherIntensity(v)` | 0 |

Weather type options: `'clear'`, `'rain'`, `'snow'`, `'ash'`

### Read
```ts
const weather = envInitializer.weatherService;
weather?.getWeatherState(); // { type: 'rain' | 'snow' | 'ash' | 'clear', intensity: number }
```

---

## Persistence (localStorage)

Do NOT persist these dead fields (AGENTS.md §4 — they are written but never read):
- `graphicsQuality`
- `frameRateLimit`
- `motionBlur`
- `bloom`
- `vSync`

Recommended localStorage key: `'graphics_options_v1'`

Example shape:
```json
{
  "enablePostProcessing": true,
  "enableSSAO": false,
  "enableDepthOfField": false,
  "enableCascadedShadows": false,
  "enableScreenSpaceWeather": false,
  "weatherType": "clear",
  "weatherIntensity": 0,
  "postProcessing": {
    "enableBloom": true,
    "bloomThreshold": 0.8,
    "bloomIntensity": 1.2,
    "enableToneMapping": true,
    "exposure": 1.0,
    "saturation": 1.0,
    "contrast": 1.0,
    "vignette": 0.4
  },
  "depthOfField": {
    "focusDistance": 10,
    "aperture": 2.8,
    "focalLength": 50,
    "maxBlurRadius": 8
  },
  "ssao": {
    "radius": 0.5,
    "strength": 1.0,
    "bias": 0.025,
    "blurPasses": 2,
    "depthThreshold": 0.01
  }
}
```

---

## Menu Layout Recommendation

Since you mentioned the admin menu needs to be larger (tabs require scrolling):

**Suggested tab structure:**
1. **Graphics** — Post Processing, SSAO, Depth of Field, Shadows, Weather, Day/Night
2. **Camera** — Occlusion dither-fade, FOV, clip planes
3. **VFX** — Melee trails, combat text, particles, decals, fog
4. **World** — Foliage density, terrain LOD

**Suggested sizing:** Make the menu container `max-height: 90vh` with internal scrolling, or split into multiple tabs so no single tab exceeds the viewport.

---

## Files Modified

| File | Change |
|---|---|
| `client/src/engine/postprocess/PostProcessingPipeline.ts` | Added `setBloom`, `setToneMapping`, `setBloomThreshold`, `setBloomIntensity`, `setExposure`, `setSaturation`, `setContrast`, `setVignette`, `getConfig()` |
| `client/src/engine/postprocess/DepthOfFieldService.ts` | Added `setEnabled`, `setFocusDistance`, `setAperture`, `setFocalLength`, `setMaxBlurRadius`, `setFocusTarget`, `getConfig()`; added `enabled` field |
| `client/src/engine/postprocess/SSAOPassService.ts` | Added `setEnabled`, `setRadius`, `setStrength`, `setBias`, `setBlurPasses`, `setDepthThreshold`, `getConfig()`; made `SSAOConfig` fields mutable |
| `client/src/engine/vfx/ScreenSpaceWeatherService.ts` | Added `setWeatherIntensity`, `getWeatherState()` |
| `client/src/engine/lighting/CascadedShadowMapService.ts` | Added `setEnabled`, `get isActive`; added `enabled` field |
| `client/src/engine/rendering/EnvironmentInitializer.ts` | All enable flags made mutable; added 14 live setters + `getConfig()` snapshot |
