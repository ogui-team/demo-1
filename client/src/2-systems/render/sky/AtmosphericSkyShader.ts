/**
 * AtmosphericSkyShader — inline GLSL for the atmospheric night sky.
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
 *
 * THE STARFIELD INVARIANT (the bug this file used to have)
 * -------------------------------------------------------
 * A hashed cell field is a PIECE-CONSTANT function of the sampled direction:
 * `floor(dir * cellSize)` changes in steps, so a star whose centre is jittered
 * anywhere in its cell sits at an arbitrary distance from the cell faces, and the
 * old code let one sit 0.1 of a cell from a face. Sweeping the camera then crossed
 * that face and the star — at full brightness, mid-field — simply stopped being
 * drawn. No error, no warning: a popping sky.
 *
 * The fix is containment, not a neighbourhood search: each star's falloff has a
 * finite support radius R, and its centre is hashed into [R, 1-R] on EVERY axis,
 * so the whole disc lies strictly inside its cell and the profile is exactly zero
 * at every face. Crossing a face therefore moves from "old cell contributes 0" to
 * "new cell contributes 0", which is continuous. No 27-cell loop, no extra cost,
 * and sweeping reveals one stable field rather than a new hemisphere of pops.
 * `StarfieldStability.selftest.ts` pins the same arithmetic in TypeScript and is
 * mutation-checked.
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
  uniform float uSunVisibility;
  uniform float uNightAmbient;
  uniform vec3  uSkyTop;
  uniform vec3  uSkyHorizon;
  uniform vec3  uMoonColor;
  uniform vec3  uSunColor;
  uniform vec3  uFogColor;
  // Radians per screen pixel at the dome. The ONLY screen-space input, and it is
  // derived from the camera fov + viewport height by the coordinator rather than
  // from derivatives, so no extension is needed. It sizes each star's support so
  // a sub-pixel star dims across its pixel ramp instead of aliasing in and out.
  uniform float uPixelArc;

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

  // ── Procedural starfield: one magnitude tier ────────────────────────────
  //
  // dir (vDir) is the world-space view direction, so the field is WORLD-FIXED: a walk
  // (the dome re-anchors to the camera and never rotates) sees the same stars, and
  // a sweep only reveals another part of the same field.
  vec3 starTier(
    vec3 dir,
    float cellSize,
    float chance,
    float radiusMin,
    float radiusMax,
    float tierBrightness,
    float timeSec
  ) {
    // Direction-space hash cell. Cheap on the way out: the vast majority of
    // cells contain no star at this density, so one hash rejects them.
    vec3 g = dir * cellSize;
    vec3 cell = floor(g);
    float cellHash = hash13(cell + 3.7);
    if (cellHash >= chance) return vec3(0.0);

    // Support radius of this star's falloff. It is never narrower than one pixel:
    // a sub-pixel star then dims across its own pixel ramp instead of aliasing in
    // and out of existence as the sample point moves. Clamped well under 0.5 so
    // the containment range below is never inverted.
    float radiusBase = mix(radiusMin, radiusMax, hash13(cell + 29.7));
    float radius = clamp(max(radiusBase, uPixelArc * cellSize), 0.02, 0.45);

    // CONTAINMENT (see the file docblock): the centre is hashed into
    // [radius, 1 - radius] on every axis RELATIVE TO ITS OWN CELL, so the disc of
    // radius R around it lies strictly inside the cell and the falloff reaches
    // exactly zero at every face. The cell offset is load-bearing: without it the
    // local centre is subtracted from the global sample point and no star is ever
    // within its own radius.
    vec3 jitter = vec3(hash13(cell + 11.3), hash13(cell + 17.9), hash13(cell + 23.1));
    vec3 center = cell + mix(vec3(radius), vec3(1.0 - radius), jitter);

    float d = length(g - center);
    float t = clamp(1.0 - d / radius, 0.0, 1.0);
    float core = t * t;                  // bright compact core
    float skirt = t * t * t * 0.4;       // wider, softer skirt — same support

    // Deterministic scintillation: per-star phase and rate, amplitude bounded so a
    // star never blinks out (a twinkle that reaches zero is a pop with a period).
    float phase = hash13(cell + 41.3) * 6.28318;
    float rate = 0.6 + 1.6 * hash13(cell + 43.9);
    float twinkle = 0.86 + 0.14 * sin(timeSec * rate + phase);

    float magnitude = mix(0.35, 1.0, hash13(cell + 37.1)) * tierBrightness;
    return starColor(hash13(cell + 47.1)) * (core + skirt) * magnitude * twinkle;
  }

  // ── Procedural starfield: four magnitude tiers ──────────────────────────
  //
  // Four independent grids, so the densities add up without a lattice: the bright
  // sparse tier reads as the "named" stars, the dense fine tier as the dust.
  vec3 renderStars(vec3 dir, float timeSec) {
    if (uStarVisibility <= 0.001) return vec3(0.0);
    vec3 acc = vec3(0.0);
    acc += starTier(dir, 360.0, 0.006, 0.12, 0.26, 1.00, timeSec);
    acc += starTier(dir, 280.0, 0.020, 0.07, 0.16, 0.62, timeSec);
    acc += starTier(dir, 200.0, 0.020, 0.05, 0.12, 0.42, timeSec);
    acc += starTier(dir, 140.0, 0.018, 0.035, 0.09, 0.30, timeSec);
    return acc * uStarVisibility;
  }

  // ── Moon: phase terminator, earthshine, corona ──────────────────────────
  vec3 renderMoon(vec3 dir) {
    float ang = dot(dir, safeNormalize(uMoonDirection));
    // Hang the angular radius off the constant so a shader-optimizer fold still
    // keeps the value; guarded against acos of a tiny out-of-range float.
    float clampAng = clamp(ang, -1.0, 1.0);
    float discDist = acos(clampAng);            // radians from moon centre
    float discR = 0.026;                          // ~1.5 deg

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


  // ── Sun: full-phase disc, limb darkening, strong corona ───────────────────
  //
  // The moon is anti-solar and gets a phase terminator; the sun is always full,
  // so there is no litMask here — just a bright warm body with limb darkening
  // and a much stronger forward halo (the sun outshines the sky by design).
  // It returns ONLY the sun term, not the starfield: renderMoon already folds
  // the stars in once, so adding them here would double-count them.
  vec3 renderSun(vec3 dir) {
    float ang = dot(dir, safeNormalize(uSunDirection));
    float clampAng = clamp(ang, -1.0, 1.0);
    float discDist = acos(clampAng);
    float discR = 0.018;                          // ~1 deg, a touch smaller than the moon

    // Strong Mie forward-scatter halo: the sun's glow dominates the sky.
    float halo = exp(-discDist / 0.09) * 1.4;

    // Subtle granulation + limb darkening for a spherical body.
    vec3 sunUp = vec3(0.0, 1.0, 0.0);
    vec3 sunSide = safeNormalize(cross(uSunDirection, sunUp));
    vec3 sunRight = safeNormalize(cross(uSunDirection, sunSide));
    vec2 sunUV = vec2(dot(dir, sunRight), dot(dir, sunSide));
    float gran = fbm3(vec3(sunUV * 34.0, uTimeSeconds * 0.015), 3);
    float limb = smoothstep(0.0, discR, discDist);   // 0 centre -> 1 edge
    float body = mix(1.0, 0.72, limb) * (0.88 + 0.24 * gran);

    // Non-reversed disc mask (1 inside, 0 outside, anti-aliased edge).
    float brightLimb = 1.0 - smoothstep(discR * 0.92, discR, discDist);
    vec3 discColor = uSunColor * body * brightLimb;
    vec3 haloColor = uSunColor * halo * 0.55;

    return (discColor + haloColor) * uSunVisibility;
  }

  // ── Clouds: analytic shell, three altitude bands ────────────────────────
  //
  // One band = the intersection of the view ray with a horizontal plane, sampled
  // in cloud space (world XZ scaled to the band's feature size and advected by
  // the bounded wind offset). Three bands give the depth a single slab cannot:
  // low billowing cumulus, a mid stratus deck, and a high wind-sheared cirrus
  // veil. Each band fades out at the horizon, where the plane hit runs away to
  // infinity and the float32 columns start to smear.
  float cloudBand(
    vec3 dir,
    float altitude,
    float featureSize,
    float thickness,
    float windShear,
    float erosion,
    float wisps
  ) {
    // The shell is above the camera by definition, and altitude / dir.y diverges
    // as dir.y -> 0, so there is nothing to sample below the horizon.
    float up = dir.y;
    if (up <= 0.02) return 0.0;
    float reach = altitude / 0.02;
    float t = min(altitude / up, reach);
    vec2 hit = uCameraLocalPos.xz + dir.xz * t + uWindOffset * windShear;
    vec2 uv = hit / featureSize;
    // The third coordinate is the ray length, so a band read at a grazing angle
    // slices through a different part of the volume than one read straight up.
    vec3 p = vec3(uv, t * 0.0004);

    float shape;
    if (wisps > 0.5) {
      // Cirrus: wind-stretched value fbm. A veil, not a billow — and cheaper than
      // a cellular pass, which matters because this band covers the most sky.
      vec2 shearUv = vec2(uv.x * 0.35, uv.y * 2.2);
      shape = fbm3(vec3(shearUv, p.z), 3) * 0.8 + fbm3(vec3(shearUv * 2.3, p.z), 2) * 0.3;
    } else {
      // Cumulus / alto: cellular billows eroded by a mid-frequency field.
      float base = 1.0 - worley3(p);
      float er = fbm3(p * 1.7, 4);
      shape = base * (1.0 - erosion) + er * erosion;
    }

    // Coverage threshold (remapped in-shader so 0 => clear).
    float cov = mix(1.05, 0.12, clamp(uCoverage, 0.0, 1.0));
    float band = smoothstep(cov, cov + 0.22, shape);
    // Self-shadow: clouds are darker at the bottom (shadowed undersides) and
    // brighter at the top (sunlit), giving the billows a 3D volume read.
    float verticalGrad = 0.55 + 0.45 * clamp(up, 0.0, 1.0);
    return band * thickness * smoothstep(0.0, 0.12, up) * verticalGrad;
  }

  vec3 renderClouds(vec3 dir, out float outDensity) {
    float scale = max(uCloudScale, 0.05);
    // Wind shear grows with altitude: the high deck rides the fast stream while
    // the cumulus base barely moves. The offset itself is already bounded by the
    // coordinator (modulo), so a long session cannot lose float precision.
    float low = cloudBand(dir, 850.0, 1200.0 * scale, 1.0, 0.35, 0.55, 0.0);
    float mid = cloudBand(dir, 2100.0, 2000.0 * scale, 0.7, 0.55, 0.40, 0.0);
    float high = clamp(uCirrus, 0.0, 1.0) * cloudBand(dir, 3600.0, 4000.0 * scale, 0.45, 0.85, 0.0, 1.0);
    float veryHigh = clamp(uCirrus, 0.0, 1.0) * cloudBand(dir, 5000.0, 5500.0 * scale, 0.3, 0.9, 0.0, 1.0);
    float lowDeep = cloudBand(dir, 400.0, 600.0 * scale, 0.85, 0.2, 0.65, 0.0);

    // Opaque low cloud hides the decks above it; where there is no cumulus the two
    // veils blend instead of stacking. Five stacked layers give depth: a heavy
    // low base, billowing cumulus, a mid alto deck, and two high cirrus veils.
    float veils = max(mid, high);
    float density = max(low, veils * (1.0 - low));
    density = max(density, (mid + high) * (1.0 - low) * 0.6);
    density = max(density, veryHigh * (1.0 - density) * 0.45);
    density = max(density, lowDeep * (1.0 - density) * 0.55);
    outDensity = density;

    // ONE light: the dominant celestial — the sun by day, the moon at night — and
    // it is the SAME direction the world's directional light is aimed at, so the
    // cloud's lit edge and the world's shadow cannot disagree.
    float sunUp = clamp(uSunDirection.y, 0.0, 1.0);
    vec3 lightDir = safeNormalize(uMoonDirection + uSunDirection * sunUp);
    float moonUp = clamp(uMoonDirection.y, 0.0, 1.0);
    vec3 lightColor = mix(uMoonColor, vec3(1.0, 0.95, 0.88), sunUp);
    float lightPower = sunUp * 2.1 + (1.0 - sunUp) * 0.5 * moonUp;

    // Beer-Lambert through the slab, then the powder-sugar multiple-scattering
    // approximation: medium optical depths scatter most, which is the silver
    // lining; thick cores go dark, thin edges blow out.
    float opticalDepth = density * (1.6 + 2.6 * uPrecipitation);
    float transmittance = exp(-opticalDepth);
    float powder = 1.0 - transmittance;
    float sugar = powder * (1.0 - powder) * 4.0;
    float forward = pow(max(dot(dir, lightDir), 0.0), 2.0);
    float rim = pow(max(1.0 - dot(dir, lightDir), 0.0), 2.5);

    vec3 scatter = lightColor * lightPower * (powder * (0.35 + 1.2 * forward) + sugar * forward);
    // Rim light: bright edges where the cloud is backlit, giving a 3D volume read.
    scatter += lightColor * lightPower * rim * 0.45 * powder;
    // Darker undersides for depth (self-shadow from the vertical gradient).
    scatter *= 0.7 + 0.3 * clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
    // Sky fill: the ambient term comes from the dome's own horizon/zenith pair, so
    // a moon-lit cloud still reads against the sky behind it.
    vec3 ambient = mix(uSkyHorizon, uSkyTop, 0.35) * 0.30 * uNightAmbient;
    vec3 cloudColor = scatter + ambient * powder;

    // Precipitation darkens the thin rim and desaturates the base toward storm
    // grey — the read is "heavier air", not "black cloud".
    cloudColor *= 1.0 - uPrecipitation * 0.35 * smoothstep(0.05, 0.5, density);
    cloudColor = mix(cloudColor, cloudColor * vec3(0.45, 0.48, 0.58), uPrecipitation);
    return cloudColor * clamp(uDensity, 0.0, 1.0);
  }

  void main() {
    vec3 dir = safeNormalize(vDir);
    float up = clamp(dir.y, -1.0, 1.0);

    // Night atmosphere: near-black zenith -> one horizon band. The horizon stop
    // equals the fog colour (doctrine), so the dome and the world's FogExp2 hand
    // over along the same line instead of a blue seam.
    float rayleigh = pow(clamp(up * 0.5 + 0.5, 0.0, 1.0), 3.0);
    vec3 sky = mix(uSkyHorizon, uSkyTop, rayleigh);
    sky = mix(sky, uFogColor, smoothstep(0.16, 0.0, up) * 0.55);

    // Forward Mie glow around the moon (additive sky airglow).
    float moonAng = acos(clamp(dot(dir, safeNormalize(uMoonDirection)), -1.0, 1.0));
    sky += uMoonColor * exp(-moonAng / 0.5) * 0.05 * uMoonVisibility;

    // Forward glow around the sun (additive sky airglow), brighter and tighter
    // than the moon's — a sun near the horizon should flame into the haze.
    float sunAng = acos(clamp(dot(dir, safeNormalize(uSunDirection)), -1.0, 1.0));
    sky += uSunColor * exp(-sunAng / 0.35) * 0.18 * uSunVisibility;

    // Stars + moon + sun over the sky. renderMoon folds the starfield in once;
    // renderSun returns only the sun term, so the stars are not double-counted.
    vec3 base = renderMoon(dir) + renderSun(dir);

    // Clouds last; hide the stars/moon/dark-sky where the layer is opaque.
    float cloudDensity;
    vec3 clouds = renderClouds(dir, cloudDensity);

    vec3 color = mix(base + sky, clouds, clamp(cloudDensity, 0.0, 1.0));

    // Deterministic temporal dither to hide banding in the low light gradient.
    float dither = (hash12(gl_FragCoord.xy + uTimeSeconds) - 0.5) / 255.0;
    color += dither;

    gl_FragColor = vec4(max(color, vec3(0.0)), 1.0);
  }
`;
