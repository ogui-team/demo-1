// File: client/src/4-runtime/runtime/verdant/VerdantHubLake.ts
//
// THE KEMNADER LAKE, IN THE ABYSSAL STYLE
// --------------------------------------
// The reference's lake is a place, not a plane: a kelp forest on the bed,
// caustics crawling over the floor, fish holding station in the water column,
// bubbles rising, and two landmarks the player can swim to. This module builds
// that place additively for the hub's existing Kemnader bowl. It does not touch
// the terrain, the water surface or the world builder.
//
// WHY IT IS SEPARATE FROM THE ATMOSPHERE
// --------------------------------------
// The atmosphere owns the *air* (fog, ambient, the surface from below, the
// shafts, the marine snow). The lake owns the *contents* — things that sit on
// the bed and move through the water. Keeping them apart means the lake can be
// rebuilt or culled without re-authoring the air, and the air can be tuned
// without touching a single fish.

import * as THREE from 'three';
import {
  KEMNADER_AURELIA_OFFSET_X,
  KEMNADER_AURELIA_OFFSET_Z,
  KEMNADER_LAKE_RADIUS,
  KEMNADER_WATER_Y,
} from '@shared/contracts';
import { createSeededRandom } from '@engine/2-systems/render/cinematic/ShowcaseNoise';
import { getQualityTierProfile } from '@engine/2-systems/render/QualityTier';
import { getAureliaSurfaceHeight } from '../coordinators/AureliaFrontierTerrain';

const LAKE_CX = KEMNADER_AURELIA_OFFSET_X;
const LAKE_CZ = KEMNADER_AURELIA_OFFSET_Z;
const LAKE_R = KEMNADER_LAKE_RADIUS;

const CAUSTIC_VERTEX = `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const CAUSTIC_FRAGMENT = `
  uniform float uTime;
  uniform vec3 uColor;
  varying vec3 vWorld;
  float caus(vec2 uv, float t) {
    vec2 p = uv * 6.2831853;
    vec2 i = p;
    float c = 0.0;
    for (int n = 1; n <= 5; n++) {
      float tt = t * (1.0 - 3.5 / float(n));
      i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
      float s = sin(i.x + tt);
      float k = cos(i.y + tt);
      c += abs(s * k) / (1.25 * sqrt(s * s + k * k) + 1e-4);
    }
    c = 1.17 - pow(c / 5.0, 1.4);
    return pow(abs(c), 8.0);
  }
  void main() {
    float c = caus(vWorld.xz * 0.035, uTime * 0.4 + 11.0);
    float d = length(vWorld - cameraPosition);
    float fade = 1.0 - exp(-0.03 * 0.03 * d * d);
    vec3 color = uColor * c * 1.4;
    gl_FragColor = vec4(color, c * (1.0 - fade * 0.7));
    #include <tonemapping_fragment>
    #include <encodings_fragment>
  }
`;

const BUBBLE_VERTEX = `
  uniform float uTime;
  uniform float uPixelRatio;
  attribute float aPhase;
  attribute float aSpeed;
  attribute float aSize;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    p.y = mod(p.y + uTime * aSpeed, 30.0) + 0.6;
    p.x += sin(uTime * 1.7 + aPhase) * 0.35;
    p.z += cos(uTime * 1.3 + aPhase * 1.3) * 0.35;
    vec4 view = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = clamp(aSize * uPixelRatio * (190.0 / max(1.0, -view.z)), 1.0, 12.0);
    gl_Position = projectionMatrix * view;
    vAlpha = 0.35 + 0.35 * (0.5 + 0.5 * sin(uTime * 3.0 + aPhase * 6.2831));
  }
`;

const BUBBLE_FRAGMENT = `
  uniform vec3 uColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    float rim = smoothstep(0.5, 0.34, d) * smoothstep(0.18, 0.34, d);
    float core = smoothstep(0.22, 0.0, d) * 0.35;
    float alpha = (rim + core) * vAlpha;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(uColor, alpha);
    #include <tonemapping_fragment>
    #include <encodings_fragment>
  }
`;

const MANTA_VERTEX = `
  uniform float uTime;
  uniform float uPhase;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  void main() {
    vec3 p = position;
    float span = abs(p.x);
    p.y += sin(uTime * 1.4 + uPhase - span * 1.3) * 0.28 * span * span;
    vec4 world = modelMatrix * vec4(p, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vec4 view = viewMatrix * world;
    vViewDir = normalize(-view.xyz);
    gl_Position = projectionMatrix * view;
  }
`;

const MANTA_FRAGMENT = `
  uniform vec3 uTop;
  uniform vec3 uBelly;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  void main() {
    float top = clamp(vNormalW.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 color = mix(uBelly, uTop, top);
    float rim = pow(1.0 - abs(dot(normalize(vNormalW), normalize(vViewDir))), 2.0);
    color += vec3(0.25, 0.45, 0.55) * rim * 0.35;
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <encodings_fragment>
  }
`;

function buildKelpGeometry(): THREE.BufferGeometry {
  // A kelp COLUMN, not a single blade: six blades around a common base. The
  // reference's 2M "kelp leaves" are leaves on columns; one instanced column of
  // six blades gets the same read at a fraction of the instance count.
  const segments = 5;
  const blades = 3;
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const base = new THREE.Color(0x1f4a2a);
  const tip = new THREE.Color(0x6fbf4a);
  const color = new THREE.Color();
  const matrix = new THREE.Matrix4();
  const euler = new THREE.Euler();
  const vertex = new THREE.Vector3();

  for (let b = 0; b < blades; b += 1) {
    const yaw = (b / blades) * Math.PI * 2 + (b % 2) * 0.22;
    const lean = 0.05 + (b % 3) * 0.05;
    euler.set(lean, yaw, 0);
    matrix.makeRotationFromEuler(euler);
    const start = positions.length / 3;
    for (let i = 0; i <= segments; i += 1) {
      const y = i / segments;
      const width = 0.16 * Math.pow(1 - y, 0.7) + 0.01;
      const z = Math.sin(y * 1.4) * 0.05;
      for (const side of [-1, 1]) {
        vertex.set(side * width, y, z).applyMatrix4(matrix);
        positions.push(vertex.x, vertex.y, vertex.z);
        uvs.push(side < 0 ? 0 : 1, y);
        color.copy(base).lerp(tip, y);
        colors.push(color.r, color.g, color.b);
      }
    }
    for (let i = 0; i < segments; i += 1) {
      const a = start + i * 2;
      const bb = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, bb, d, a, d, c);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function applyKelpSway(material: THREE.MeshLambertMaterial, time: { value: number }): void {
  material.onBeforeCompile = (shader: THREE.Shader) => {
    shader.uniforms.uKelpTime = time;
    shader.vertexShader = `uniform float uKelpTime;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
  float kelpPhase = instanceMatrix[3].x * 0.11 + instanceMatrix[3].z * 0.13;
#else
  float kelpPhase = 0.0;
#endif
  float bend = pow(clamp(position.y, 0.0, 1.0), 1.5);
  transformed.x += sin(uKelpTime * 0.55 + kelpPhase + position.y * 0.6) * 0.28 * bend;
  transformed.z += cos(uKelpTime * 0.43 + kelpPhase * 1.3 + position.y * 0.5) * 0.22 * bend;`,
    );
  };
  material.customProgramCacheKey = () => 'verdant-kelp-sway';
}

interface FishData {
  cx: number;
  cz: number;
  radius: number;
  y: number;
  speed: number;
  phase: number;
  scale: number;
}

interface MantaData {
  mesh: THREE.Mesh;
  cx: number;
  cz: number;
  radius: number;
  y: number;
  speed: number;
  phase: number;
  scale: number;
}

export interface VerdantLake {
  readonly group: THREE.Group;
  update(elapsed: number, delta: number, camera: THREE.PerspectiveCamera, originX: number, originY: number, originZ: number): void;
  dispose(): void;
}

export function buildVerdantLake(): VerdantLake {
  const group = new THREE.Group();
  group.name = 'verdant-lake';
  const rng = createSeededRandom(0x1a9e);
  const time = { value: 0 };
  const disposables: Array<{ dispose: () => void }> = [];

  // ── Caustics on the lake bed ─────────────────────────────────────────────
  const causticGeometry = new THREE.CircleGeometry(LAKE_R, 128);
  causticGeometry.rotateX(-Math.PI / 2);
  {
    const position = causticGeometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < position.count; i += 1) {
      const x = position.getX(i) + LAKE_CX;
      const z = position.getZ(i) + LAKE_CZ;
      position.setY(i, getAureliaSurfaceHeight(x, z) + 0.07);
    }
    position.needsUpdate = true;
    causticGeometry.computeVertexNormals();
    causticGeometry.computeBoundingSphere();
  }
  const causticMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: time,
      uColor: { value: new THREE.Color(0x9fe8ff) },
    },
    vertexShader: CAUSTIC_VERTEX,
    fragmentShader: CAUSTIC_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const caustics = new THREE.Mesh(causticGeometry, causticMaterial);
  caustics.name = 'verdant-lake-caustics';
  caustics.position.set(LAKE_CX, 0, LAKE_CZ);
  caustics.renderOrder = 2;
  group.add(caustics);
  disposables.push(causticGeometry, causticMaterial);

  // ── Kelp forest on the bed ───────────────────────────────────────────────
  // Tier-scaled for the same reason the ground cover is: 6,000 DoubleSide
  // kelp cards with a per-vertex sway shader are `frustumCulled = false`, so
  // they are pure fill cost the `low` tier never reduced. See
  // `VerdantHubGroundCover.scaledCount` for the full rationale.
  const kelpCount = Math.max(1, Math.round(6_000 * getQualityTierProfile().foliageDensityMultiplier));
  const kelpGeometry = buildKelpGeometry();
  const kelpMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    emissive: new THREE.Color(0x062a12),
    emissiveIntensity: 0.45,
  });
  applyKelpSway(kelpMaterial, time);
  const kelp = new THREE.InstancedMesh(kelpGeometry, kelpMaterial, kelpCount);
  kelp.name = 'verdant-lake-kelp';
  kelp.frustumCulled = false;
  {
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const euler = new THREE.Euler();
    const color = new THREE.Color();
    const dark = new THREE.Color(0x1f5a2a);
    const light = new THREE.Color(0x8fd14f);
    for (let i = 0; i < kelpCount; i += 1) {
      const angle = rng() * Math.PI * 2;
      const radius = Math.sqrt(rng()) * Math.min(LAKE_R - 20, 320);
      const x = LAKE_CX + Math.cos(angle) * radius;
      const z = LAKE_CZ + Math.sin(angle) * radius;
      const y = getAureliaSurfaceHeight(x, z);
      const height = 12 + rng() * 40;
      const width = 0.8 + rng() * 1.4;
      position.set(x, y, z);
      euler.set((rng() - 0.5) * 0.2, rng() * Math.PI * 2, (rng() - 0.5) * 0.2);
      quaternion.setFromEuler(euler);
      scale.set(width, height, width);
      matrix.compose(position, quaternion, scale);
      kelp.setMatrixAt(i, matrix);
      color.copy(dark).lerp(light, rng());
      kelp.setColorAt(i, color);
    }
    kelp.instanceMatrix.needsUpdate = true;
    if (kelp.instanceColor) kelp.instanceColor.needsUpdate = true;
  }
  group.add(kelp);
  disposables.push(kelpGeometry, kelpMaterial);

  // ── Fish school ──────────────────────────────────────────────────────────
  const fishCount = 240;
  const fishGeometry = new THREE.ConeGeometry(0.16, 0.7, 5);
  fishGeometry.rotateX(Math.PI / 2);
  const fishMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    flatShading: true,
    emissive: new THREE.Color(0x0a2a33),
    emissiveIntensity: 0.3,
  });
  const fish = new THREE.InstancedMesh(fishGeometry, fishMaterial, fishCount);
  fish.name = 'verdant-lake-fish';
  fish.frustumCulled = false;
  fish.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const fishData: FishData[] = [];
  {
    const color = new THREE.Color();
    const palette = [0x9fd8e8, 0xffd27a, 0x7af0c0, 0xff9ad5];
    for (let i = 0; i < fishCount; i += 1) {
      const data: FishData = {
        cx: LAKE_CX + (rng() - 0.5) * 180,
        cz: LAKE_CZ + (rng() - 0.5) * 180,
        radius: 6 + rng() * 30,
        y: KEMNADER_WATER_Y - 4 - rng() * 18,
        speed: 0.15 + rng() * 0.35,
        phase: rng() * Math.PI * 2,
        scale: 0.7 + rng() * 0.8,
      };
      fishData.push(data);
      color.setHex(palette[i % palette.length]);
      fish.setColorAt(i, color);
    }
    if (fish.instanceColor) fish.instanceColor.needsUpdate = true;
  }
  group.add(fish);
  disposables.push(fishGeometry, fishMaterial);

  // ── Mantas ───────────────────────────────────────────────────────────────
  const mantaGeometry = new THREE.BufferGeometry();
  {
    const positions = new Float32Array([
      0, 0, 0.9,
      -1.8, 0.08, 0.1,
      -0.5, 0, -0.9,
      0, 0, -0.6,
      0.5, 0, -0.9,
      1.8, 0.08, 0.1,
    ]);
    const uvs = new Float32Array([0.5, 1, 0, 0.5, 0.2, 0, 0.5, 0.2, 0.8, 0, 1, 0.5]);
    mantaGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    mantaGeometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    mantaGeometry.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 5, 3, 4, 5]);
    mantaGeometry.computeVertexNormals();
  }
  const mantaMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: time,
      uPhase: { value: 0 },
      uTop: { value: new THREE.Color(0x1a2a3a) },
      uBelly: { value: new THREE.Color(0xd8e8f0) },
    },
    vertexShader: MANTA_VERTEX,
    fragmentShader: MANTA_FRAGMENT,
    side: THREE.DoubleSide,
  });
  const mantas: MantaData[] = [];
  for (let i = 0; i < 3; i += 1) {
    const material = mantaMaterial.clone();
    material.uniforms.uTime = time;
    material.uniforms.uPhase = { value: rng() * Math.PI * 2 };
    const mesh = new THREE.Mesh(mantaGeometry, material);
    mesh.name = `verdant-manta-${i}`;
    const scale = 1.2 + rng() * 1.4;
    mesh.scale.setScalar(scale);
    group.add(mesh);
    mantas.push({
      mesh,
      cx: LAKE_CX + (rng() - 0.5) * 80,
      cz: LAKE_CZ + (rng() - 0.5) * 80,
      radius: 20 + rng() * 40,
      y: KEMNADER_WATER_Y - 8 - rng() * 10,
      speed: 0.08 + rng() * 0.08,
      phase: rng() * Math.PI * 2,
      scale,
    });
    disposables.push(material);
  }
  disposables.push(mantaGeometry, mantaMaterial);

  // ── Bubbles ──────────────────────────────────────────────────────────────
  const bubbleCount = 1_200;
  const bubblePositions = new Float32Array(bubbleCount * 3);
  const bubblePhases = new Float32Array(bubbleCount);
  const bubbleSpeeds = new Float32Array(bubbleCount);
  const bubbleSizes = new Float32Array(bubbleCount);
  for (let i = 0; i < bubbleCount; i += 1) {
    bubblePositions[i * 3] = (rng() - 0.5) * 90;
    bubblePositions[i * 3 + 1] = 0.6 + rng() * 29;
    bubblePositions[i * 3 + 2] = (rng() - 0.5) * 90;
    bubblePhases[i] = rng() * Math.PI * 2;
    bubbleSpeeds[i] = 1.2 + rng() * 2.4;
    bubbleSizes[i] = 0.8 + rng() * 2.2;
  }
  const bubbleGeometry = new THREE.BufferGeometry();
  bubbleGeometry.setAttribute('position', new THREE.BufferAttribute(bubblePositions, 3));
  bubbleGeometry.setAttribute('aPhase', new THREE.BufferAttribute(bubblePhases, 1));
  bubbleGeometry.setAttribute('aSpeed', new THREE.BufferAttribute(bubbleSpeeds, 1));
  bubbleGeometry.setAttribute('aSize', new THREE.BufferAttribute(bubbleSizes, 1));
  const bubbleMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: time,
      uPixelRatio: { value: typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' ? Math.min(2, Math.max(1, window.devicePixelRatio)) : 1 },
      uColor: { value: new THREE.Color(0xbfe8ff) },
    },
    vertexShader: BUBBLE_VERTEX,
    fragmentShader: BUBBLE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const bubbles = new THREE.Points(bubbleGeometry, bubbleMaterial);
  bubbles.name = 'verdant-lake-bubbles';
  bubbles.frustumCulled = false;
  group.add(bubbles);
  disposables.push(bubbleGeometry, bubbleMaterial);

  // ── Shipwreck ────────────────────────────────────────────────────────────
  {
    const shipX = LAKE_CX + 70;
    const shipZ = LAKE_CZ - 40;
    const bed = getAureliaSurfaceHeight(shipX, shipZ);
    const ship = new THREE.Group();
    ship.name = 'verdant-sunken-ship';
    const wood = new THREE.MeshLambertMaterial({ color: 0x3a2a1e, flatShading: true });
    const dark = new THREE.MeshLambertMaterial({ color: 0x241a12, flatShading: true });
    const hull = new THREE.Mesh(new THREE.BoxGeometry(20, 4, 6), wood);
    hull.position.y = 1.4;
    hull.rotation.z = 0.22;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(16, 0.5, 5), dark);
    deck.position.y = 3.6;
    deck.rotation.z = 0.22;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.35, 12, 6), dark);
    mast.position.set(-2, 8, 0);
    mast.rotation.z = 0.5;
    ship.add(hull, deck, mast);
    for (let i = 0; i < 5; i += 1) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.4, 5, 7), wood);
      rib.position.set(-8 + i * 4, 3.5, 0);
      rib.rotation.z = 0.22 + (rng() - 0.5) * 0.2;
      ship.add(rib);
    }
    ship.position.set(shipX, bed, shipZ);
    ship.rotation.y = rng() * Math.PI * 2;
    group.add(ship);
    disposables.push(wood, dark);
  }

  // ── Whale-fluke sculpture ────────────────────────────────────────────────
  {
    const flukeX = LAKE_CX - 90;
    const flukeZ = LAKE_CZ + 55;
    const bed = getAureliaSurfaceHeight(flukeX, flukeZ);
    const sculpture = new THREE.Group();
    sculpture.name = 'verdant-whale-fluke';
    const stone = new THREE.MeshLambertMaterial({ color: 0x6f7a6a, flatShading: true });
    const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(3, 4, 3, 8), stone);
    pedestal.position.y = 1.5;
    const left = new THREE.Mesh(new THREE.SphereGeometry(3, 8, 5), stone);
    left.scale.set(1.4, 0.25, 0.7);
    left.position.set(-2.4, 4.2, 0);
    left.rotation.z = 0.35;
    const right = new THREE.Mesh(new THREE.SphereGeometry(3, 8, 5), stone);
    right.scale.set(1.4, 0.25, 0.7);
    right.position.set(2.4, 4.2, 0);
    right.rotation.z = -0.35;
    sculpture.add(pedestal, left, right);
    sculpture.position.set(flukeX, bed, flukeZ);
    sculpture.rotation.y = 0.6;
    group.add(sculpture);
    disposables.push(stone);
  }

  const fishMatrix = new THREE.Matrix4();
  const fishPosition = new THREE.Vector3();
  const fishQuaternion = new THREE.Quaternion();
  const fishScale = new THREE.Vector3();
  const fishEuler = new THREE.Euler();

  function updateFish(elapsed: number): void {
    for (let i = 0; i < fishData.length; i += 1) {
      const data = fishData[i];
      const angle = elapsed * data.speed + data.phase;
      const x = data.cx + Math.cos(angle) * data.radius;
      const z = data.cz + Math.sin(angle) * data.radius;
      const y = data.y + Math.sin(elapsed * 0.6 + data.phase) * 0.6;
      fishPosition.set(x, y, z);
      fishEuler.set(0, -angle, Math.sin(elapsed * 2 + data.phase) * 0.12);
      fishQuaternion.setFromEuler(fishEuler);
      fishScale.setScalar(data.scale);
      fishMatrix.compose(fishPosition, fishQuaternion, fishScale);
      fish.setMatrixAt(i, fishMatrix);
    }
    fish.instanceMatrix.needsUpdate = true;
  }

  function updateMantas(elapsed: number): void {
    for (const manta of mantas) {
      const angle = elapsed * manta.speed + manta.phase;
      const x = manta.cx + Math.cos(angle) * manta.radius;
      const z = manta.cz + Math.sin(angle) * manta.radius;
      const y = manta.y + Math.sin(elapsed * 0.5 + manta.phase) * 1.2;
      manta.mesh.position.set(x, y, z);
      manta.mesh.rotation.set(0, -angle, Math.sin(angle) * 0.18);
      manta.mesh.scale.setScalar(manta.scale);
      manta.mesh.updateMatrixWorld();
    }
  }

  updateFish(0);
  updateMantas(0);

  return {
    group,
    update(elapsed: number, _delta: number, camera: THREE.PerspectiveCamera, originX = 0, originY = 0, originZ = 0): void {
      time.value = elapsed;
      updateFish(elapsed);
      updateMantas(elapsed);
      bubbles.position.set(
        camera.position.x + originX,
        KEMNADER_WATER_Y - 30 + originY,
        camera.position.z + originZ,
      );
    },
    dispose(): void {
      group.removeFromParent();
      group.traverse((object) => {
        if (object instanceof THREE.Mesh || object instanceof THREE.Points) {
          if (object instanceof THREE.InstancedMesh) object.dispose();
          object.geometry.dispose();
          const material = object.material;
          if (Array.isArray(material)) {
            for (const item of material) item.dispose();
          } else {
            material.dispose();
          }
        }
      });
      for (const item of disposables) item.dispose();
      disposables.length = 0;
    },
  };
}