// File: client/src/4-runtime/runtime/verdant/VerdantHubAtmosphere.ts
//
// THE HUB, IN THE VERDANT STYLE
// -----------------------------
// The tech demo proved a look; the hub is the place the player actually spends
// time. This module applies that look to the live Aurelia hub without rebuilding
// the world:
//
//   * the renderer / pipeline style (ACES, full resolution, ps2 grade);
//   * an underwater pass for the Kemnader lake: water surface seen from below,
//     absorption fog, light shafts and marine snow;
//   * a forest pass for the Verdant Deep: light shafts and fireflies around the
//     player, without replacing the hub's 20k trees.
//
// WHY IT IS A REACTIVE ATMOSPHERE, NOT A WORLD BUILDER
// ---------------------------------------------------
// The hub is a persistent, networked world with its own environment controller.
// Owning the terrain or the trees would be a second builder of a mapping the
// world already owns (AGENTS.md §3). Owning the *air* — fog, ambient, sun tint,
// and a local effects volume around the camera — is additive and reversible,
// which is exactly what a biome style should be.

import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { getEngineLogger } from '@engine/0-foundation/logging';
import { onRender } from '@engine/4-runtime/runtime/foundation/GameLoop';
import { setRenderBudgetOverride } from '@engine/1-kernel/core/PerformanceBudgets';
import { OriginRebaseSystem } from '@engine/2-systems/render/world/OriginRebaseSystem';
import {
  getAmbientLight,
  getDirectionalLight,
} from '@engine/2-systems/render/Lights';
import {
  KEMNADER_AURELIA_OFFSET_X,
  KEMNADER_AURELIA_OFFSET_Z,
  KEMNADER_LAKE_FEATHER,
  KEMNADER_LAKE_RADIUS,
  KEMNADER_WATER_Y,
} from '@shared/contracts';
import {
  applyVerdantWorldStyle,
  restoreVerdantWorldStyle,
} from '@engine/2-systems/render/world/VerdantWorldStyle';
import { buildVerdantLake, type VerdantLake } from './VerdantHubLake';
import { buildVerdantGroundCover, type VerdantGroundCover } from './VerdantHubGroundCover';

const LAKE_CX = KEMNADER_AURELIA_OFFSET_X;
const LAKE_CZ = KEMNADER_AURELIA_OFFSET_Z;
const LAKE_RADIUS = KEMNADER_LAKE_RADIUS + KEMNADER_LAKE_FEATHER;
// The Sunwell (x ≈ 120) is east of the citadel but west of the Verdant Deep.
// The hollow's air now starts east of the citadel, so the spawn meadow gets the
// same fog, light shafts and fireflies as the deep wood.
const FOREST_EDGE = 60;
// Willowmere Orchard is a western lowland, outside the eastern forest band; it
// gets the same air and ground cover through its own radius.
const ORCHARD_X = -318;
const ORCHARD_Z = 268;
const ORCHARD_RADIUS = 300;

const UNDERWATER_FOG_COLOR = 0x0a3b4a;
const UNDERWATER_FOG_DENSITY = 0.035;
const UNDERWATER_AMBIENT = 0x2a6f7a;
const UNDERWATER_SUN = 0x9fe8ff;
const FOREST_FOG_COLOR = 0x0a2018;
const FOREST_FOG_DENSITY = 0.012;
const FOREST_AMBIENT = 0x3f7a5a;
const FOREST_SUN = 0xffe2a8;
const underwaterFog = new THREE.FogExp2(UNDERWATER_FOG_COLOR, UNDERWATER_FOG_DENSITY);
const underwaterBackground = new THREE.Color(0x06222a);
const forestFog = new THREE.FogExp2(FOREST_FOG_COLOR, FOREST_FOG_DENSITY);
const forestBackground = new THREE.Color(0x0a1a12);

const SHAFT_VERTEX = `
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vNormalV;
  varying vec3 vViewDir;
  varying float vPhase;
  void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vPhase = world.x * 0.13 + world.z * 0.17;
    vec4 view = viewMatrix * world;
    vNormalV = normalize(mat3(viewMatrix) * mat3(modelMatrix) * normal);
    vViewDir = normalize(-view.xyz);
    gl_Position = projectionMatrix * view;
  }
`;

const SHAFT_FRAGMENT = `
  uniform float uTime;
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;
  varying vec3 vNormalV;
  varying vec3 vViewDir;
  varying float vPhase;
  void main() {
    float facing = abs(dot(normalize(vNormalV), normalize(vViewDir)));
    float core = pow(facing, 1.6);
    float fade = smoothstep(0.0, 0.3, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
    float shimmer = 0.62 + 0.38 * sin(uTime * 0.6 + vPhase + vUv.y * 6.0);
    float alpha = core * fade * shimmer * uOpacity;
    if (alpha < 0.002) discard;
    gl_FragColor = vec4(uColor, alpha);
    #include <tonemapping_fragment>
    #include <encodings_fragment>
  }
`;

const PARTICLE_VERTEX = `
  uniform float uTime;
  uniform float uPixelRatio;
  attribute float aPhase;
  attribute float aSpeed;
  attribute float aSize;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    p.y = mod(p.y + uTime * aSpeed, 38.0) + 0.6;
    p.x += sin(uTime * 0.3 + aPhase) * 1.4;
    p.z += cos(uTime * 0.27 + aPhase * 1.3) * 1.4;
    vec4 view = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = clamp(aSize * uPixelRatio * (190.0 / max(1.0, -view.z)), 1.0, 10.0);
    gl_Position = projectionMatrix * view;
    vAlpha = 0.25 + 0.45 * (0.5 + 0.5 * sin(uTime * 1.7 + aPhase * 6.2831));
  }
`;

const PARTICLE_FRAGMENT = `
  uniform vec3 uColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    float alpha = smoothstep(0.5, 0.05, d) * vAlpha;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(uColor, alpha);
    #include <tonemapping_fragment>
    #include <encodings_fragment>
  }
`;

const SURFACE_VERTEX = `
  uniform float uTime;
  varying vec3 vWorld;
  void main() {
    vec3 p = position;
    p.y += sin(p.x * 0.08 + uTime * 1.1) * 0.35 + sin(p.z * 0.06 - uTime * 0.8) * 0.25;
    vec4 world = modelMatrix * vec4(p, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const SURFACE_FRAGMENT = `
  uniform float uTime;
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform vec3 uSun;
  uniform vec3 uSunDir;
  varying vec3 vWorld;
  void main() {
    vec3 V = normalize(cameraPosition - vWorld);
    float fres = pow(1.0 - abs(V.y), 2.0);
    float ripple = sin(vWorld.x * 0.35 + uTime * 1.7) * sin(vWorld.z * 0.29 - uTime * 1.3);
    vec3 c = mix(uDeep, uShallow, 0.3 + 0.4 * fres + 0.15 * ripple);
    float glint = pow(max(dot(reflect(-V, vec3(0.0, 1.0, 0.0)), normalize(uSunDir)), 0.0), 60.0);
    c += uSun * glint * 1.5;
    float d = length(cameraPosition - vWorld);
    float fog = 1.0 - exp(-0.03 * 0.03 * d * d);
    c = mix(c, vec3(0.02, 0.16, 0.2), clamp(fog, 0.0, 1.0));
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <encodings_fragment>
  }
`;

interface SavedAtmosphere {
  fog: THREE.FogBase | null;
  background: THREE.Color | THREE.Texture | THREE.CubeTexture | null;
  ambientColor: number;
  ambientIntensity: number;
  sunColor: number;
  sunIntensity: number;
}

let active = false;
let unsubscribe: (() => void) | null = null;
let group: THREE.Group | null = null;
let underwaterGroup: THREE.Group | null = null;
let underwaterLocal: THREE.Group | null = null;
let forestGroup: THREE.Group | null = null;
let lake: VerdantLake | null = null;
let groundCover: VerdantGroundCover | null = null;
let underwater = false;
let forestActive = false;
let saved: SavedAtmosphere | null = null;

const timeUniform = { value: 0 };
const pixelRatio = typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
  ? Math.min(2, Math.max(1, window.devicePixelRatio))
  : 1;

function makeShaftMaterial(color: number, opacity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
    },
    vertexShader: SHAFT_VERTEX,
    fragmentShader: SHAFT_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

function makeParticles(count: number, color: number, spread: number, height: number, size: number): THREE.Points {
  const positions = new Float32Array(count * 3);
  const phases = new Float32Array(count);
  const speeds = new Float32Array(count);
  const sizes = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = (Math.random() - 0.5) * spread;
    positions[i * 3 + 1] = 0.6 + Math.random() * height;
    positions[i * 3 + 2] = (Math.random() - 0.5) * spread;
    phases[i] = Math.random() * Math.PI * 2;
    speeds[i] = 0.15 + Math.random() * 0.9;
    sizes[i] = size * (0.6 + Math.random() * 0.8);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uPixelRatio: { value: pixelRatio },
      uColor: { value: new THREE.Color(color) },
    },
    vertexShader: PARTICLE_VERTEX,
    fragmentShader: PARTICLE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  return points;
}

function buildUnderwater(): void {
  underwaterGroup = new THREE.Group();
  underwaterGroup.name = 'verdant-underwater';
  underwaterGroup.visible = false;

  const surfaceGeometry = new THREE.CircleGeometry(LAKE_RADIUS + 200, 64);
  surfaceGeometry.rotateX(-Math.PI / 2);
  const surfaceMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uDeep: { value: new THREE.Color(0x0a4a5a) },
      uShallow: { value: new THREE.Color(0x9fe8ff) },
      uSun: { value: new THREE.Color(0xfff0c0) },
      uSunDir: { value: new THREE.Vector3(0.27, 1, -0.24).normalize() },
    },
    vertexShader: SURFACE_VERTEX,
    fragmentShader: SURFACE_FRAGMENT,
    side: THREE.DoubleSide,
  });
  const surface = new THREE.Mesh(surfaceGeometry, surfaceMaterial);
  surface.name = 'verdant-lake-surface';
  surface.position.set(LAKE_CX, KEMNADER_WATER_Y + 0.08, LAKE_CZ);
  surface.renderOrder = 1;
  underwaterGroup.add(surface);

  underwaterLocal = new THREE.Group();
  underwaterLocal.name = 'verdant-underwater-local';

  const shaftGeometry = new THREE.CylinderGeometry(0.4, 6, 1, 8, 1, true);
  shaftGeometry.translate(0, -0.5, 0);
  const shaftMaterial = makeShaftMaterial(0x9fe8ff, 0.14);
  for (let i = 0; i < 8; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const radius = Math.random() * 90;
    const shaft = new THREE.Mesh(shaftGeometry, shaftMaterial);
    // `underwaterLocal` sits at waterY - 34; the shaft's local top is therefore
    // +34 (the surface) and its base reaches the group's floor.
    shaft.position.set(Math.cos(angle) * radius, 34, Math.sin(angle) * radius);
    shaft.scale.set(0.6 + Math.random() * 0.8, 38 + Math.random() * 8, 0.6 + Math.random() * 0.8);
    shaft.renderOrder = 3;
    underwaterLocal.add(shaft);
  }

  const snow = makeParticles(2500, 0x9fd8e8, 110, 34, 0.5);
  snow.name = 'verdant-marine-snow';
  snow.renderOrder = 4;
  underwaterLocal.add(snow);

  lake = buildVerdantLake();
  underwaterGroup.add(lake.group);

  underwaterGroup.add(underwaterLocal);
  group?.add(underwaterGroup);
}

function buildForest(): void {
  forestGroup = new THREE.Group();
  forestGroup.name = 'verdant-forest-air';
  forestGroup.visible = false;

  const shaftGeometry = new THREE.CylinderGeometry(0.3, 4.5, 1, 8, 1, true);
  shaftGeometry.translate(0, -0.5, 0);
  const shaftMaterial = makeShaftMaterial(0xffe2a0, 0.1);
  for (let i = 0; i < 10; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const radius = Math.random() * 70;
    const shaft = new THREE.Mesh(shaftGeometry, shaftMaterial);
    shaft.position.set(Math.cos(angle) * radius, 26 + Math.random() * 8, Math.sin(angle) * radius);
    shaft.scale.set(0.7 + Math.random() * 0.8, 26, 0.7 + Math.random() * 0.8);
    shaft.renderOrder = 3;
    forestGroup.add(shaft);
  }

  const fireflies = makeParticles(700, 0xffcf6a, 90, 12, 0.35);
  fireflies.name = 'verdant-fireflies';
  fireflies.renderOrder = 4;
  forestGroup.add(fireflies);

  group?.add(forestGroup);
}

function captureSaved(scene: THREE.Scene): void {
  const ambient = getAmbientLight();
  const sun = getDirectionalLight();
  const fog = scene.fog;
  const background = scene.background;
  saved = {
    fog: fog !== null && typeof (fog as THREE.FogExp2).clone === 'function' ? (fog as THREE.FogExp2).clone() : fog,
    background: background instanceof THREE.Color ? background.clone() : background,
    ambientColor: ambient?.color.getHex() ?? 0xffffff,
    ambientIntensity: ambient?.intensity ?? 1,
    sunColor: sun?.color.getHex() ?? 0xffffff,
    sunIntensity: sun?.intensity ?? 1,
  };
}

function applyUnderwater(scene: THREE.Scene): void {
  const ambient = getAmbientLight();
  const sun = getDirectionalLight();
  scene.fog = underwaterFog;
  scene.background = underwaterBackground;
  if (ambient) {
    ambient.color.setHex(UNDERWATER_AMBIENT);
    ambient.intensity = 0.9;
  }
  if (sun) {
    sun.color.setHex(UNDERWATER_SUN);
    sun.intensity = 1.5;
  }
}

function restoreAbove(scene: THREE.Scene): void {
  if (saved === null) return;
  const ambient = getAmbientLight();
  const sun = getDirectionalLight();
  scene.fog = saved.fog;
  scene.background = saved.background;
  if (ambient) {
    ambient.color.setHex(saved.ambientColor);
    ambient.intensity = saved.ambientIntensity;
  }
  if (sun) {
    sun.color.setHex(saved.sunColor);
    sun.intensity = saved.sunIntensity;
  }
}

function applyForest(scene: THREE.Scene): void {
  const ambient = getAmbientLight();
  const sun = getDirectionalLight();
  scene.fog = forestFog;
  scene.background = forestBackground;
  if (ambient) {
    ambient.color.setHex(FOREST_AMBIENT);
    ambient.intensity = 0.8;
  }
  if (sun) {
    sun.color.setHex(FOREST_SUN);
    sun.intensity = 1.9;
  }
}

function update(camera: THREE.PerspectiveCamera, scene: THREE.Scene, delta: number): void {
  if (!active) return;
  timeUniform.value += delta;
  const p = camera.position;
  const origin = OriginRebaseSystem.currentOriginShift();
  const ox = origin?.getOriginX() ?? 0;
  const oy = origin?.getOriginY() ?? 0;
  const oz = origin?.getOriginZ() ?? 0;
  const wx = p.x + ox;
  const wz = p.z + oz;
  const dx = wx - LAKE_CX;
  const dz = wz - LAKE_CZ;
  const inLake = dx * dx + dz * dz < LAKE_RADIUS * LAKE_RADIUS;
  const isUnderwater = inLake && p.y + oy < KEMNADER_WATER_Y - 0.05;
  const orchardDx = wx - ORCHARD_X;
  const orchardDz = wz - ORCHARD_Z;
  const inOrchard = orchardDx * orchardDx + orchardDz * orchardDz < ORCHARD_RADIUS * ORCHARD_RADIUS;
  const isForest = (wx > FOREST_EDGE || inOrchard) && !isUnderwater;

  if (isUnderwater !== underwater) {
    underwater = isUnderwater;
    if (underwaterGroup !== null) underwaterGroup.visible = underwater;
    if (!underwater && !isForest) restoreAbove(scene);
  }
  if (isForest !== forestActive) {
    forestActive = isForest;
    if (forestGroup !== null) forestGroup.visible = isForest;
    if (isForest && !underwater) applyForest(scene);
    else if (!isForest && !underwater) restoreAbove(scene);
  }
  // Every frame, not just on the transition: the hub's environment controller
  // writes fog and the light colours during the update phase, and this runs in
  // the render phase, after it. The region's air has to win the last write.
  if (underwater) applyUnderwater(scene);
  else if (isForest) applyForest(scene);
  if (groundCover !== null) groundCover.group.visible = !underwater;

  if (forestGroup !== null && isForest) {
    forestGroup.position.set(p.x + ox, oy, p.z + oz);
  }
  if (underwater && underwaterLocal !== null) {
    underwaterLocal.position.set(p.x + ox, KEMNADER_WATER_Y - 34 + oy, p.z + oz);
  }
  lake?.update(timeUniform.value, delta, camera, ox, oy, oz);
  groundCover?.update(camera, timeUniform.value, ox, oy, oz);
}

/**
 * Start the hub atmosphere.
 *
 * Safe to call when the scene is not booted (it returns false). Idempotent: a
 * second call while active is a no-op, so a launch retry cannot end up with two
 * fog writers.
 */
export function startVerdantHubAtmosphere(parent?: THREE.Object3D | null): boolean {
  if (active) return true;
  const scene = Engine.getEngineScene();
  const camera = Engine.getEngineCamera();
  const renderer = Engine.getEngineRenderer();
  if (scene === null || camera === null) return false;

  applyVerdantWorldStyle(renderer);
  captureSaved(scene);
  // The hub's 20k-tree forest plus the grass/kelp/underwater pass is heavier
  // than the gameplay budget by design. Raise the guard for the session and
  // restore it on teardown; the default budget and its tests are untouched.
  setRenderBudgetOverride({
    maxDrawCalls: 4_000,
    maxTriangles: 900_000,
    maxShadowCasters: 400,
    maxMaterials: 10_000,
  });

  group = new THREE.Group();
  group.name = 'verdant-hub-atmosphere';
  group.frustumCulled = false;
  // Parent to the level group when the caller has one: the floating origin
  // re-bases the level group, and the grass, kelp and lake bed are authored in
  // world space. A scene-level sibling would stay behind after a rebase.
  if (parent) parent.add(group);
  else scene.add(group);
  buildUnderwater();
  buildForest();
  groundCover = buildVerdantGroundCover();
  group.add(groundCover.group);

  getEngineLogger().info(
    'Verdant',
    `Hub atmosphere parent=${parent?.name ?? 'scene'} · children=${group.children.length} · ` +
      'grass follows the player; the first patch is built at the spawn',
  );

  let last = typeof performance !== 'undefined' ? performance.now() : Date.now();
  unsubscribe = onRender(() => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const delta = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    update(camera, scene, delta);
  });

  active = true;
  getEngineLogger().info('Verdant', 'Hub atmosphere active: Verdant style, Kemnader underwater pass, forest air.');
  return true;
}

/** Stop the hub atmosphere and restore the renderer, fog, lights and sky. */
export function stopVerdantHubAtmosphere(): void {
  if (!active) return;
  active = false;
  if (unsubscribe !== null) {
    unsubscribe();
    unsubscribe = null;
  }
  const scene = Engine.getEngineScene();
  const renderer = Engine.getEngineRenderer();
  restoreAbove(scene ?? new THREE.Scene());
  restoreVerdantWorldStyle(renderer);
  setRenderBudgetOverride(null);
  lake?.dispose();
  lake = null;
  groundCover?.dispose();
  groundCover = null;
  if (group !== null) {
    group.removeFromParent();
    group.traverse((object) => {
      if (object instanceof THREE.Mesh || object instanceof THREE.Points) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) {
          for (const item of material) item.dispose();
        } else {
          material.dispose();
        }
      }
    });
    group.clear();
    group = null;
  }
  underwaterGroup = null;
  underwaterLocal = null;
  forestGroup = null;
  underwater = false;
  forestActive = false;
  saved = null;
  getEngineLogger().info('Verdant', 'Hub atmosphere stopped; original fog, lights and sky restored.');
}

export function isVerdantHubAtmosphereActive(): boolean {
  return active;
}