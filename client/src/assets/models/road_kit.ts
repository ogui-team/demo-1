import * as THREE from 'three';

import { mesh } from './shared';

/**
 * ROAD AND GROUND KIT
 * ===================
 *
 * The frontier's roads were a two-vertex ribbon: one quad strip per straight
 * segment, with a sine "dip" at the edges and nothing else. That is a painted
 * line, not a road — no shoulders, no kerb, no crown, and no way to lay a road
 * that turns.
 *
 * This module is the single definition of what a road IS:
 *
 *   - {@link ROAD_STYLES} — the look of each surface (colour, texture family,
 *     kerb or no kerb).
 *   - {@link buildRoadStripGeometry} — the cross-section, as one geometry builder
 *     used by BOTH the placed tile models and the frontier's ribbon.
 *   - {@link createRoadSection} — a placed, 4 m tile of that road, optionally
 *     curved, with {@link roadSectionExit} telling you where the next one starts.
 *   - {@link createGroundPlate} — square ground plates in five styles.
 *
 * ONE PROFILE, TWO CONSUMERS. A tile and the map ribbon draw the same five-rail
 * cross-section (verge, shoulder, crown, shoulder, verge), so a road built by
 * hand in the editor joins one painted into the map without a seam or a change
 * of width. Two builders of one shape is how this repository has grown "the
 * model and the prefab are fighting" three times; the fix is that there is only
 * one.
 *
 * PIVOT CONVENTION (load-bearing — see `docs/AGENT_DOCTRINE.md` §1, "Three Y's"):
 *   - A road section's **driving surface is y = 0**, and the slab hangs below it.
 *     Dropping a tile on flat ground needs no vertical offset, and stacking two
 *     tiles cannot produce a lip.
 *   - A section is **centred on its chord**, spanning z ∈ [-length/2, +length/2]
 *     for a straight piece, and it runs along **+Z**. Its exit pose is NOT
 *     `(0, length/2)` once it is bent, which is why {@link roadSectionExit}
 *     exists and is derived from the same sampler that built the mesh.
 *   - A ground plate's **top face is y = 0**, centred on x/z.
 */

export type RoadStyleId = 'dirt' | 'cobble' | 'flagstone' | 'timber';
export type GroundPlateStyleId = 'packed_earth' | 'cobble' | 'flagstone' | 'mossy_stone' | 'timber_deck';

/**
 * The section length every road tile is authored at, in metres.
 *
 * Exported because three things must agree on it: the tile builder, the tile's
 * prefab collider, and the map's ribbon spacing. A chain of 4 m pieces closing a
 * corner is only seamless if the piece really is 4 m long.
 */
export const ROAD_SECTION_LENGTH = 4;

/**
 * The turn of the `_bend` variant, in radians (30°, three per 90°).
 *
 * One constant, read by both the model registration and the prefab, so a tile
 * and the collider placed for it cannot describe different corners.
 */
export const ROAD_SECTION_BEND = Math.PI / 6;

/** Ground plate edge length, in metres. */
export const GROUND_PLATE_SIZE = 4;

/** Ground plate slab thickness, in metres (the walking face is y = 0). */
export const GROUND_PLATE_THICKNESS = 0.2;

export interface RoadStyle {
  readonly id: RoadStyleId;
  readonly label: string;
  /** Metres from the centre line to the edge of the driving surface. */
  readonly halfWidth: number;
  /** Metres of shoulder beyond the driving surface, each side. */
  readonly shoulder: number;
  /** How far the centre sits above the shoulders, in metres. */
  readonly crown: number;
  /** How far the verge drops into the ground, in metres. */
  readonly vergeDrop: number;
  /** Kerb stones along the driving surface edge? */
  readonly kerb: boolean;
  readonly surfaceColor: number;
  readonly shoulderColor: number;
  readonly vergeColor: number;
  readonly kerbColor: number;
  /** Tiled surface family for the map ribbon, or null for a flat colour road. */
  readonly texture: { family: string; variant: string } | null;
}

export const ROAD_STYLES: Readonly<Record<RoadStyleId, RoadStyle>> = Object.freeze({
  dirt: {
    id: 'dirt',
    label: 'Packed Dirt Road',
    halfWidth: 1.7,
    shoulder: 0.45,
    crown: 0.05,
    vergeDrop: 0.22,
    kerb: false,
    surfaceColor: 0x6b5540,
    shoulderColor: 0x57452f,
    vergeColor: 0x40342a,
    kerbColor: 0x7a7365,
    texture: { family: 'stone_path', variant: 'path' },
  },
  cobble: {
    id: 'cobble',
    label: 'Cobbled Road',
    halfWidth: 1.7,
    shoulder: 0.4,
    crown: 0.07,
    vergeDrop: 0.18,
    kerb: true,
    surfaceColor: 0x7d7568,
    shoulderColor: 0x5c5346,
    vergeColor: 0x423a30,
    kerbColor: 0x8f887a,
    texture: { family: 'stone_path', variant: 'cobble' },
  },
  flagstone: {
    id: 'flagstone',
    label: 'Flagstone Road',
    halfWidth: 1.9,
    shoulder: 0.35,
    crown: 0.05,
    vergeDrop: 0.2,
    kerb: true,
    surfaceColor: 0x8a8274,
    shoulderColor: 0x625a4c,
    vergeColor: 0x453d33,
    kerbColor: 0x9a9282,
    texture: { family: 'stone_path', variant: 'flagstone' },
  },
  timber: {
    id: 'timber',
    label: 'Timber Road',
    halfWidth: 1.6,
    shoulder: 0.3,
    crown: 0.04,
    vergeDrop: 0.16,
    kerb: true,
    surfaceColor: 0x6a4f33,
    shoulderColor: 0x43301e,
    vergeColor: 0x33261a,
    kerbColor: 0x4a3622,
    texture: { family: 'wood', variant: 'planks' },
  },
});

/** One cross-section station of a road, in local metres. */
export interface RoadSample {
  /** Along the direction of travel (local +Z for a section tile). */
  readonly z: number;
  /** Across the road (local +X). */
  readonly x: number;
  /** Height of the SHOULDERS at this station. The crown is added on top. */
  readonly y: number;
  /** Yaw of the direction of travel at this station, radians, 0 = +Z. */
  readonly heading: number;
}

/**
 * The cross-section, from left verge to right verge, as fractions of
 * `halfWidth`/`shoulder` and height offsets from the shoulder plane.
 *
 * Five rails, four quads per station pair. `profile` is the ONLY place the shape
 * is written down; the strip builder walks it and the tile builder is the strip
 * builder.
 */
const PROFILE: ReadonlyArray<{ offset: (style: RoadStyle) => number; lift: (style: RoadStyle) => number }> = [
  { offset: (s) => -(s.halfWidth + s.shoulder), lift: (s) => -s.vergeDrop },
  { offset: (s) => -s.halfWidth, lift: () => 0 },
  { offset: () => 0, lift: (s) => s.crown },
  { offset: (s) => s.halfWidth, lift: () => 0 },
  { offset: (s) => s.halfWidth + s.shoulder, lift: (s) => -s.vergeDrop },
];

/** How many vertices one station contributes. */
export const ROAD_PROFILE_RAILS = PROFILE.length;

/**
 * Builds the road surface as ONE geometry from stations along its centre line.
 *
 * `samples[i].y` is the ground the road is laid on; the profile's lift is added
 * to it, so a ribbon follows terrain without intersecting it at the verge and
 * without floating at the crown.
 *
 * Vertex colours grade the surface: bright at the crown, mid on the shoulders,
 * dark at the verge. That is what makes a two-metre-wide strip read as a road
 * worn into the ground rather than a decal, and it costs one attribute instead
 * of one material per rail.
 */
export function buildRoadStripGeometry(
  samples: readonly RoadSample[],
  style: RoadStyle,
  options: { groundAt?: (x: number, z: number) => number } = {},
): THREE.BufferGeometry {
  if (samples.length < 2) {
    throw new Error(`buildRoadStripGeometry needs at least two stations, got ${samples.length}`);
  }

  const rails = PROFILE.length;
  const positions = new Float32Array(samples.length * rails * 3);
  const colors = new Float32Array(samples.length * rails * 3);
  const uvs = new Float32Array(samples.length * rails * 2);
  const indices: number[] = [];

  const surface = new THREE.Color(style.surfaceColor);
  const shoulder = new THREE.Color(style.shoulderColor);
  const verge = new THREE.Color(style.vergeColor);
  const railColors = [verge, shoulder, surface, shoulder, verge];

  // UVs exist because the frontier's ribbon carries a tiled surface map. A map
  // with no `uv` attribute samples one texel for the whole road — a flat colour
  // wearing a texture's name — so the strip has to provide a frame: across the
  // profile (u, 0..1) and along the centre line in metres / 4 (v), which is the
  // same repeat the old quad strip asked for.
  const UV_METRES_PER_TILE = 4;
  let travelled = 0;
  let cursor = 0;
  let uvCursor = 0;
  for (let station = 0; station < samples.length; station += 1) {
    const sample = samples[station] as RoadSample;
    const previous = station > 0 ? samples[station - 1] as RoadSample : null;
    if (previous) {
      travelled += Math.hypot(sample.x - previous.x, sample.z - previous.z);
    }
    // The across-road axis is perpendicular to the heading, so a curved section
    // is built by the same loop as a straight one.
    const acrossX = Math.cos(sample.heading);
    const acrossZ = -Math.sin(sample.heading);

    for (let rail = 0; rail < rails; rail += 1) {
      const railDefinition = PROFILE[rail] as (typeof PROFILE)[number];
      const offset = railDefinition.offset(style);
      const x = sample.x + acrossX * offset;
      const z = sample.z + acrossZ * offset;
      // `groundAt` is how a ribbon laid on terrain stays ON the terrain: the
      // shoulder plane follows the surface at that rail's own (x, z) instead of
      // inheriting the centre line's height, so a road crossing a side slope
      // does not float on its downhill edge. Without it the strip is a placed
      // section and `sample.y` is the surface.
      const baseY = options.groundAt ? options.groundAt(x, z) : sample.y;
      positions[cursor] = x;
      positions[cursor + 1] = baseY + railDefinition.lift(style);
      positions[cursor + 2] = z;

      const color = railColors[rail] as THREE.Color;
      colors[cursor] = color.r;
      colors[cursor + 1] = color.g;
      colors[cursor + 2] = color.b;
      cursor += 3;

      uvs[uvCursor] = rail / (rails - 1);
      uvs[uvCursor + 1] = travelled / UV_METRES_PER_TILE;
      uvCursor += 2;
    }
  }

  for (let station = 0; station < samples.length - 1; station += 1) {
    const base = station * rails;
    const next = base + rails;
    for (let rail = 0; rail < rails - 1; rail += 1) {
      const a = base + rail;
      const b = a + 1;
      const c = next + rail;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Concatenates strips into ONE geometry, so a road network is a draw call
 * rather than a mesh per road.
 *
 * Written here rather than pulled from `three/examples` because the merge has to
 * carry the same three attributes the builder writes (`position`, `color`,
 * `uv`) and fail loudly on a part that lacks one: a silently dropped `color`
 * attribute turns a graded road into a white one, which looks like a lighting
 * bug three layers away.
 */
export function mergeRoadStripGeometries(parts: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (parts.length === 0) {
    throw new Error('mergeRoadStripGeometries needs at least one geometry');
  }
  if (parts.length === 1) return parts[0] as THREE.BufferGeometry;

  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vertexOffset = 0;

  for (const part of parts) {
    const position = part.getAttribute('position');
    const color = part.getAttribute('color');
    const uv = part.getAttribute('uv');
    if (!position || !color || !uv) {
      throw new Error('mergeRoadStripGeometries: every part needs position, color and uv');
    }
    for (let i = 0; i < position.count; i += 1) {
      positions.push(position.getX(i), position.getY(i), position.getZ(i));
      colors.push(color.getX(i), color.getY(i), color.getZ(i));
      uvs.push(uv.getX(i), uv.getY(i));
    }
    const partIndex = part.getIndex();
    if (partIndex) {
      for (let i = 0; i < partIndex.count; i += 1) {
        indices.push(partIndex.getX(i) + vertexOffset);
      }
    }
    vertexOffset += position.count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.setIndex(indices);
  merged.computeVertexNormals();
  return merged;
}

/**
 * Samples a road section's centre line as a circular arc of a given total turn.
 *
 * `bend = 0` is a straight line. The arc is centred on its chord so a section's
 * pivot stays in the middle of the piece, and `heading` is symmetric about the
 * middle — which is what lets a chain of sections alternate left/right and stay
 * smooth.
 *
 * For small bends the closed form `(1 - cos k s) / k` loses precision, so the
 * straight case is answered EXACTLY rather than by a limit that is nearly right.
 */
export function sampleRoadCurve(length: number, bend = 0, segments?: number): RoadSample[] {
  if (!(length > 0)) throw new Error(`sampleRoadCurve needs a positive length, got ${length}`);
  const steps = segments ?? Math.max(2, Math.ceil(length / 1));
  const samples: RoadSample[] = [];

  if (Math.abs(bend) < 1e-6) {
    for (let step = 0; step <= steps; step += 1) {
      const s = -length / 2 + (length * step) / steps;
      samples.push({ x: 0, y: 0, z: s, heading: 0 });
    }
    return samples;
  }

  const curvature = bend / length;
  const pointAt = (s: number): { x: number; z: number } => ({
    x: (1 - Math.cos(curvature * s)) / curvature,
    z: Math.sin(curvature * s) / curvature,
  });
  // `pointAt` is odd in x and even in z, so the chord's midpoint is (0, z(end)).
  const chordCentreZ = pointAt(length / 2).z;

  for (let step = 0; step <= steps; step += 1) {
    const s = -length / 2 + (length * step) / steps;
    const point = pointAt(s);
    samples.push({
      x: point.x,
      y: 0,
      z: point.z - chordCentreZ,
      heading: curvature * s,
    });
  }
  return samples;
}

/**
 * Where the NEXT section starts, given a section's length and bend.
 *
 * A bent section does not end at `(0, 0, length/2)`, and a caller that assumed it
 * did would leave a wedge-shaped gap between pieces — visible, unexplained, and
 * exactly the kind of drift a "close enough" constant causes. Derived from the
 * same sampler that builds the mesh, so the two cannot disagree.
 */
export function roadSectionExit(length: number, bend = 0): { x: number; z: number; heading: number } {
  const samples = sampleRoadCurve(length, bend, 8);
  const last = samples[samples.length - 1] as RoadSample;
  return { x: last.x, z: last.z, heading: last.heading };
}

function roadMaterial(style: RoadStyle, map?: THREE.Texture): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    flatShading: true,
    ...(map ? { map } : {}),
  });
}

/**
 * A placed road section: `length` metres of `style` road, centred on its chord,
 * running along +Z, driving surface at y = 0.
 *
 * Built by the strip builder, so a tile and the map ribbon are the same road.
 * `kerb` adds stone edging at intervals; it is decoration on top of the strip,
 * never a change to the profile.
 */
export function createRoadSection(
  styleId: RoadStyleId,
  options: { length?: number; bend?: number; kerb?: boolean } = {},
): THREE.Group {
  const style = ROAD_STYLES[styleId];
  const length = options.length ?? ROAD_SECTION_LENGTH;
  const bend = options.bend ?? 0;
  const group = new THREE.Group();
  group.name = `road_section_${style.id}`;

  const surface = new THREE.Mesh(buildRoadStripGeometry(sampleRoadCurve(length, bend), style), roadMaterial(style));
  surface.name = 'road_surface';
  surface.receiveShadow = true;
  surface.castShadow = false;
  group.add(surface);

  if (options.kerb ?? style.kerb) {
    // Stones sit ON the driving surface edge, tops level with the crown, so a
    // player walking the road is never tripped by a collider-less bump.
    const spacing = 0.9;
    const count = Math.max(1, Math.floor(length / spacing));
    const stoneGeometry = new THREE.BoxGeometry(0.26, 0.14, 0.5);
    const stoneMaterial = new THREE.MeshLambertMaterial({ color: style.kerbColor, flatShading: true });
    const stones = new THREE.InstancedMesh(stoneGeometry, stoneMaterial, count * 2);
    stones.name = 'road_kerbs';
    stones.castShadow = true;
    stones.receiveShadow = true;
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3(1, 1, 1);
    let index = 0;
    for (let step = 0; step < count; step += 1) {
      const s = -length / 2 + ((step + 0.5) * length) / count;
      const curvature = Math.abs(bend) < 1e-6 ? 0 : bend / length;
      const x = curvature === 0 ? 0 : (1 - Math.cos(curvature * s)) / curvature;
      const z = curvature === 0 ? s : Math.sin(curvature * s) / curvature - Math.sin(curvature * (length / 2)) / curvature;
      const heading = curvature * s;
      for (const side of [-1, 1]) {
        const offset = side * (style.halfWidth - 0.18);
        position.set(x + Math.cos(heading) * offset, style.crown - 0.05, z - Math.sin(heading) * offset);
        quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading);
        matrix.compose(position, quaternion, scale);
        stones.setMatrixAt(index, matrix);
        index += 1;
      }
    }
    stones.instanceMatrix.needsUpdate = true;
    group.add(stones);
  }

  return group;
}

export interface GroundPlateStyle {
  readonly id: GroundPlateStyleId;
  readonly label: string;
  readonly baseColor: number;
  readonly topColor: number;
  readonly detailColor: number;
  /** Edge bevel in metres: 0 for a flat plate, >0 for a raised lip. */
  readonly bevel: number;
}

export const GROUND_PLATE_STYLES: Readonly<Record<GroundPlateStyleId, GroundPlateStyle>> = Object.freeze({
  packed_earth: {
    id: 'packed_earth',
    label: 'Packed Earth Plate',
    baseColor: 0x5d4a36,
    topColor: 0x6a563f,
    detailColor: 0x4a3c2c,
    bevel: 0.06,
  },
  cobble: {
    id: 'cobble',
    label: 'Cobble Plate',
    baseColor: 0x6f6759,
    topColor: 0x7d7568,
    detailColor: 0x8a8274,
    bevel: 0.08,
  },
  flagstone: {
    id: 'flagstone',
    label: 'Flagstone Plate',
    baseColor: 0x7a7264,
    topColor: 0x8a8274,
    detailColor: 0x968e7e,
    bevel: 0.1,
  },
  mossy_stone: {
    id: 'mossy_stone',
    label: 'Mossy Stone Plate',
    baseColor: 0x666a5e,
    topColor: 0x6e7266,
    detailColor: 0x4c6b3a,
    bevel: 0.1,
  },
  timber_deck: {
    id: 'timber_deck',
    label: 'Timber Deck Plate',
    baseColor: 0x4a3622,
    topColor: 0x6a4f33,
    detailColor: 0x73563a,
    bevel: 0.04,
  },
});

/**
 * A square ground plate, `size` metres across, top face at y = 0.
 *
 * The slab hangs below the top face, so plates tile edge-to-edge on uneven
 * terrain without a visible lip and a row of them reads as one floor. Styles
 * differ in their surface detail — cobbles, flags, planks, moss — and all of them
 * are built from the two colours in {@link GROUND_PLATE_STYLES} so a new style is
 * data, not another function.
 */
export function createGroundPlate(styleId: GroundPlateStyleId, size = GROUND_PLATE_SIZE): THREE.Group {
  const style = GROUND_PLATE_STYLES[styleId];
  const group = new THREE.Group();
  group.name = `ground_plate_${style.id}`;

  const thickness = GROUND_PLATE_THICKNESS;
  const slab = mesh(new THREE.BoxGeometry(size, thickness, size), style.baseColor);
  slab.position.y = -thickness / 2;
  group.add(slab);

  const walkingSurface = mesh(new THREE.BoxGeometry(size - style.bevel * 2, 0.06, size - style.bevel * 2), style.topColor);
  walkingSurface.position.y = style.bevel * 0.5;
  group.add(walkingSurface);

  const cell = (count: number) => size / count;
  const detail = (width: number, depth: number, x: number, z: number, color: number, height = 0.05) => {
    const piece = mesh(new THREE.BoxGeometry(width, height, depth), color);
    piece.position.set(x, style.bevel * 0.5 + height * 0.5, z);
    return piece;
  };

  switch (style.id) {
    case 'cobble': {
      const count = 4;
      const step = cell(count);
      for (let ix = 0; ix < count; ix += 1) {
        for (let iz = 0; iz < count; iz += 1) {
          // Alternating shade, offset by parity, so the grid does not read as a
          // chessboard — a floor of one colour reads as a painted box.
          const color = (ix + iz) % 2 === 0 ? style.detailColor : style.topColor;
          group.add(detail(step * 0.82, step * 0.82, -size / 2 + step * (ix + 0.5), -size / 2 + step * (iz + 0.5), color, 0.07));
        }
      }
      break;
    }
    case 'flagstone': {
      const count = 2;
      const step = cell(count);
      for (let ix = 0; ix < count; ix += 1) {
        for (let iz = 0; iz < count; iz += 1) {
          group.add(detail(step * 0.9, step * 0.9, -size / 2 + step * (ix + 0.5), -size / 2 + step * (iz + 0.5), style.detailColor, 0.06));
        }
      }
      break;
    }
    case 'mossy_stone': {
      const count = 2;
      const step = cell(count);
      for (let ix = 0; ix < count; ix += 1) {
        for (let iz = 0; iz < count; iz += 1) {
          group.add(detail(step * 0.9, step * 0.9, -size / 2 + step * (ix + 0.5), -size / 2 + step * (iz + 0.5), style.detailColor, 0.06));
        }
      }
      const mossMaterial = new THREE.MeshLambertMaterial({ color: 0x4c6b3a, flatShading: true });
      for (const [x, z] of [[-size * 0.34, size * 0.18], [size * 0.22, -size * 0.3]] as const) {
        const patch = new THREE.Mesh(new THREE.CircleGeometry(size * 0.16, 6), mossMaterial);
        patch.rotation.x = -Math.PI / 2;
        patch.position.set(x, style.bevel * 0.5 + 0.035, z);
        group.add(patch);
      }
      break;
    }
    case 'timber_deck': {
      const planks = 6;
      const plankWidth = size / planks;
      for (let index = 0; index < planks; index += 1) {
        const plank = detail(plankWidth * 0.86, size - 0.1, -size / 2 + plankWidth * (index + 0.5), 0, index % 2 === 0 ? style.detailColor : style.topColor, 0.05);
        group.add(plank);
      }
      break;
    }
    case 'packed_earth':
    default: {
      // Scattered pebbles: deterministic positions, because a floor that differs
      // between two loads of the same map is a floor you cannot place against.
      const pebbles: ReadonlyArray<readonly [number, number]> = [
        [-0.28, -0.22], [0.16, -0.34], [0.33, 0.12], [-0.1, 0.3], [-0.36, 0.34],
      ];
      for (const [nx, nz] of pebbles) {
        const pebble = detail(size * 0.09, size * 0.075, nx * size * 0.5, nz * size * 0.5, style.detailColor, 0.04);
        pebble.rotation.y = (nx + nz) * 0.7;
        group.add(pebble);
      }
      break;
    }
  }

  return group;
}

/** The footprint a road section occupies, for a prefab collider. */
export function roadSectionFootprint(styleId: RoadStyleId, length = ROAD_SECTION_LENGTH): { width: number; depth: number } {
  const style = ROAD_STYLES[styleId];
  return { width: (style.halfWidth + style.shoulder) * 2, depth: length };
}

/**
 * The footprint a ground plate occupies, for a prefab collider.
 *
 * Derived from the same constants the mesh is built from. The thickness is the
 * slab below the walking surface, which is what a collider volume should cover.
 */
export function groundPlateFootprint(size = GROUND_PLATE_SIZE): { width: number; depth: number; height: number } {
  return { width: size, depth: size, height: GROUND_PLATE_THICKNESS };
}
