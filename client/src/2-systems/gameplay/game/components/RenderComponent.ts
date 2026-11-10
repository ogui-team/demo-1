/**
 * RenderComponent
 * Describes the visual representation of an EngineObject.
 * The renderer reads this to build or update the Three.js mesh.
 */

export type MeshType = 'box' | 'sphere' | 'cylinder' | 'plane' | 'capsule' | 'cone' | 'wedge' | 'custom' | 'composite';

export interface RenderCompositePart {
  /** Optional stable name for runtime targeting/editor authoring (e.g. door panels). */
  name?: string;
  type: 'box' | 'sphere' | 'cylinder' | 'cone';
  color: string;
  // readonly: composite parts are static data; allows `as const` / literal tuples
  scale: readonly [number, number, number];
  position: readonly [number, number, number];
  animation?: 'wiggle' | 'float' | 'none';
  /** Optional generated surface pattern (SurfaceTextureLibrary family name). */
  surfaceTexture?: string;
  roughness?: number;
  metalness?: number;
  emissive?: string;
  emissiveIntensity?: number;
}

export interface RenderGeometry {
  // box
  width?: number;
  height?: number;
  depth?: number;
  // sphere
  radius?: number;
  segments?: number;
  // cylinder / capsule / cone
  radiusTop?: number;
  radiusBottom?: number;
  radialSegments?: number;
  // plane
  widthSegments?: number;
  heightSegments?: number;
  // custom (GLTF url or AssetLoader key)
  assetKey?: string;
}

export interface RenderComponent {
  readonly type: 'render';
  meshType: MeshType;
  color: number;          // 0xRRGGBB
  emissive?: number;
  emissiveIntensity?: number;
  opacity?: number;
  transparent?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  flatShading?: boolean;
  wireframe?: boolean;
  roughness?: number;
  metalness?: number;
  uvScale?: { x: number; y: number };
  textureMode?: 'prototypeGrid' | 'painter';
  /**
   * Name of a generated tileable surface pattern to paint on this mesh
   * (`SurfaceTextureLibrary`). Absent means the flat `color` only, which is
   * correct for UI-ish or already-detailed props.
   *
   * Carried as a STRING rather than a `SurfaceTextureFamily` so this file keeps
   * no dependency on the render layer's texture module — the render component
   * describes intent, and the renderer owns how intent becomes pixels. An
   * unknown name degrades to the flat colour instead of throwing.
   */
  surfaceTexture?: string;
  /**
   * How many times the surface pattern repeats across this mesh, in world
   * units. Derived from the mesh's own dimensions by `EntityRenderer` so that
   * texture density stays constant regardless of how big the prop is — a 0.5 m
   * crate and a 12 m wall get the same size grain, not the same number of
   * tiles.
   */
  surfaceRepeat?: { x: number; y: number };
  geometry: RenderGeometry;
  compositeParts?: RenderCompositePart[];
  /**
   * Whole-prefab spin, radians per second about Y. 0 or absent means no spin.
   *
   * Distinct from a part's `animation`, which moves ONE mesh inside the
   * prefab: this turns the assembly itself. It is applied to an inner group
   * rather than the entity root, because the root's position and rotation are
   * re-written from the entity transform on every sync and a root-level offset
   * would be stomped the next frame.
   */
  compositeSpin?: number;
  /**
   * Whole-prefab bob, in metres. Applied on the same inner group as
   * `compositeSpin`, so the two compose and neither fights the entity transform.
   */
  compositeBob?: number;
}

export function createRenderComponent(
  meshType: MeshType = 'box',
  color = 0xffffff,
  geometry: RenderGeometry = {},
  overrides: Partial<Omit<RenderComponent, 'type' | 'meshType' | 'color' | 'geometry'>> = {},
): RenderComponent {
  return {
    type: 'render',
    meshType,
    color,
    geometry,
    castShadow: true,
    receiveShadow: true,
    flatShading: true,
    ...overrides,
  };
}
