import type { CompositeMeshPart, PrefabDefinition } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';

export type GeneratorPartType = 'box' | 'sphere' | 'cylinder' | 'cone';

/** One primitive in a generated prefab, positioned relative to the prop's base. */
export interface GeneratorPart {
  readonly type: GeneratorPartType;
  /** CSS-style hex, e.g. `#8b5a2b`. */
  readonly color: string;
  /** World-unit dimensions of the primitive's bounding box. */
  readonly size: { readonly x: number; readonly y: number; readonly z: number };
  /** Position of the part's CENTRE relative to the prop base. */
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly animation?: 'wiggle' | 'float' | 'none';
}

export interface GeneratorSpec {
  /** Human display name; the id is derived from it. */
  readonly name: string;
  /**
   * What to build. `object` is an inert prop; `prop` is authored as
   * scenery with a box collider; `enemy` gets a capsule collider and a
   * `gameplay` component so it can actually fight.
   */
  readonly kind: 'object' | 'prop' | 'enemy';
  readonly parts: readonly GeneratorPart[];
  readonly tags?: readonly string[];
  readonly enemy?: {
    readonly hp: number;
    readonly speed: number;
    readonly aiType: string;
  };
  readonly description?: string;
}

export interface GeneratedPrefab {
  readonly prefabId: string;
  readonly definition: PrefabDefinition;
  /** Non-fatal observations. An empty list means the spec was already clean. */
  readonly warnings: readonly string[];
}

export interface Bounds {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly minY: number;
}

const PART_TYPES: readonly GeneratorPartType[] = ['box', 'sphere', 'cylinder', 'cone'];

/** `#rgb` / `#rrggbb` / `rrggbb`, normalized to `#rrggbb`. Returns null if invalid. */
export function normalizeHexColor(value: unknown): string | null {
  const raw = String(value ?? '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]+$/.test(raw)) return null;
  if (raw.length === 3) {
    return `#${raw.split('').map((c) => c + c).join('').toLowerCase()}`;
  }
  if (raw.length === 6) return `#${raw.toLowerCase()}`;
  return null;
}

/** Display name → prefab id: `"Blood Well Mk II"` → `"prop_blood_well_mk_ii"`. */
export function derivePrefabId(name: string, kind: GeneratorSpec['kind']): string {
  const slug = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const prefix = kind === 'enemy' ? 'enemy' : 'prop';
  return slug ? `${prefix}_${slug}` : prefix;
}

/**
 * The axis-aligned bounds of a set of parts.
 *
 * This is the ONLY source a generated collider is allowed to come from. The
 * temple pack shipped with hand-written colliders and one of them was wrong —
 * `prop_fountain_blood` declared the 0.9 pedestal while the bowl is a radius
 * 0.65 cylinder (1.3 across), so the player clipped through the rim. A
 * generator that asks the designer for a collider number just moves that
 * mistake into the dialog; one that measures the parts cannot make it.
 */
export function computePartsBounds(parts: readonly GeneratorPart[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const part of parts) {
    const hx = positive(part.size.x) / 2;
    const hy = positive(part.size.y) / 2;
    const hz = positive(part.size.z) / 2;
    minX = Math.min(minX, part.position.x - hx);
    maxX = Math.max(maxX, part.position.x + hx);
    minY = Math.min(minY, part.position.y - hy);
    maxY = Math.max(maxY, part.position.y + hy);
    minZ = Math.min(minZ, part.position.z - hz);
    maxZ = Math.max(maxZ, part.position.z + hz);
  }

  if (parts.length === 0) {
    return { width: 1, height: 1, depth: 1, minY: 0 };
  }
  return {
    width: Math.max(maxX - minX, 0.01),
    height: Math.max(maxY - minY, 0.01),
    depth: Math.max(maxZ - minZ, 0.01),
    minY,
  };
}

function positive(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0.01;
}

/**
 * Id that does not collide with an existing set.
 *
 * `PrefabSystem.registerPrefab` is LAST-WINS (`this.prefabs.set(name, …)`), so
 * a generated id that reuses an existing one silently REPLACES that prefab —
 * a well-built generator could delete a shipped asset with no error anywhere.
 * The suffix is appended before registration, not after the damage.
 */
export function allocatePrefabId(desired: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(desired)) return desired;
  let counter = 2;
  while (used.has(`${desired}_${counter}`)) counter += 1;
  return `${desired}_${counter}`;
}

function toCompositeParts(parts: readonly GeneratorPart[]): CompositeMeshPart[] {
  return parts.map((part) => ({
    type: part.type,
    color: part.color,
    // The contract is a readonly tuple; the arrays here are freshly allocated
    // by the caller, so the cast is a narrowing of a literal we just built.
    scale: [part.size.x, part.size.y, part.size.z] as unknown as readonly [number, number, number],
    position: [part.position.x, part.position.y, part.position.z] as unknown as readonly [number, number, number],
    animation: part.animation ?? 'none',
  }));
}

/** `#rrggbb` → the decimal the prefab `color` field wants. */
function hexToDecimal(hex: string): number {
  return parseInt(hex.replace('#', ''), 16) || 0xffffff;
}

/**
 * Build a registrable prefab definition from a spec.
 *
 * Everything the designer would otherwise have to know is derived here:
 * the collider from the parts, the capsule radius from the height, the id from
 * the name, the category from the kind. `takenIds` must be the registry's
 * current keys so a generated id cannot overwrite an existing prefab.
 */
export function buildGeneratedPrefab(
  spec: GeneratorSpec,
  takenIds: Iterable<string> = [],
): GeneratedPrefab {
  const warnings: string[] = [];
  const name = String(spec.name ?? '').trim();
  if (name.length === 0) {
    throw new Error('[PrefabGenerator] A prefab needs a name.');
  }
  const parts = (spec.parts ?? []).filter((part) => part && PART_TYPES.includes(part.type));
  if (parts.length === 0) {
    throw new Error('[PrefabGenerator] A prefab needs at least one part.');
  }

  // Every part colour is normalized before it reaches the renderer: an invalid
  // hex would otherwise become `NaN` or black in the composite material, which
  // reads as "the generator makes black props".
  const coloredParts = parts.map((part) => {
    const hex = normalizeHexColor(part.color);
    if (hex === null) {
      warnings.push(`Part "${part.type}" had an invalid colour "${String(part.color)}"; using white.`);
      return { ...part, color: '#ffffff' };
    }
    return { ...part, color: hex };
  });

  const bounds = computePartsBounds(coloredParts);
  if (bounds.minY < -0.05) {
    warnings.push(
      `Parts reach ${bounds.minY.toFixed(2)} m below the base; the prop will float. Raise the parts or the placement plane.`,
    );
  }

  const desiredId = derivePrefabId(name, spec.kind);
  const prefabId = allocatePrefabId(desiredId, takenIds);
  if (prefabId !== desiredId) {
    warnings.push(`"${desiredId}" is already registered; saved as "${prefabId}" instead.`);
  }

  const isEnemy = spec.kind === 'enemy';
  const accentHex = coloredParts[0]?.color ?? '#ffffff';
  const tags = new Set<string>((spec.tags ?? []).map((tag) => String(tag).trim().toLowerCase()).filter(Boolean));
  if (isEnemy) tags.add('enemy');
  tags.add('generated');

  // Enemy colliders are capsules so the AI and physics treat them as a body,
  // not a crate; radius is half the widest horizontal extent.
  const radius = Math.max(bounds.width, bounds.depth) / 2;
  const collider = isEnemy
    ? { shape: 'capsule' as const, size: { capsuleRadius: radius, capsuleHeight: bounds.height + radius * 2 } }
    : { shape: 'box' as const, size: { width: bounds.width, height: bounds.height, depth: bounds.depth } };

  const components: NonNullable<PrefabDefinition['components']> = [];
  if (isEnemy) {
    const hp = Number(spec.enemy?.hp);
    const speed = Number(spec.enemy?.speed);
    components.push({
      name: 'gameplay',
      data: {
        hp: Number.isFinite(hp) && hp > 0 ? Math.round(hp) : 100,
        speed: Number.isFinite(speed) && speed > 0 ? speed : 3,
        aiType: String(spec.enemy?.aiType ?? 'generated'),
      },
    });
  }

  const definition: PrefabDefinition = {
    name,
    entityType: isEnemy ? 'Prefab_Enemy' : 'Prefab_Prop',
    color: hexToDecimal(accentHex),
    networked: true,
    compositeMesh: toCompositeParts(coloredParts),
    collider,
    tags: [...tags],
    components,
    metadata: {
      editorMetadata: {
        displayName: name,
        description: String(spec.description ?? '').trim()
          || `Generated ${spec.kind}: ${coloredParts.length} part(s), ${bounds.width.toFixed(1)}×${bounds.height.toFixed(1)}×${bounds.depth.toFixed(1)} m.`,
        category: isEnemy ? 'Enemies' : spec.kind === 'prop' ? 'Props' : 'SetDressing',
        tags: [...tags],
      },
    },
  };

  return { prefabId, definition, warnings };
}
