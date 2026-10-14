/**
 * AtmosphericSkyShader — inline GLSL for the Aurelia atmospheric night sky.
 *
 * GLSL ES 1.00 (matching SpriteBatch2D / PS1RenderingPipeline: `varying`,
 * `gl_FragColor`, `texture2D`, uniforms declared at construction). Three prepends
 * the precision header, so precision is not restated here.
 *
 * Every uniform here mirrors `buildAtmosphericSkyUniforms()` exactly. Everything is
 * procedural — NO giant textures, NO full-resolution raymarch. The clouds are an
 * analytic shell: a world-space plane hit derives the cloud UV, then 3D Worley +
 * value-FBM noise gives the density, lit by an analytic Beer-Lambert/powder term
 * against the moon/sun. That is the fill-rate-safe path AGENTS.md requires for this
 * GPU-fillrate-sensitive engine.
 *
 * Numerical stability guards (there are explicit `normalize`/`pow` guards below):
 * any unit vector is re-derived with an epsilon fallback, and every `pow` uses a
 * non-negative base, so no NaN can be produced from a degenerate direction.
 */

export const ATMOSPHERIC_SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vDir;

  void main() {
    // The dome is camera-anchored and never rotated/scaled on the CPU, so the
    // local vertex position IS the world-space direction from the dome centre.
    vDir = normalize(position);
    // Pin the dome to just inside the FAR plane. The dome radius (6000) exceeds
    // the camera far, and the far-clip would otherwise slice a CIRCULAR HOLE
    // through the dome wherever the player looks (the classic sky-dome artifact)
    // - the clip happens before the depth test, so depthTest cannot save it.
    // Forcing z to w*0.99999 puts the sky exactly at the back of the frustum:
    // never clipped, and still occluded by nearer geometry via depthTest
    // (renderOrder -1000 background, depthWrite false).
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    clip.z = clip.w * 0.99999;
    gl_Position = clip;
  }
`;

export const ATMOSPHERIC_SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTimeSeconds;
  uniform vec2  uResolution;
  uniform vec3  uCameraLocalPos;
  uniform vec3  uSunDirection;
  uniform vec3  uMoonDirection;
  uniform float uMoonPhase;
  uniform float uEclipseAmount;
  uniform float uCoverage;
  uniform float uDensity;
  uniform float uCloudScale;
  uniform float uCirrus;
  uniform vec2  uWindOffset;
  uniform float uPrecipitation;
  uniform float uStarVisibility;
  uniform float uMoonVisibility;
  uniform float uNightAmbient;
  uniform vec3  uSkyTop;
  uniform vec3  uSkyHorizon;
  uniform vec3  uMoonColor;
  uniform vec3  uFogColor;

  varying vec3 vDir;

  const float PI = 3.141592653589793;

  // ── Deterministic hashes (no Math.random, no textures) ──────────────────
  float hash13(vec3 p) {
    p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  // ── 3D value noise + fbm ────────────────────────────────────────────────
  float valueNoise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    vec3 u = f * f * (3.0 - 2.0 * f);
    float n000 = hash13(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
    return mix(
      mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
      mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y),
      u.z);
  }

  float fbm3(vec3 p, int octaves) {
    float sum = 0.0;
    float amp = 0.5;
    float norm = 0.0;
    for (int i = 0; i < 6; i++) {
      if (i >= octaves) break;
      sum += amp * valueNoise3(p);
      norm += amp;
      p *= 2.02;
      amp *= 0.5;
    }
    return norm > 0.0 ? sum / norm : 0.5;
  }

  // 3D Worley (cellular) F1 distance, ~[0,1] for a unit cell size.
  float worley3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = p - i;
    float best = 1.0;
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        for (int z = -1; z <= 1; z++) {
          vec3 g = vec3(float(x), float(y), float(z));
          vec3 o = vec3(hash13(i + g), hash13(i + g + 7.7), hash13(i + g + 3.3));
          float d = length(g + o - f);
          best = min(best, d);
        }
      }
    }
    return best;
  }

  // Spectral star colour: O/B blue -> G white -> K/M amber/red, from a 0..1 ratio.
  vec3 starColor(float t) {
    vec3 blue = vec3(0.62, 0.72, 1.0);
    vec3 white = vec3(1.0, 0.98, 0.95);
    vec3 amber = vec3(1.0, 0.82, 0.58);
    vec3 red = vec3(1.0, 0.62, 0.48);
    if (t < 0.33) return mix(blue, white, t / 0.33);
    if (t < 0.66) return mix(white, amber, (t - 0.33) / 0.33);
    return mix(amber, red, (t - 0.66) / 0.34);
  }

  // A stable direction, never normalize(vec3(0)).
  vec3 safeNormalize(vec3 v) {
    float len2 = dot(v, v);
    return len2 > 1e-9 ? v * inversesqrt(len2) : vec3(0.0, 1.0, 0.0);
  }

  // ── Procedural starfield on the view direction ──────────────────────────
  vec3 renderStars(vec3 dir, float timeSec) {
    // Three scales => three magnitudes / densities, so the field reads in depth.
    vec3 acc = vec3(0.0);
    for (int s = 0; s < 3; s++) {
      float cellSize = 220.0 + float(s) * 160.0;
      float chance = 0.035 + float(s) * 0.02;
      vec3 g = dir * cellSize;
      vec3 cell = floor(g);
      // Jittered single feature per cell.
      vec3 rnd = vec3(hash13(cell), hash13(cell + 5.1), hash13(cell + 9.9));
      vec3 center = cell + 0.5 + (rnd - 0.5) * 0.8;
      float cellHash = hash13(cell + 3.7);
      if (cellHash > chance) continue;
      float d = length(g - center);
      // Point size shrinks for higher-scaler (fainter) layers.
      float radius = 0.16 - 0.04 * float(s);
      float core = smoothstep(radius, 0.0, d);
      float magnitude = 0.25 + 0.75 * fract(cellHash * 91.7);
      // Deterministic scintillation: per-star phase + shared time uniform.
      float phase = cellHash * 6.28318;
      float twinkle = 0.75 + 0.25 * sin(timeSec * (0.7 + cellHash) + phase);
      acc += starColor(fract(cellHash * 13.3)) * core * magnitude * twinkle;
    }
    return acc * uStarVisibility;
  }

  // ── Moon: phase terminator, earthshine, corona ──────────────────────────
  vec3 renderMoon(vec3 dir, out float cloudOpaque) {
    cloudOpaque = 0.0;
    float ang = dot(dir, safeNormalize(uMoonDirection));
    // Hang the angular radius off the constant so a shader-optimizer fold still
    // keeps the value; guarded against acos of a tiny out-of-range float.
    float clampAng = clamp(ang, -1.0, 1.0);
    float discDist = acos(clampAng);            // radians from moon centre
    float discR = 0.026;                          // ~1.5 deg
    float haloR = 0.22;

    // Corona: soft Mie forward-scatter glow, additive, wider than the disc.
    float halo = exp(-discDist / 0.14) * 0.55;
    vec3 base = renderStars(dir, uTimeSeconds);  // (stars pass before moon)

    // Geometric crescent: the terminator is a great circle; phase slides the
    // lit-side offset so new->full->new is continuous across [0,1].
    vec3 moonUp = vec3(0.0, 1.0, 0.0);
    vec3 side = safeNormalize(cross(uMoonDirection, moonUp));
    float litOffset = cos(uMoonPhase * 2.0 * PI);
    float brightLimb = smoothstep(discR, discR * 0.92, discDist);
    // Project onto the lit axis for the terminator curvature.
    float along = dot(dir, side);
    float terminator = discR * litOffset * 0.85;
    float litMask = smoothstep(0.0, discR * 0.35, along + terminator);
    float disc = brightLimb * litMask;

    // Surface mottling (maria) from low-freq noise on the moon local frame.
    vec3 moonRight = safeNormalize(cross(uMoonDirection, side));
    vec2 moonUV = vec2(dot(dir, moonRight), dot(dir, side));
    float maria = fbm3(vec3(moonUV * 26.0, uMoonPhase * 10.0), 4);

    // Earthshine: the always-present dim fill on the dark limb (bluish, faint).
    float darkLimb = brightLimb * (1.0 - litMask);
    vec3 earthshine = vec3(0.10, 0.13, 0.2) * darkLimb * 0.5;

    vec3 discColor = (uMoonColor * (0.75 + 0.35 * maria)) * disc;
    // Eclipse: a red-scale umbra + dimming applied to the whole moon.
    float umbra = clamp(uEclipseAmount, 0.0, 1.0);
    discColor *= mix(vec3(1.0), vec3(1.0, 0.45, 0.28), umbra);
    discColor *= (1.0 - 0.6 * umbra);

    vec3 haloColor = uMoonColor * halo * 0.5;
    vec3 moonTerm = (discColor + earthshine + haloColor) * uMoonVisibility;
    return base + moonTerm;
  }

  // ── Clouds: analytic shell, Worley+Perlin FBM, Beer-Lambert lighting ─────
  float cloudLayer(vec3 dir, float altitude, float scale, float thickness, out vec3 cloudUVA) {
    // Intersect the horizontal plane at 'altitude' along the view ray.
    if (dir.y < 0.012) return 0.0;
    float t = altitude / dir.y;
    vec3 hit = uCameraLocalPos + dir * t;
    // Wind is an integrated offset in the cloud plane (coordinator keeps it slow).
    vec2 uv = (hit.xz + uWindOffset * t * 0.001) / scale;
    cloudUVA = vec3(uv, t * 0.001);
    // Base shape: cumulus billows from Worley, eroded by value fbm.
    float base = 1.0 - worley3(vec3(uv, 0.0));
    float erode = fbm3(vec3(uv * 1.7, uTimeSeconds * 0.01), 5);
    float shape = base * 0.65 + erode * 0.5;
    // Coverage threshold (remapped in-shader so 0 => clear).
    float cov = mix(1.05, 0.15, clamp(uCoverage, 0.0, 1.0));
    shape = smoothstep(cov, cov + 0.22, shape);
    // Thickness falloff with distance toward the cloud base of the shell.
    float horizonFade = smoothstep(0.0, 0.15, dir.y);
    return shape * thickness * horizonFade;
  }

  vec3 renderClouds(vec3 dir) {
    // Two tiers: cumulus (dense, low) + cirrus (thin, high veil).
    vec3 uvA;
    float cumulus = cloudLayer(dir, 900.0, (520.0 * uCloudScale), 1.0, uvA);
    float cirrus = uCirrus * cloudLayer(dir, 3000.0, (2600.0 * uCloudScale), 0.35, uvA);
    // Combine; cirrus only where cumulus is absent.
    float density = max(cumulus, cirrus * (1.0 - cumulus));

    // Lighting: powder/sugar multiple-scattering approximation against the
    // dominant celestial (moon at night, sun by day) and a cheap density-height
    // gradient. Beer-Lambert extinction through the slab.
    vec3 lightDir = safeNormalize(uMoonDirection + uSunDirection * max(uSunDirection.y, 0.0));
    // Cheap height-gradient "scattering": lighter toward the plane the light tops.
    float lightThrough = clamp(dot(dir, lightDir) * 0.5 + 0.5, 0.0, 1.0);
    float powder = 1.0 - exp(-density * (3.0 + uPrecipitation * 4.0));
    // Powder-sugar: forward scatter brightens thin edges.
    float sugar = powder * (1.0 - powder) * lightThrough * 2.2;

    vec3 moonLit = uMoonColor * (0.9 * lightThrough + 1.6 * sugar) * (1.0 - 0.5 * clamp(uSunDirection.y, 0.0, 1.0));
    vec3 sunLit = vec3(1.0, 0.86, 0.7) * (1.2 * lightThrough) * max(uSunDirection.y, 0.0);

    vec3 cloudColor = (moonLit + sunLit) * powder * clamp(uDensity, 0.0, 1.0) * uNightAmbient;
    // Precipitation darkens edges: extra extinction on the low-density rim.
    float rim = smoothstep(0.02, 0.4, density) * (1.0 - smoothstep(0.4, 0.9, density));
    cloudColor *= (1.0 - uPrecipitation * 0.45 * rim);
    // Storm base is dim + desaturated.
    cloudColor = mix(cloudColor, cloudColor * vec3(0.5, 0.52, 0.6), uPrecipitation);
    return cloudColor;
  }

  void main() {
    vec3 dir = safeNormalize(vDir);

    // Night atmosphere: deep-space zenith -> Rayleigh horizon, ozone + forward
    // Mie around the light sources. Night-only: the sun term fades out by day and
    // this whole shader is a NIGHT sky (the day model is a separate pass).
    vec3 n = safeNormalize(dir);
    float up = clamp(n.y, -1.0, 1.0);
    float rayleigh = pow(clamp(up * 0.5 + 0.5, 0.0, 1.0), 3.0);
    vec3 sky = mix(uSkyHorizon, uSkyTop, rayleigh);
    // Horizon thickens toward the fog colour near the ground plane.
    sky = mix(sky, uFogColor, smoothstep(0.18, 0.0, up) * 0.5);

    // Forward Mie glow around the moon (additive sky airglow).
    float moonAng = acos(clamp(dot(n, safeNormalize(uMoonDirection)), -1.0, 1.0));
    sky += uMoonColor * exp(-moonAng / 0.5) * 0.05 * uMoonVisibility;

    // Stars + moon over the sky.
    float cloudOpaque;
    vec3 base = renderMoon(n, cloudOpaque);   // includes stars beneath the moon

    // Clouds last; hide the stars/moon/dark-sky where the layer is opaque.
    vec3 clouds = renderClouds(n);
    float cloudCoverage = clamp(length(clouds) * 2.5, 0.0, 1.0);

    vec3 color = mix(base + sky, clouds, cloudCoverage);

    // Deterministic temporal dither to hide banding in the low light gradient.
    float dither = (hash12(gl_FragCoord.xy + uTimeSeconds) - 0.5) / 255.0;
    color += dither;

    gl_FragColor = vec4(color, 1.0);
  }
`;
