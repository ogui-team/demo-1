// File: client/src/2-systems/render/cinematic/verdant/VerdantHollowConfig.ts
//
// THE MEASURABLE PART OF THE VERDANT HOLLOW
// ----------------------------------------
// A benchmark is only a benchmark if the thing it varies is a number, the
// number is the only thing that changes between rungs, and the scene is
// identical every run. So the load is one flat record of population counts and
// the rungs are a ladder over that record.
//
// WHY THE COUNTS LIVE HERE AND NOT IN THE WORLD BUILDER
// ---------------------------------------------------
// `VerdantHollowWorld` needs the counts to size its buffers; the benchmark needs
// them to label a rung; the HUD needs them to print the population; and the
// tests need them to assert that a rung is strictly heavier than the one before
// it. A count written in the builder would be a second owner of the same fact,
// and the second owner is where the drift starts (AGENTS.md §3).
//
// The world builder is deterministic: a given config and seed produce the same
// tree positions, the same leaf placement and the same colours on every boot.
// That is what makes a frame-time comparison across machines mean anything.

/** Every population the hollow can vary. All values are counts, never fractions. */
export interface VerdantLoadConfig {
  /** Tree trunks. Each trunk carries a share of the leaf cards. */
  readonly trees: number;
  /** Leaf cards in the canopy. Two triangles each. */
  readonly leaves: number;
  /** Fern blades on the forest floor. Ten triangles each. */
  readonly ferns: number;
  /** Mushroom clusters (one stem + one cap each). */
  readonly mushrooms: number;
  /** Mossy boulders and standing stones. */
  readonly rocks: number;
  /** Glowing magenta / pink ground cover. */
  readonly flowers: number;
  /** Birds circling above the canopy. */
  readonly birds: number;
  /** Butterflies / moths drifting through the understory. */
  readonly insects: number;
  /** Bioluminescent motes drifting through the volume. Points, no triangles. */
  readonly fireflies: number;
  /** Volumetric light shafts from the canopy to the floor. */
  readonly shafts: number;
  /** Individual leaves falling through the air, CPU-animated. */
  readonly fallingLeaves: number;
}

/** One rung of the population ladder. */
export interface VerdantRung {
  readonly label: string;
  readonly config: VerdantLoadConfig;
  /** Marks the configuration the demo opens on. */
  readonly shipped?: boolean;
}

/**
 * Fixed set dressing, deliberately outside the population ladder.
 *
 * The twelve floating boulders are part of the scene's identity, not a quality
 * knob: a benchmark rung that varied them would be measuring a different set
 * piece at every step.
 */
export const VERDANT_FLOATING_ROCK_COUNT = 12;

/**
 * The shipped load.
 *
 * "Old growth" is the default rather than the heaviest rung: a menu tech demo
 * that opens by dropping the tab's GPU to single-digit frames is a demo nobody
 * reaches the second rung of. The heavier rungs are what the ladder is for.
 */
export const DEFAULT_VERDANT_LOAD: VerdantLoadConfig = {
  trees: 380,
  leaves: 180_000,
  ferns: 180_000,
  mushrooms: 900,
  rocks: 180,
  flowers: 3_000,
  birds: 90,
  insects: 120,
  fireflies: 18_000,
  shafts: 26,
  fallingLeaves: 1_100,
};

/**
 * Hard ceilings, used to sanitise a config and to keep a typo from allocating
 * an `InstancedMesh` with a billion instances.
 */
export const MAX_VERDANT_LOAD: VerdantLoadConfig = {
  trees: 1_200,
  leaves: 600_000,
  ferns: 450_000,
  mushrooms: 3_000,
  rocks: 600,
  flowers: 8_000,
  birds: 300,
  insects: 400,
  fireflies: 60_000,
  shafts: 64,
  fallingLeaves: 3_000,
};

/**
 * The ladder.
 *
 * Strictly increasing in every population, so the benchmark's "biggest cost
 * against the baseline" line is a statement about density rather than about a
 * rung that quietly removed one system to make another look cheap. The first
 * rung is deliberately empty: it measures the fixed cost of the terrain, the
 * sky and the post-free pipeline, which is the number every other rung is a
 * delta against.
 */
export const VERDANT_RUNGS: ReadonlyArray<VerdantRung> = [
  {
    label: 'Bare floor',
    config: { trees: 0, leaves: 0, ferns: 0, mushrooms: 0, rocks: 0, flowers: 0, birds: 0, insects: 0, fireflies: 0, shafts: 0, fallingLeaves: 0 },
  },
  {
    label: 'Clearing',
    config: { trees: 60, leaves: 20_000, ferns: 24_000, mushrooms: 150, rocks: 40, flowers: 300, birds: 12, insects: 20, fireflies: 2_000, shafts: 6, fallingLeaves: 150 },
  },
  {
    label: 'Grove',
    config: { trees: 180, leaves: 70_000, ferns: 72_000, mushrooms: 450, rocks: 100, flowers: 900, birds: 40, insects: 50, fireflies: 8_000, shafts: 12, fallingLeaves: 500 },
  },
  {
    label: 'Old growth',
    config: DEFAULT_VERDANT_LOAD,
    shipped: true,
  },
  {
    label: 'Deep wood',
    config: { trees: 560, leaves: 300_000, ferns: 240_000, mushrooms: 1_400, rocks: 320, flowers: 4_500, birds: 160, insects: 200, fireflies: 30_000, shafts: 34, fallingLeaves: 1_600 },
  },
  {
    label: 'Verdant hollow',
    config: { trees: 900, leaves: 480_000, ferns: 330_000, mushrooms: 2_200, rocks: 520, flowers: 7_000, birds: 240, insects: 320, fireflies: 45_000, shafts: 48, fallingLeaves: 2_200 },
  },
];

/** Index of the shipped rung, resolved rather than hard-coded. */
export const DEFAULT_VERDANT_RUNG_INDEX = VERDANT_RUNGS.findIndex((rung) => rung.shipped === true);

function whole(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(max, Math.floor(value)));
}

/**
 * Clamp any partial input into a usable load.
 *
 * A rung is authored data, but the HUD, a URL parameter or a test can supply a
 * partial one. A silent `undefined` reaching a buffer length would be the
 * black-hole classifier wearing a benchmark's clothes, so every field is
 * normalised at the one boundary the world reads.
 */
export function clampVerdantLoad(input: Partial<VerdantLoadConfig> | null | undefined): VerdantLoadConfig {
  const source = input ?? {};
  return {
    trees: whole(source.trees, MAX_VERDANT_LOAD.trees),
    leaves: whole(source.leaves, MAX_VERDANT_LOAD.leaves),
    ferns: whole(source.ferns, MAX_VERDANT_LOAD.ferns),
    mushrooms: whole(source.mushrooms, MAX_VERDANT_LOAD.mushrooms),
    rocks: whole(source.rocks, MAX_VERDANT_LOAD.rocks),
    flowers: whole(source.flowers, MAX_VERDANT_LOAD.flowers),
    birds: whole(source.birds, MAX_VERDANT_LOAD.birds),
    insects: whole(source.insects, MAX_VERDANT_LOAD.insects),
    fireflies: whole(source.fireflies, MAX_VERDANT_LOAD.fireflies),
    shafts: whole(source.shafts, MAX_VERDANT_LOAD.shafts),
    fallingLeaves: whole(source.fallingLeaves, MAX_VERDANT_LOAD.fallingLeaves),
  };
}

/** Every population member: leaves, ferns, trunks, mushrooms and fireflies. */
export function verdantInstanceCount(config: VerdantLoadConfig): number {
  // Trees are a trunk + four buttress roots + one contact shadow; mushrooms are
  // a stem + a cap + a glow point; rocks are a boulder + a contact shadow.
  return config.leaves + config.ferns + config.fallingLeaves + config.mushrooms * 3
    + config.trees * 6 + config.rocks * 2 + config.flowers + config.birds + config.insects
    + config.fireflies + VERDANT_FLOATING_ROCK_COUNT + 10; // + the ten wisps
}

/**
 * Triangle estimate for the HUD and the sweep's log line.
 *
 * An estimate, not a measurement: the HUD's authoritative triangle count comes
 * from `renderer.info`. This exists so a rung can be described before it is
 * built, which is what lets the ladder print its plan up front.
 */
export function estimateVerdantTriangles(config: VerdantLoadConfig): number {
  const leafTriangles = config.leaves * 16;
  const fernTriangles = config.ferns * 10;
  const trunkTriangles = config.trees * 28;
  const mushroomTriangles = config.mushrooms * 84;
  const rockTriangles = config.rocks * 20;
  const flowerTriangles = config.flowers * 4;
  const birdTriangles = config.birds * 2;
  const insectTriangles = config.insects * 2;
  const fallingTriangles = config.fallingLeaves * 16;
  const shaftTriangles = config.shafts * 16;
  return leafTriangles + fernTriangles + trunkTriangles + mushroomTriangles + rockTriangles
    + flowerTriangles + birdTriangles + insectTriangles + fallingTriangles + shaftTriangles;
}

/** Thousands-and-millions formatting, shared by the HUD and the sweep. */
export function formatVerdantCount(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

/** How a rung describes itself in the per-rung log line and the HUD. */
export function describeVerdantRung(config: VerdantLoadConfig): string {
  return `${config.trees} trees · ${formatVerdantCount(config.leaves)} leaves · ` +
    `${formatVerdantCount(config.ferns)} ferns · ${config.rocks} rocks · ${config.flowers} flowers · ` +
    `${config.birds} birds · ${config.insects} insects · ${config.shafts} shafts`;
}

/**
 * The palette.
 *
 * One owner for every colour the world and the HUD agree on. The HUD uses these
 * as CSS hex strings; the world uses them as `THREE.Color` hexes. A colour
 * written twice is a colour that drifts.
 */
export const VERDANT_PALETTE = {
  /** Fog and the horizon. Deep, green-black, and dense enough to hide the edge. */
  fog: 0x0a1f1a,
  /** Sky seen through the canopy: warm light above, dark green at the horizon. */
  skyTop: 0xd8ecc0,
  skyBottom: 0x0a1a12,
  /** Ambient bounce. Green, because every surface is surrounded by leaves. */
  ambient: 0x4f8a6a,
  /** The sun, low and warm, filtered through the canopy. */
  sun: 0xffe6b0,
  /** Forest floor. */
  moss: 0x2f5a2a,
  soil: 0x2a2118,
  /** Leaf cards. Dark base to a sunlit tip. */
  leafBase: 0x1c4a24,
  leafTip: 0xa8d95a,
  /** Ferns. */
  fernBase: 0x1f5a2a,
  fernTip: 0x7fcf4a,
  /** Bark. */
  bark: 0x6b5a44,
  /** Mushroom stems and caps. */
  mushroomStem: 0xd8cfae,
  mushroomCap: 0x66e0ff,
  mushroomEmissive: 0x1a6f8a,
  /** Light shafts. */
  shaft: 0xffe6b0,
  /** Fireflies. */
  firefly: 0xd8ff8a,
  /** Falling leaves. */
  fallingLeaf: 0x8fbf4a,
} as const;

/** CSS hex for the HUD, derived from the same palette. */
export function cssHex(value: number): string {
  return `#${value.toString(16).padStart(6, '0')}`;
}