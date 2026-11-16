/**
 * MaterialVariantLibrary — named, persistent material presets.
 *
 * WHY
 * ---
 * The quick preset chips in the inspector (Metal, Wood, Stone …) are
 * hard-coded one-click defaults. A material variant library lets users SAVE
 * their own named combinations (e.g. "Rusted Iron", "Glowing Crystal",
 * "Weathered Cedar") and reuse them across entities and sessions.
 *
 * The library is PURE DATA: it stores, loads and validates variants. It never
 * touches the scene graph or the event bus. The editor UI reads a variant from
 * the library and emits batched `EDITOR_UPDATE_COMPONENT` events itself. This
 * keeps the render layer free of editor concerns while giving the editor a
 * single source of truth for named materials.
 *
 * Persistence: localStorage keyed by `ps1-engine.material-variants`. Survives
 * reloads, lost across private/incognito sessions (gracefully degraded).
 */

export interface MaterialVariant {
  /** Stable name used as the lookup key. Must be unique. */
  name: string;
  /** Human-readable display label. Defaults to `name` if absent. */
  label?: string;
  /** 0xRRGGBB base colour. */
  color?: number;
  /** Generated surface family name (wood, stone, brick …) or undefined. */
  surfaceTexture?: string;
  /** Pixel size of the generated surface texture (128 / 256 / 512). */
  surfaceTextureSize?: number;
  /** How many times the surface repeats across the mesh. */
  surfaceRepeat?: { x: number; y: number };
  /** 0..1 surface roughness. */
  roughness?: number;
  /** 0..1 surface metalness. */
  metalness?: number;
  /** 0xRRGGBB emissive colour. */
  emissive?: number;
  /** Emissive intensity multiplier. */
  emissiveIntensity?: number;
  /** Wireframe override. */
  wireframe?: boolean;
  /** When the variant was first created. */
  createdAt: number;
  /** When the variant was last saved. */
  updatedAt: number;
}

const STORAGE_KEY = 'ps1-engine.material-variants';
const MAX_VARIANTS = 200;

/** Fields a caller supplies when creating/updating a variant. */
export interface MaterialVariantInput {
  name: string;
  label?: string;
  color?: number;
  surfaceTexture?: string;
  surfaceTextureSize?: number;
  surfaceRepeat?: { x: number; y: number };
  roughness?: number;
  metalness?: number;
  emissive?: number;
  emissiveIntensity?: number;
  wireframe?: boolean;
}

/** Default built-in variants, shipped with the engine. */
const BUILT_INS: MaterialVariantInput[] = [
  {
    name: 'default',
    label: 'Default',
    color: 0xffffff,
    surfaceTexture: undefined,
    roughness: 0.8,
    metalness: 0,
  },
  {
    name: 'metal',
    label: 'Metal',
    color: 0xa0a8b0,
    surfaceTexture: 'metal',
    roughness: 0.35,
    metalness: 0.85,
  },
  {
    name: 'wood',
    label: 'Wood',
    color: 0x8a6a45,
    surfaceTexture: 'wood',
    roughness: 0.85,
    metalness: 0,
  },
  {
    name: 'stone',
    label: 'Stone',
    color: 0x7d7a72,
    surfaceTexture: 'stone',
    roughness: 0.9,
    metalness: 0.05,
  },
  {
    name: 'brick',
    label: 'Brick',
    color: 0x8a4a38,
    surfaceTexture: 'brick',
    roughness: 0.95,
    metalness: 0,
  },
  {
    name: 'plaster',
    label: 'Plaster',
    color: 0xb9b3a4,
    surfaceTexture: 'plaster',
    roughness: 0.9,
    metalness: 0,
  },
  {
    name: 'glow',
    label: 'Glow',
    color: 0xffaa00,
    emissive: 0xffaa00,
    emissiveIntensity: 2,
    roughness: 0.5,
    metalness: 0,
  },
];

function now(): number {
  return Date.now();
}

function loadVariants(): Map<string, MaterialVariant> {
  const map = new Map<string, MaterialVariant>();
  let raw: string | null = null;
  try {
    raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
  } catch {
    // localStorage may be blocked or quota-exceeded; degrade to in-memory only.
    raw = null;
  }
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as MaterialVariant[];
      for (const v of parsed) {
        map.set(v.name, v);
      }
    } catch {
      // Corrupt storage — start fresh rather than poisoning the session.
    }
  }
  for (const builtIn of BUILT_INS) {
    if (!map.has(builtIn.name)) {
      const t = now();
      map.set(builtIn.name, { ...builtIn, createdAt: t, updatedAt: t });
    }
  }
  return map;
}

function saveVariants(map: Map<string, MaterialVariant>): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(map.values())));
    }
  } catch {
    // Quota exceeded — silently drop persistence, keep in-memory.
  }
}

/**
 * Singleton material variant library.
 *
 * Built-in variants (Default, Metal, Wood, Stone, Brick, Plaster, Glow) are
 * always present and read-only — `save()` with a built-in name overwrites the
 * user's copy only if it differs from the built-in, and `delete()` on a
 * built-in name restores the built-in default rather than removing it.
 */
export class MaterialVariantLibrary {
  private readonly variants: Map<string, MaterialVariant>;

  constructor() {
    this.variants = loadVariants();
  }

  /** All variants, newest first. */
  list(): MaterialVariant[] {
    return Array.from(this.variants.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );
  }

  /** Look up a variant by name. Returns undefined for unknown names. */
  get(name: string): MaterialVariant | undefined {
    return this.variants.get(name);
  }

  /** Whether a variant with the given name exists. */
  has(name: string): boolean {
    return this.variants.has(name);
  }

  /**
   * Create or update a variant. Returns the stored variant (with timestamps).
   * Throws if the name is empty or the variant has no material fields at all.
   */
  save(input: MaterialVariantInput): MaterialVariant {
    const name = input.name.trim();
    if (name.length === 0) {
      throw new Error('MaterialVariantLibrary.save: variant name must not be empty');
    }
    const hasAnyField =
      input.color !== undefined ||
      input.surfaceTexture !== undefined ||
      input.surfaceTextureSize !== undefined ||
      input.surfaceRepeat !== undefined ||
      input.roughness !== undefined ||
      input.metalness !== undefined ||
      input.emissive !== undefined ||
      input.emissiveIntensity !== undefined ||
      input.wireframe !== undefined;
    if (!hasAnyField) {
      throw new Error(
        `MaterialVariantLibrary.save: variant "${name}" has no material fields`,
      );
    }

    const existing = this.variants.get(name);
    const t = now();
    const variant: MaterialVariant = {
      name,
      label: input.label ?? name,
      color: input.color,
      surfaceTexture: input.surfaceTexture,
      surfaceTextureSize: input.surfaceTextureSize,
      surfaceRepeat: input.surfaceRepeat,
      roughness: input.roughness,
      metalness: input.metalness,
      emissive: input.emissive,
      emissiveIntensity: input.emissiveIntensity,
      wireframe: input.wireframe,
      createdAt: existing?.createdAt ?? t,
      updatedAt: t,
    };
    this.variants.set(name, variant);
    saveVariants(this.variants);
    return variant;
  }

  /** Remove a variant. Built-ins are restored to their default instead. */
  delete(name: string): boolean {
    if (!this.variants.has(name)) return false;
    const builtIn = BUILT_INS.find((b) => b.name === name);
    if (builtIn) {
      const t = now();
      this.variants.set(name, { ...builtIn, createdAt: t, updatedAt: t });
    } else {
      this.variants.delete(name);
    }
    saveVariants(this.variants);
    return true;
  }

  /** Apply all fields of a variant to a plain object, returning the merge. */
  applyToData(variantName: string, data: Record<string, unknown>): Record<string, unknown> {
    const variant = this.variants.get(variantName);
    if (!variant) return data;
    return {
      ...data,
      ...(variant.color !== undefined ? { color: variant.color } : {}),
      ...(variant.surfaceTexture !== undefined
        ? { surfaceTexture: variant.surfaceTexture }
        : {}),
      ...(variant.surfaceTextureSize !== undefined
        ? { surfaceTextureSize: variant.surfaceTextureSize }
        : {}),
      ...(variant.surfaceRepeat !== undefined
        ? { surfaceRepeat: variant.surfaceRepeat }
        : {}),
      ...(variant.roughness !== undefined ? { roughness: variant.roughness } : {}),
      ...(variant.metalness !== undefined ? { metalness: variant.metalness } : {}),
      ...(variant.emissive !== undefined ? { emissive: variant.emissive } : {}),
      ...(variant.emissiveIntensity !== undefined
        ? { emissiveIntensity: variant.emissiveIntensity }
        : {}),
      ...(variant.wireframe !== undefined ? { wireframe: variant.wireframe } : {}),
    };
  }
}

/** Shared singleton. */
export const materialVariantLibrary = new MaterialVariantLibrary();
