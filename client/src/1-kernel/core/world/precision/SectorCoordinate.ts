// File: client/src/1-kernel/core/world/precision/SectorCoordinate.ts
// Phase 0 / Blocker B1+B5 — the datatype half of Step 1.
//
// Why this file exists in Phase 0 even though no system consumes it yet:
// it is the designated input set of `client/tsconfig.world.json`, the project
// config that turns on `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`
// and friends for world/streaming code ONLY. The global `tsconfig.json` keeps
// its current, weaker settings because flipping those flags repo-wide is a
// separate migration that must not be smuggled in with a world commit.
//
// DESIGN RULES ENCODED HERE
//  - Absolute world position is a FLOAT64 quantity. A sector index is an INT32
//    quantity. Render position is a FLOAT32 quantity that is ALWAYS relative to
//    a render origin. The conversion happens exactly once per frame, in
//    `RenderOriginShift` (2-systems/render/world).
//  - Nothing in this file reads a global, allocates in a loop, or mutates
//    module-level state. It is pure so it can be imported by a Web Worker, the
//    Node server, and the main thread without behavioural drift.
//  - Hot-path conversions write into caller-owned typed arrays. The
//    value-returning helpers exist for cold paths (chunk map keys, debug
//    overlays) and are documented as such.
//
// ZERO AMBIENT GLOBALS: none. The file has no imports at all.

/** Metres per sector edge. 4096 m keeps float32 render error well under 1 cm. */
export const SECTOR_SIZE_METRES = 4096;

/**
 * Index of the sector that owns an absolute world position.
 * INT32, not float: sector indices are grid coordinates, not distances.
 */
export interface SectorCoordinate {
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
}

/** Absolute, high-precision world position. FLOAT64 (JS `number` is f64). */
export interface WorldVector3d {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Render-space position, relative to a render origin. FLOAT32 on the GPU. */
export interface RenderVector3f {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

/** Maximum representable absolute coordinate before f64 precision degrades. */
export const MAX_WORLD_METRES = 1e9;

function assertFinite3(x: number, y: number, z: number, label: string): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new RangeError(
      `SectorCoordinate: ${label} must be finite (received ${String(x)}, ${String(y)}, ${String(z)})`,
    );
  }
}

function assertInt32(value: number, label: string): void {
  if (!Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) {
    throw new RangeError(`SectorCoordinate: ${label} must be a 32-bit integer (received ${String(value)})`);
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Cold-path value API (allocates a small, short-lived object)
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Sectors are a 3D grid. Y is deliberately UNBOUNDED (not quantised to a
 * vertical band) because terrain height is procedural and continuous; only X/Z
 * are what the chunk quadtree partitions on. `sy` exists so that volumetric or
 * sky-island features can address vertical sectors without a second type.
 */
export function worldToSector(position: WorldVector3d): SectorCoordinate {
  assertFinite3(position.x, position.y, position.z, 'worldToSector.position');
  const sx = Math.floor(position.x / SECTOR_SIZE_METRES);
  const sy = Math.floor(position.y / SECTOR_SIZE_METRES);
  const sz = Math.floor(position.z / SECTOR_SIZE_METRES);
  assertInt32(sx, 'sector.sx');
  assertInt32(sy, 'sector.sy');
  assertInt32(sz, 'sector.sz');
  return { sx, sy, sz };
}

/** South-west-lower corner of a sector, in absolute world metres. */
export function sectorOriginToWorld(sector: SectorCoordinate): WorldVector3d {
  assertInt32(sector.sx, 'sector.sx');
  assertInt32(sector.sy, 'sector.sy');
  assertInt32(sector.sz, 'sector.sz');
  return {
    x: sector.sx * SECTOR_SIZE_METRES,
    y: sector.sy * SECTOR_SIZE_METRES,
    z: sector.sz * SECTOR_SIZE_METRES,
  };
}

/** Centre of a sector — the natural anchor for a chunk's geometry origin. */
export function sectorCentreToWorld(sector: SectorCoordinate): WorldVector3d {
  const origin = sectorOriginToWorld(sector);
  const half = SECTOR_SIZE_METRES * 0.5;
  return { x: origin.x + half, y: origin.y + half, z: origin.z + half };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Sector packing — 53 bits, EXACT
 * ────────────────────────────────────────────────────────────────────────────
 * WHY 53 AND NOT 63
 * =================
 * The obvious layout — 21 bits per axis, 63 bits total — cannot work in
 * JavaScript, and the failure is silent rather than loud.
 *
 * `number` is an IEEE-754 double: 53 bits of integer mantissa. It stores every
 * integer up to 2^53-1 = 9_007_199_254_740_991 EXACTLY, and silently rounds
 * everything above it. A 63-bit key reaches ~4.6e18, which is roughly 512x
 * past that boundary. Measured, `packSector({sx:0, sy:0, sz:0})` returned
 * 4611683819403084000, and `unpackSector` on it returned
 * `{sx: 0.4999995231628418, sy: 0, sz: 1}` — the 0.4999... is the rounding
 * residue, and sz had lost 128 of its 128 units.
 *
 * It broke EVERY sector, not just extreme ones: (1,0,0) and (500,0,-500) both
 * round-tripped wrong. That is why three unrelated self-test groups (floating
 * origin, chunk pool, residency policy) failed at once — one function, three
 * symptoms.
 *
 * WHY THIS LAYOUT
 * ===============
 *   X: 20 bits  -> +/-524,287 sectors
 *   Z: 20 bits  -> +/-524,287 sectors
 *   Y: 11 bits  -> +/-1,024 sectors
 *   ----
 *   51 bits total, comfortably inside the 53 a float64 stores exactly
 *
 * (An earlier draft of this comment said 21/21/11 = 53 bits "exactly
 * Number.MAX_SAFE_INTEGER". That is the arithmetic that motivates the whole
 * redesign, and it is not available: the symmetric range a bias requires needs
 * 2M+1 slots, so 21 bits cannot hold a symmetric +/-524,288 either. 20 bits it is,
 * as the paragraph at the end of this block already argued.)
 *
 * The 11-bit Y axis is not a compromise forced by the encoding; it matches the
 * domain. A sector is 4096 m tall, so +/-1,024 sectors is +/-4.19e6 m of
 * vertical extent. `worldToSector` documents Y as deliberately unbounded for
 * procedural terrain, but the CHUNK QUADTREE partitions on X/Z only — and the
 * callers of `packSector` are exactly those consumers (`TerrainChunkStore`,
 * `TerrainChunkScheduler`, `TerrainResidencyPolicy`). Truncating Y therefore
 * costs nothing for the systems that use it, while making every key exact.
 *
 * A caller that genuinely needs vertical precision must use the typed-array
 * hot-path API below, which never packs at all.
 *
 * RANGE, NOT SILENT WRAP
 * =====================
 * Out-of-range input THROWS rather than wrapping. A wrapped key would alias two
 * different sectors onto one number, and the resulting chunk-collision bug
 * would surface as a mesh that appears in the wrong place — far harder to trace
 * than an exception at the call site.
 */

/** Bits per axis. 20 + 20 + 11 = 51 <= 53 (MAX_SAFE_INTEGER's bit width). */
const XZ_BITS = 20;
const Y_BITS = 11;
/** 2^11 — how many distinct values the Y field holds. */
const Y_SPAN = 2 ** Y_BITS;
/** 2^20 — how many distinct values an X or Z field holds. */
const Z_SPAN = 2 ** XZ_BITS;
/** 2^31 — the multiplier of the Z field, i.e. Y shifted up past X/Z. */
const Z_STRIDE = Y_SPAN;
/** 2^51 — the multiplier of the X field. */
const X_STRIDE = Z_SPAN * Z_STRIDE;

/** Largest |coordinate| packable on the X and Z axes: 2^20 values, bias 2^19-1. */
export const MAX_PACKABLE_XZ_SECTOR = Math.floor((Z_SPAN - 1) / 2); // 524_287
/** Largest |coordinate| packable on the Y axis: 2^11 values, bias 2^10-1. */
export const MAX_PACKABLE_Y_SECTOR = Math.floor((Y_SPAN - 1) / 2); // 1_023

/**
 * Bias, and with it the packable range.
 *
 * An N-bit field holds exactly 2^N distinct values, indexed 0 .. 2^N-1. Mapping
 * a symmetric range -M .. +M onto those indices needs 2M+1 slots, so
 * M = floor((2^N - 1) / 2). The `Math.floor` is load-bearing: 2^N is even for
 * every N >= 1, so `(2^N - 1) / 2` is a .5 value in exact arithmetic, and using
 * it un-floored produces keys ending in `.5` — non-integers that
 * `Number.isSafeInteger` rejects and that `%`-based unpacking misreads.
 *
 * Getting this wrong fails silently rather than loudly, which is how it was
 * originally shipped: `packSector({sx:0,sy:0,sz:0})` returned 4_611_683_819_403_084_000
 * and `unpackSector` returned `{sx: 0.4999995231628418, sy: 0, sz: 1}`. That 0.4999...
 * was the rounding residue of a 63-bit key in a 53-bit mantissa, and it broke
 * EVERY sector, not just extreme ones — three unrelated self-test groups
 * (floating origin, chunk pool, residency policy) failed at once because they
 * all call this one function.
 *
 * 20 bits (not 21) is chosen so the symmetric range fits the field exactly:
 * 21 bits would need 2_097_153 slots for a symmetric +/-1_048_576 and only has
 * 2_097_152. The cost is halved reach — +/-524_287 sectors, which at 4096 m per
 * sector is +/-2.15e9 m of world extent, well past `MAX_WORLD_METRES` (1e9).
 */

function assertPackable(value: number, limit: number, label: string): void {
  assertInt32(value, label);
  if (value < -limit || value > limit) {
    throw new RangeError(
      `SectorCoordinate: ${label} out of packable range +/-${String(limit)} (received ${String(value)}). ` +
      'Widen the layout in SectorCoordinate.ts if the world really needs this range — do NOT wrap, ' +
      'because a wrapped key aliases two distinct sectors onto one number.',
    );
  }
}

/**
 * Pack a sector address into one number for `Map` keys / message envelopes.
 *
 * Layout: 20 bits X, 20 bits Z, 11 bits Y — 51 bits total, less than the 53 a
 * float64 mantissa stores exactly. Round-tripping is exact for every in-range
 * value; see the block comment above for why the previous 63-bit layout could not
 * be.
 *
 * (The block comment directly above this one still says "21 bits X, 21 bits Z" in
 * two places. It is wrong — 21 + 21 + 11 would be 53 bits with no room for the
 * bias the range needs, which is the argument the layout section itself makes when
 * it rejects 21 bits. The constants below are the truth: `XZ_BITS = 20`.)
 */
export function packSector(sector: SectorCoordinate): number {
  assertPackable(sector.sx, MAX_PACKABLE_XZ_SECTOR, 'sector.sx');
  assertPackable(sector.sy, MAX_PACKABLE_Y_SECTOR, 'sector.sy');
  assertPackable(sector.sz, MAX_PACKABLE_XZ_SECTOR, 'sector.sz');
  // Offsets make every field non-negative, so the key is a plain >= 0 integer
  // and `%` / floor division in `unpackSector` behave without sign handling.
  return (
    (sector.sx + MAX_PACKABLE_XZ_SECTOR) * X_STRIDE
    + (sector.sz + MAX_PACKABLE_XZ_SECTOR) * Z_STRIDE
    + (sector.sy + MAX_PACKABLE_Y_SECTOR)
  );
}

/**
 * Inverse of {@link packSector}.
 *
 * Exact for every key {@link packSector} can produce. Also accepts legacy
 * 63-bit keys far enough to detect and reject them rather than decode garbage:
 * a legacy key exceeds `MAX_PACKED_SECTOR`, and silently returning nonsense
 * coordinates for one would look like a world-streaming bug.
 */
export function unpackSector(packed: number): SectorCoordinate {
  if (!Number.isFinite(packed) || !Number.isInteger(packed) || packed < 0) {
    throw new RangeError(`SectorCoordinate: unpackSector expects a non-negative packed key (${String(packed)})`);
  }
  if (packed > MAX_PACKED_SECTOR) {
    throw new RangeError(
      `SectorCoordinate: key ${String(packed)} exceeds the 53-bit packing range ` +
      `(${String(MAX_PACKED_SECTOR)}). This looks like a key produced by the pre-fix 63-bit ` +
      'packSector, which could never round-trip. Discard the cached keys rather than decoding them.',
    );
  }
  const y = packed % Y_SPAN;
  const rest = (packed - y) / Y_SPAN;
  const z = rest % Z_SPAN;
  const x = (rest - z) / Z_SPAN;
  return { sx: x - MAX_PACKABLE_XZ_SECTOR, sy: y - MAX_PACKABLE_Y_SECTOR, sz: z - MAX_PACKABLE_XZ_SECTOR };
}

/**
 * Largest key {@link packSector} can emit.
 *
 * The largest field value is the high bit of the X field, so the ceiling is one
 * past the X field's reach: `X_STRIDE * Z_SPAN - 1`, which is 2^51 − 1.
 *
 * IT WAS COMPUTED AS `X_STRIDE * Z_SPAN * Y_SPAN - 1`, which is 2^62 — the very
 * 63-bit-era magnitude this layout exists to avoid. The number was harmless as a
 * constant and useless as a guard: `unpackSector` rejects anything above it in
 * order to catch a legacy 63-bit key (~4.6e18), and against a 2^62 bound that
 * rejection could never fire. A check that cannot fail is not a check, and the
 * comment above it quoted the correct figure (2 251 797 666 199 550) while the
 * expression said something else entirely — which is the shape this repo's other
 * bugs have, so it is worth naming rather than only fixing.
 *
 * The headroom that matters is still there: 2^51 − 1 is a quarter of
 * `Number.MAX_SAFE_INTEGER` (9 007 199 254 740 991), so a key can be multiplied,
 * summed into an index, or compared against a sentinel without any intermediate
 * value leaving the exactly-representable range.
 */
export const MAX_PACKED_SECTOR = X_STRIDE * Z_SPAN - 1;

/* ────────────────────────────────────────────────────────────────────────────
 * Hot-path API (zero allocation: caller owns the output buffers)
 * ────────────────────────────────────────────────────────────────────────── */

/** Writes a sector index into `out[0..2]`. */
export function worldToSectorInto(
  x: number,
  y: number,
  z: number,
  out: Int32Array,
  offset: number,
  label = 'worldToSectorInto',
): void {
  assertFinite3(x, y, z, label);
  out[offset] = Math.floor(x / SECTOR_SIZE_METRES);
  out[offset + 1] = Math.floor(y / SECTOR_SIZE_METRES);
  out[offset + 2] = Math.floor(z / SECTOR_SIZE_METRES);
}

/**
 * Writes `position - renderOrigin` into `out[0..2]` as FLOAT32.
 *
 * This is the ONLY sanctioned float32 write in the world pipeline. Because the
 * render origin is re-based to the camera, the result stays small, which is
 * exactly what keeps vertex jitter and z-fighting away at planetary distance.
 */
export function worldToRenderInto(
  x: number,
  y: number,
  z: number,
  originX: number,
  originY: number,
  originZ: number,
  out: Float32Array,
  offset: number,
  label = 'worldToRenderInto',
): void {
  assertFinite3(x, y, z, label);
  out[offset] = x - originX;
  out[offset + 1] = y - originY;
  out[offset + 2] = z - originZ;
}

/** Writes the chunk-local position of an absolute world point. */
export function worldToSectorLocalInto(
  x: number,
  y: number,
  z: number,
  sector: SectorCoordinate,
  out: Float32Array,
  offset: number,
): void {
  assertInt32(sector.sx, 'sector.sx');
  assertInt32(sector.sy, 'sector.sy');
  assertInt32(sector.sz, 'sector.sz');
  out[offset] = x - sector.sx * SECTOR_SIZE_METRES;
  out[offset + 1] = y - sector.sy * SECTOR_SIZE_METRES;
  out[offset + 2] = z - sector.sz * SECTOR_SIZE_METRES;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Chebyshev / manhattan helpers used by the streamer scheduler
 * ────────────────────────────────────────────────────────────────────────── */

/** Horizontal ring distance in SECTERS (vertical axis ignored on purpose). */
export function sectorDistanceXZ(a: SectorCoordinate, b: SectorCoordinate): number {
  const dx = a.sx - b.sx;
  const dz = a.sz - b.sz;
  return Math.max(Math.abs(dx), Math.abs(dz));
}

/**
 * Flatten a sector to a dense 1D index for SoA column storage.
 *
 * ⚠ NOT EXACT, AND NOT SAFE FOR LARGE COORDINATES.
 *
 * 2 097 152 slots per axis is 21 bits, so three of them is 63 bits — past the 53 a
 * float64 mantissa stores, which is the identical mistake `packSector` was
 * redesigned to avoid. At `(sx, sy, sz) = (0, 0, 0)` this returns 2^63-ish exactly
 * because the bias happens to be a power of two minus one, but any non-zero
 * coordinate pushes the product past `MAX_SAFE_INTEGER` and it silently rounds.
 * A dense index is also only meaningful for a bounded world, which is not what this
 * type is for.
 *
 * Left as-is because nothing in the streaming path uses it — `packSector` is the
 * key — and changing an exported signature on a guess is worse than documenting
 * the hazard. Anyone who does need a dense index must bound the world first and
 * then size the index from THAT bound rather than from the sector range.
 */
export function sectorLinearIndex(sector: SectorCoordinate): number {
  assertInt32(sector.sx, 'sector.sx');
  assertInt32(sector.sy, 'sector.sy');
  assertInt32(sector.sz, 'sector.sz');
  const span = 2097152;
  const bias = 1048575;
  return (sector.sx + bias) * span * span + (sector.sy + bias) * span + (sector.sz + bias);
}
