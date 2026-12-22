/**
 * What a LOOK is: the composite materials the frame's final pass draws through.
 *
 * WHY THIS EXISTS
 * ---------------
 * The engine's render entry points used to disagree about two different
 * things — the FRAME (fixed by `WorldFrameStage`) and the LOOK, which was
 * worse: `PS1RenderingPipeline` owned a composite shader and a render-target
 * ladder, and `CrunchyModernPipeline` was a SECOND ENTRY POINT that rendered
 * the world itself and then blitted it through its own fullscreen quad. Two
 * frame architectures, two sets of origin handling, two sets of 2D passes, and
 * a settings panel steering the debug level of whichever one happened to be
 * loaded. A look is not an architecture; it is the last pass.
 *
 * Here a look is data — a material on ONE composite quad, chosen by name:
 *
 *   `raw`     the frame as drawn, no grading
 *   `ps1`     the Look the live pipeline ships: quantisation, Bayer dither,
 *             film grain, vignette, depth fog, shockwaves, depth-reconstructed
 *             blood splats (shader moved verbatim from `PS1RenderingPipeline`)
 *   `crunchy` pixelate + quantise + dither, migrated from the deleted
 *             `CrunchyModernPipeline` level-4 shader
 *   `modern`  warm color grading, slight saturation lift and vignette
 *   `ps2`     higher resolution, warm-neutral grading, subtle bloom, light vignette, no dithering
 *
 * All three declare the SAME uniform bag, including the shockwave and splat
 * sets, so the per-frame writers (`writeShockwaveUniforms`,
 * `writeBloodSplatUniforms`) need no per-look branching: a look's shader reads
 * the uniforms it uses and the driver ignores the rest. That is also why the
 * settings setters write every material — switching looks must not reset the
 * panel.
 *
 * The pixel grid in the crunchy look needs the drawing-buffer size, which only
 * the renderer knows, so `uResolution` is written by the pipeline per frame.
 */

import * as THREE from 'three';
import { createBloodSplatUniforms } from '../BloodSplatField';
import { createShockwaveUniforms } from '../ShockwaveRegistry';

/** The frame's final look. */
export type RenderLook = 'raw' | 'ps1' | 'crunchy' | 'modern' | 'ps2';

/**
 * The crunchy look's settings — what the SettingsPanel's pixelSize / colorBits
 * / dither controls steer, now through the pipeline instead of a window global.
 */
export interface CrunchyLookSettings {
  /** Texels per side of a screen pixel. < 2 reads as no pixelation. */
  pixelSize: number;
  /** Bits per channel after grading. 8 disables quantisation (the shader's gate). */
  colorBits: number;
  /** Dither amplitude added per channel, 0..~0.5. */
  ditherStrength: number;
}

/**
 * The crunchy material's shipped defaults — the values the deleted
 * `CrunchyModernPipeline` level-4 read out of `__graphicsSettings`, which is
 * where the panel's own defaults came from.
 */
export const DEFAULT_CRUNCHY_SETTINGS: Readonly<CrunchyLookSettings> = {
  pixelSize: 3.0,
  colorBits: 5.0,
  ditherStrength: 0.1,
};

/**
 * The vertex shader every look shares: the quad is already in clip space, so
 * the position passes through untouched and only the UV is interpolated.
 */
const COMPOSITE_VERTEX_SHADER = `varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position, 1.0);
      }`;

/**
 * The PS1 look: the live pipeline composite, moved VERBATIM from
 * PS1RenderingPipeline — the quantiser, the Bayer dither, the film grain,
 * the vignette, the depth fog, the shockwave refraction and the
 * depth-reconstructed blood splats. One owner for what a look is.
 */
const PS1_FRAGMENT_SHADER = `
      uniform sampler2D uTexture;
      uniform float uTime;
      uniform float uColorBits;
      uniform float uDitheringIntensity;
      uniform float uFilmGrainIntensity;
      uniform float uVignetteIntensity;
      uniform float uFogIntensity;

      // ── Shockwaves ───────────────────────────────────────────────────────
      // uShockwaves[i]  = vec4(centerUvX, centerUvY, screenRadiusY, strength)
      // uShockwaveParams[i] = vec4(width, amplitude, frequency, unused)
      //
      // Written by writeShockwaveUniforms on the CPU, because the radius has to
      // cross the perspective divide once per wave rather than once per pixel.
      uniform vec4 uShockwaves[8];
      uniform vec4 uShockwaveParams[8];
      uniform int uShockwaveCount;
      uniform float uShockwaveAspect;

      // ── Blood splats, resolved against depth ──────────────────────────────
      // uBloodSplats[i]      = vec4(worldX, worldY, worldZ, radius)
      // uBloodSplatParams[i] = vec4(strength, seed, unused, unused)
      uniform vec4 uBloodSplats[16];
      uniform vec4 uBloodSplatParams[16];
      uniform int uBloodSplatCount;
      uniform mat4 uInverseViewProjection;
      uniform sampler2D uDepthTexture;
      // 0 while logarithmic depth is enabled, and the whole block is skipped.
      uniform float uDepthReconstructionAvailable;

      varying vec2 vUv;

      // Pseudo-random function
      float random(vec2 st) {
        return fract(sin(dot(st, vec2(12.9898, 78.233))) * 43758.5453);
      }

      // Bayer matrix dithering
      float bayer2x2(vec2 p) {
        return mod(floor(p.x) + 2.0 * floor(p.y), 3.0) / 3.0;
      }

      // Color quantization
      vec3 quantizeColor(vec3 color) {
        // Reduce to specified bits per channel
        float levels = pow(2.0, uColorBits);
        return floor(color * levels) / levels;
      }

      void main() {
        vec2 uv = vUv;

        // ── Shockwave refraction ────────────────────────────────────────────
        // BEFORE the scene is sampled, so the distortion bends the WORLD and not
        // the already-graded picture. Sampling first and warping afterwards would
        // bend the dither and the quantiser with it, and the PS1 banding would
        // swim — which is the pipeline's identity, not something to warp.
        if (uShockwaveCount > 0) {
          vec2 displaced = uv;
          // Wave space is x-scaled by the aspect ratio so that a circular front
          // stays circular instead of stretching into an ellipse on a wide
          // viewport.
          vec2 waveScale = vec2(uShockwaveAspect, 1.0);

          for (int i = 0; i < 8; i++) {
            if (i >= uShockwaveCount) break;

            vec4 wave = uShockwaves[i];
            vec4 params = uShockwaveParams[i];

            // A centre off-screen cannot bend a pixel this fragment owns, and
            // skipping it keeps the common case (an explosion behind the player)
            // from costing eight iterations.
            if (wave.z <= 0.0) continue;

            vec2 toPixel = (uv - wave.xy) * waveScale;
            float dist = length(toPixel);
            float diff = dist - wave.z;

            // The front is a shell, not a disc: only pixels within the width of the
            // wave's current radius move at all.
            if (abs(diff) >= params.x) continue;

            // Sine across the front, so the ripple has structure rather than
            // being a plain ring of blur. Zero at the crest and the trough, and
            // maximal in between.
            float distortion = sin(diff * params.z) * params.y * wave.w;

            // Pushing along the RADIUS, not along the texture gradient, is what
            // makes this read as a pressure front: pixels are displaced along the
            // direction the front is travelling.
            vec2 dir = dist > 1e-5 ? toPixel / dist : vec2(0.0);
            displaced += (dir / waveScale) * distortion;
          }

          uv = displaced;
        }

        vec4 color = texture2D(uTexture, uv);

        // ── Blood splats ─────────────────────────────────────────────────────
        // After the world is sampled, because blood is paint ON the picture: it
        // darkens and reddens what is already there rather than replacing it, and
        // it must not be quantised into a poster before it is composited or it
        // would band differently from every other pixel in the frame.
        //
        // The point of the depth reconstruction: the splat is a sphere in WORLD
        // space, and the only thing that decides whether this pixel is inside it is
        // where this pixel's surface actually is. Reconstructing that from the
        // depth buffer means a stair riser, a rock edge and a floor are each
        // painted where the geometry is, with no projection, no clipping and
        // nothing to z-fight.
        if (uBloodSplatCount > 0 && uDepthReconstructionAvailable > 0.5) {
          float depth = texture2D(uDepthTexture, uv).x;

          // Sky: the far plane. Reconstructing it puts the "surface" at infinity,
          // which is nowhere near any splat — so the arithmetic costs one divide
          // and every sky pixel is rejected by the distance test below, which is
          // cheaper than branching on the far plane here.
          vec4 worldPos = uInverseViewProjection
            * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
          worldPos /= worldPos.w;

          float coverage = 0.0;
          for (int i = 0; i < 16; i++) {
            if (i >= uBloodSplatCount) break;

            vec4 splat = uBloodSplats[i];
            vec4 params = uBloodSplatParams[i];

            vec3 offset = worldPos.xyz - splat.xyz;
            float distanceSq = dot(offset, offset);
            if (distanceSq >= splat.w * splat.w) continue;

            // Angular wobble so a pool is a blotch and not a disc. Two harmonics
            // with per-splat phase: enough to break the circle from every angle,
            // cheap enough to do sixteen times per pixel.
            float dist = sqrt(distanceSq);
            float angle = atan(offset.z, offset.x);
            float wobble = 1.0
              + 0.22 * sin(angle * 3.0 + params.y)
              + 0.13 * sin(angle * 5.0 - params.y * 1.7);
            float edge = splat.w * wobble;

            // Soft edge, and the coverage is summed rather than maxed: two
            // overlapping pools must be darker than either one alone, which is the
            // only way a corner that has been fought over looks fought over.
            float t = clamp(1.0 - dist / max(edge, 1e-4), 0.0, 1.0);
            coverage += t * t * params.x;
          }

          if (coverage > 0.0) {
            // Clamped because overlapping splats can push the sum past 1, and an
            // unclamped multiply on a clamped colour can produce a negative value
            // that survives the clamp below and inverts the pixel.
            float amount = min(coverage, 1.0);
            // Multiplied, not mixed toward a constant: darkening keeps the texture
            // underneath, so blood follows the material it is on. A flat red overlay
            // reads as a decal pasted over the world, which is the exact artefact
            // the depth approach exists to avoid.
            vec3 blood = vec3(0.42, 0.03, 0.02);
            color.rgb = mix(color.rgb, color.rgb * blood * 2.1, amount * 0.85);
          }
        }

        // Apply color quantization (posterization)
        if (uColorBits < 8.0) {
          color.rgb = quantizeColor(color.rgb);
        }

        // Apply dithering
        if (uDitheringIntensity > 0.0) {
          vec2 screenPos = uv * 300.0; // Adjust dithering frequency
          float dither = bayer2x2(screenPos);
          dither = (dither - 0.5) * 2.0; // Remap to [-1, 1]
          color.rgb += dither * uDitheringIntensity / 255.0;
        }

        // Apply film grain
        if (uFilmGrainIntensity > 0.0) {
          float grain = random(uv + vec2(uTime)) - 0.5;
          color.rgb += grain * uFilmGrainIntensity;
        }

        // Apply vignette
        if (uVignetteIntensity > 0.0) {
          vec2 coord = uv - 0.5;
          float d = length(coord);
          float vignette = smoothstep(0.8, 0.2, d);
          vignette = mix(1.0, vignette, uVignetteIntensity);
          color.rgb *= vignette;
        }

        // Apply depth fog effect (darken edges/distance)
        if (uFogIntensity > 0.0) {
          vec2 coord = uv - 0.5;
          float d = length(coord);
          float fogFactor = d * d * uFogIntensity;
          color.rgb = mix(color.rgb, vec3(0.1), fogFactor);
        }

        // Clamp to avoid overflow
        color = clamp(color, 0.0, 1.0);

        gl_FragColor = color;
      }
    `;

/** The raw look: the frame as drawn. */
const RAW_FRAGMENT_SHADER = `
      uniform sampler2D uTexture;
      varying vec2 vUv;
      void main() {
        gl_FragColor = texture2D(uTexture, vUv);
      }
    `;

/**
 * The crunchy look: the deleted `CrunchyModernPipeline.level4_CrunchyModern`
 * shader, minus the per-frame `new PlaneGeometry / new ShaderMaterial` it was
 * constructed in. The `uSettings` block is gone with it: pixelSize, colour
 * bits and dither strength are uniforms now, written by the pipeline from
 * {@link CrunchyLookSettings}.
 *
 * The dither phase is keyed off `uTime` exactly as the level-4 shader did —
 * the engine clock, never `Math.random`, so two machines render the same
 * frame identically.
 */
const CRUNCHY_FRAGMENT_SHADER = `
      uniform sampler2D uTexture;
      uniform float uPixelSize;
      uniform vec2 uResolution;
      uniform float uColorBits;
      uniform float uDitherStrength;
      uniform float uTime;
      varying vec2 vUv;

      float crunchRand(vec2 co) { return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453); }

      void main() {
        // The pixel grid, snapped before anything is sampled: the quantiser and
        // the dither operate on the block's colour, so the blocks read as
        // deliberate rather than as noise on smooth geometry.
        vec2 pixelCoord = floor(vUv * uResolution / max(uPixelSize, 1.0)) * max(uPixelSize, 1.0) / uResolution;
        vec4 color = texture2D(uTexture, pixelCoord);

        if (uColorBits < 8.0) {
          float levels = pow(2.0, uColorBits);
          color.rgb = floor(color.rgb * levels) / levels;
        }

        if (uDitherStrength > 0.0) {
          float dither = crunchRand(pixelCoord + vec2(uTime)) * uDitherStrength;
          color.rgb += dither;
        }

        gl_FragColor = clamp(color, 0.0, 1.0);
      }
    `;

/** Clean Apate Look: crisp, grain-free, neutral shadow lift, jewel-toned colors and subtle light halation. */
const MODERN_FRAGMENT_SHADER = `
      uniform sampler2D uTexture;
      uniform vec2 uResolution;
      uniform float uTime;
      uniform float uVignetteIntensity;
      uniform float uColorBits;

      uniform vec4 uShockwaves[8];
      uniform vec4 uShockwaveParams[8];
      uniform int uShockwaveCount;
      uniform float uShockwaveAspect;
      uniform vec4 uBloodSplats[16];
      uniform vec4 uBloodSplatParams[16];
      uniform int uBloodSplatCount;
      uniform mat4 uInverseViewProjection;
      uniform sampler2D uDepthTexture;
      uniform float uDepthReconstructionAvailable;

      varying vec2 vUv;

      void main() {
        vec2 safeRes = max(uResolution, vec2(1.0));
        vec2 uv = vUv;

        // 1) Shockwave refraction (if active)
        if (uShockwaveCount > 0) {
          vec2 displaced = uv;
          vec2 waveScale = vec2(uShockwaveAspect, 1.0);
          for (int i = 0; i < 8; i++) {
            if (i >= uShockwaveCount) break;
            vec4 wave = uShockwaves[i];
            vec4 params = uShockwaveParams[i];
            if (wave.z <= 0.0) continue;
            vec2 toPixel = (uv - wave.xy) * waveScale;
            float dist = length(toPixel);
            float diff = dist - wave.z;
            if (abs(diff) >= params.x) continue;
            float distortion = sin(diff * params.z) * params.y * wave.w;
            vec2 dir = dist > 1e-5 ? toPixel / dist : vec2(0.0);
            displaced += (dir / waveScale) * distortion;
          }
          uv = displaced;
        }

        vec4 color = texture2D(uTexture, clamp(uv, 0.001, 0.999));
        vec3 rgb = color.rgb;

        // 2) Depth-reconstructed blood splats
        if (uBloodSplatCount > 0 && uDepthReconstructionAvailable > 0.5) {
          float depth = texture2D(uDepthTexture, uv).x;
          vec4 worldPos = uInverseViewProjection * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
          worldPos /= worldPos.w;
          float coverage = 0.0;
          for (int i = 0; i < 16; i++) {
            if (i >= uBloodSplatCount) break;
            vec4 splat = uBloodSplats[i];
            vec4 params = uBloodSplatParams[i];
            vec3 offset = worldPos.xyz - splat.xyz;
            float distanceSq = dot(offset, offset);
            if (distanceSq >= splat.w * splat.w) continue;
            float dist = sqrt(distanceSq);
            float angle = atan(offset.z, offset.x);
            float wobble = 1.0 + 0.22 * sin(angle * 3.0 + params.y) + 0.13 * sin(angle * 5.0 - params.y * 1.7);
            float t = clamp(1.0 - dist / max(splat.w * wobble, 1e-4), 0.0, 1.0);
            coverage += t * t * params.x;
          }
          if (coverage > 0.0) {
            float amount = min(coverage, 1.0);
            vec3 blood = vec3(0.42, 0.03, 0.02);
            rgb = mix(rgb, rgb * blood * 2.1, amount * 0.85);
          }
        }

        // 3) Fast highlight boost (no extra texture taps = way better FPS)
        float maxChan = max(rgb.r, max(rgb.g, rgb.b));
        if (maxChan > 0.65) {
          rgb += (rgb - 0.65) * 0.25;
        }
          
        // 4) Neutral gamma lift (lets object textures & colors breathe without any blue screen tint)
        rgb = pow(max(rgb, vec3(0.0)), vec3(0.86));

        // 5) Crisp jewel-toned saturation on the objects themselves
        float lum = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
        rgb = mix(vec3(lum), rgb, 1.24);

        // Optional quantization
        if (uColorBits < 8.0) {
          float levels = pow(2.0, uColorBits);
          rgb = floor(rgb * levels) / levels;
        }

        // Gentle vignette
        if (uVignetteIntensity > 0.0) {
          float d = length(uv - 0.5);
          float vignette = smoothstep(0.92, 0.22, d);
          rgb *= mix(1.0, vignette, uVignetteIntensity * 0.85);
        }

        gl_FragColor = vec4(clamp(rgb, 0.0, 1.0), color.a);
      }
    `;

/** The ps2 look: higher internal resolution feel, warm-neutral grading, subtle bloom on bright pixels, light vignette, no dithering. */
const PS2_FRAGMENT_SHADER = `
      uniform sampler2D uTexture;
      uniform float uTime;
      uniform float uVignetteIntensity;
      uniform float uColorBits;

      const vec3 kWarmth = vec3(1.01, 1.0, 0.98);

      varying vec2 vUv;

      void main() {
        vec4 color = texture2D(uTexture, vUv);
        vec3 rgb = color.rgb * kWarmth;

        // Gentle contrast around mid gray.
        rgb = mix(vec3(0.5), rgb, 1.05);

        // Slight saturation lift.
        float lum = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
        rgb = mix(vec3(lum), rgb, 1.06);

        // Subtle bloom: lift bright pixels.
        float bright = max(max(rgb.r, rgb.g), rgb.b);
        if (bright > 0.75) {
          rgb += (rgb - 0.75) * 0.15;
        }

        if (uVignetteIntensity > 0.0) {
          vec2 coord = vUv - 0.5;
          float d = length(coord);
          float vignette = smoothstep(0.9, 0.2, d);
          rgb *= mix(1.0, vignette, uVignetteIntensity);
        }

        gl_FragColor = vec4(clamp(rgb, 0.0, 1.0), color.a);
      }
    `;

/** The uniform bag every look declares, with each look's defaults applied. */
function createLookUniformBag(
  look: RenderLook,
  crunchy: CrunchyLookSettings,
): Record<string, THREE.IUniform> {
  const common = {
    uTexture: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uColorBits: { value: 8 },
    uDitheringIntensity: { value: 0 },
    uFilmGrainIntensity: { value: 0 },
    uVignetteIntensity: { value: 0 },
    uFogIntensity: { value: 0 },
    uPixelSize: { value: crunchy.pixelSize },
    uDitherStrength: { value: crunchy.ditherStrength },
    uResolution: { value: new THREE.Vector2(1, 1) },
    // Spread in rather than merged afterwards: `ShaderMaterial` uploads what it
    // was constructed with, so adding keys later would silently do nothing.
    ...createShockwaveUniforms(),
    ...createBloodSplatUniforms(),
  };
  if (look === 'ps1') {
    // The PS1 shader's gates read the intensities; the shipped values are the
    // pipeline's, written per frame by its setters. 5 bits and 0.25 dither are
    // the documented live defaults.
    common.uColorBits.value = 5;
    common.uDitheringIntensity.value = 0.25;
  }
  if (look === 'crunchy') {
    common.uColorBits.value = crunchy.colorBits;
  }
  if (look === 'modern') {
    common.uColorBits.value = 8;
    common.uVignetteIntensity.value = 0.25;
  }
  if (look === 'ps2') {
    common.uColorBits.value = 8;
    common.uVignetteIntensity.value = 0.15;
  }
  return common;
}

/** The looks this module can build, in a stable order for iteration. */
export const RENDER_LOOKS: readonly RenderLook[] = ['raw', 'ps1', 'crunchy', 'modern', 'ps2'];

/** Build the composite material for one look. */
export function createLookMaterial(
  look: RenderLook,
  crunchySettings: CrunchyLookSettings = DEFAULT_CRUNCHY_SETTINGS,
): THREE.ShaderMaterial {
  const fragmentShader = look === 'ps1'
    ? PS1_FRAGMENT_SHADER
    : look === 'crunchy'
      ? CRUNCHY_FRAGMENT_SHADER
      : look === 'modern'
        ? MODERN_FRAGMENT_SHADER
        : look === 'ps2'
          ? PS2_FRAGMENT_SHADER
          : RAW_FRAGMENT_SHADER;
  return new THREE.ShaderMaterial({
    uniforms: createLookUniformBag(look, crunchySettings),
    vertexShader: COMPOSITE_VERTEX_SHADER,
    fragmentShader,
    transparent: false,
    depthWrite: false,
    depthTest: false,
  });
}
