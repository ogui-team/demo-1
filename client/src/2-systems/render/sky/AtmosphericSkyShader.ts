import type * as THREE from 'three';

const VERTEX_SHADER = `
precision highp float;

varying vec3 vViewDirection;
varying vec3 vWorldPosition;

uniform vec3 uCameraPosition;
uniform vec3 uRenderOrigin;

void main() {
  vec3 worldPos = position;
  // Anchor to camera in render space context; position passed relative to dome
  vWorldPosition = worldPos;
  vec4 viewPos = modelViewMatrix * vec4(worldPos, 1.0);
  vViewDirection = normalize(worldPos - (cameraPosition - uRenderOrigin));
  gl_Position = projectionMatrix * viewPos;
}
`;

const FRAGMENT_SHADER = `
precision highp float;

varying vec3 vViewDirection;

uniform float uTime;
uniform float uSeed;
uniform vec3 uSunDirection;
uniform vec3 uMoonDirection;
uniform float uMoonPhase;
uniform float uMoonIntensity;
uniform float uSunIntensity;

uniform vec3 uRayleighCoeff;
uniform float uMieCoeff;
uniform float uMieG;
uniform float uRayleighBrightness;
uniform float uMieBrightness;
uniform float uExposure;
uniform float uOzone;
uniform float uTurbidity;

uniform float uStarsEnabled;
uniform float uStarsCount;
uniform float uStarTwinkleSpeed;
uniform float uStarTwinkleAmp;

uniform float uLunarEnabled;
uniform float uLunarSize;
uniform float uLunarEarthshine;
uniform float uLunarCorona;
uniform float uLunarHalo;

uniform float uCloudsEnabled;
uniform float uCloudSteps;
uniform float uCloudMaxDist;
uniform float uCloudCoverage;
uniform float uCloudDensity;
uniform vec2 uCloudWind;
uniform float uCloudTime;
uniform float uCloudIntensity;
uniform float uCloudAnisotropy;
uniform float uCloudScattering;
uniform float uCloudAbsorption;
uniform vec4 uCloudAltitudes;
uniform float uCloudLayerCount;

// Numerical guards
vec3 safeNormalize(vec3 v) {
  float len = length(v);
  if (len <= 1e-6) return vec3(0.0, 1.0, 0.0);
  return normalize(v);
}

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 234.56));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float hash3(vec3 p) {
  p = fract(p * vec3(123.34, 234.56, 87.65));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y * p.z);
}

// Simple value noise for FBM-like structure (deterministic)
float noise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash3(i);
  float b = hash3(i + vec3(1.0, 0.0, 0.0));
  float c = hash3(i + vec3(0.0, 1.0, 0.0));
  float d = hash3(i + vec3(1.0, 1.0, 0.0));
  float e = hash3(i + vec3(0.0, 0.0, 1.0));
  float g = hash3(i + vec3(1.0, 0.0, 1.0));
  float h = hash3(i + vec3(0.0, 1.0, 1.0));
  float k = hash3(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y), mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z);
}

float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p *= 2.0;
    a *= 0.5;
  }
  return v;
}

// Starfield
vec3 stars(vec3 dir) {
  if (uStarsEnabled < 0.5) return vec3(0.0);
  vec2 uv = vec2(atan(dir.z, dir.x) / 6.283185, asin(dir.y) / 1.570796);
  float t = uTime * uStarTwinkleSpeed + uSeed;
  float n = hash(uv * uStarsCount);
  if (n > 0.98) {
    float tw = sin(t * n * 10.0) * uStarTwinkleAmp + 1.0;
    float mag = smoothstep(0.98, 1.0, n);
    vec3 color = mix(vec3(0.8, 0.9, 1.0), vec3(1.0, 0.7, 0.6), n * 10.0 - 9.8);
    return color * mag * tw * 0.5;
  }
  return vec3(0.0);
}

// Lunar
float lunarPhaseFactor(float phase) {
  // simplified crescent mask approximation
  return smoothstep(0.0, 0.5, phase);
}

vec3 moon(vec3 dir, vec3 moonDir) {
  if (uLunarEnabled < 0.5) return vec3(0.0);
  float d = dot(dir, moonDir);
  if (d <= 0.0) return vec3(0.0);
  float size = uLunarSize;
  float disk = smoothstep(size, size * 0.98, 1.0 - d);
  float phase = uMoonPhase;
  float crescent = smoothstep(0.0, 0.2, phase) * smoothstep(1.0, 0.8, phase);
  vec3 mcol = vec3(0.9, 0.95, 1.0) * disk * uMoonIntensity * (1.0 + uLunarEarthshine * crescent);
  // simple corona/halo
  float corona = exp(-pow((1.0 - d) / (size * 2.5), 2.0)) * uLunarCorona;
  float halo = exp(-pow((1.0 - d) / (size * 4.0), 2.0)) * uLunarHalo;
  return mcol + vec3(0.7, 0.8, 1.0) * (corona + halo) * uMoonIntensity;
}

// Very cheap analytical atmosphere approximation
vec3 atmosphere(vec3 dir, vec3 sunDir, vec3 moonDir) {
  float sunV = max(dot(dir, sunDir), 0.0);
  float moonV = max(dot(dir, moonDir), 0.0);
  vec3 rayleigh = uRayleighCoeff * uRayleighBrightness * (1.0 + 0.5 * sunV);
  float mie = uMieCoeff * pow(max(0.0, dot(dir, sunDir)), 1.5 + uMieG * 10.0) * uMieBrightness;
  vec3 sky = rayleigh + mie * vec3(1.0, 0.9, 0.8);
  sky += moon * moonV * uMoonIntensity * 0.2; // fill
  return sky * uExposure;
}

// Minimal cloud slab approximation (budget-friendly)
float cloudDensity(vec3 p, float layerAlt, float thickness) {
  float h = p.y;
  if (h < layerAlt - thickness * 0.5 || h > layerAlt + thickness * 0.5) return 0.0;
  vec3 np = p * 0.0005 + vec3(uCloudWind * uCloudTime, uCloudTime * 0.1);
  float n = fbm(np);
  float cov = uCloudCoverage;
  return smoothstep(cov - 0.2, cov + 0.2, n) * uCloudDensity;
}

vec4 clouds(vec3 dir) {
  if (uCloudsEnabled < 0.5) return vec4(0.0);
  float tStep = 1.0 / max(1.0, uCloudSteps);
  float dist = 0.0;
  float trans = 1.0;
  vec3 col = vec3(0.0);
  for (float i = 0.0; i < uCloudSteps; i++) {
    dist += tStep * uCloudMaxDist * (0.5 + 0.5 * hash(vec2(i, uTime)));
    vec3 p = vec3(0.0, 0.0, 0.0) + dir * dist;
    float dens = cloudDensity(p, uCloudAltitudes.x, uCloudAltitudes.y) + cloudDensity(p, uCloudAltitudes.z, uCloudAltitudes.w);
    if (dens > 0.0) {
      float sunLight = max(dot(dir, normalize(uSunDirection)), 0.0);
      float moonLight = max(dot(dir, normalize(uMoonDirection)), 0.0);
      vec3 lit = vec3(1.0, 0.95, 0.9) * sunLight * uCloudScattering + vec3(0.6, 0.7, 0.9) * moonLight * 0.3;
      col += lit * dens * trans * tStep * uCloudIntensity;
      trans *= exp(-dens * uCloudAbsorption * tStep * 10.0);
      if (trans < 0.01) break;
    }
  }
  return vec4(col, 1.0 - trans);
}

void main() {
  vec3 dir = safeNormalize(vViewDirection);
  vec3 sunDir = safeNormalize(uSunDirection);
  vec3 moonDir = safeNormalize(uMoonDirection);

  vec3 skyColor = atmosphere(dir, sunDir, moonDir);
  skyColor += stars(dir);
  skyColor += moon(dir, moonDir);

  vec4 cloud = clouds(dir);
  skyColor = mix(skyColor, cloud.rgb, cloud.a);

  // Tonemap simple
  skyColor = 1.0 - exp(-skyColor * max(0.1, uExposure));
  gl_FragColor = vec4(skyColor, 1.0);
}
`;

export function getAtmosphericSkyShader() {
  return {
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
  };
}
