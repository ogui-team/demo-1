/**
 * The authored relief, and the rule that keeps a landmark on the ground.
 *
 * TWO BUGS, SAME SHAPE
 * --------------------
 * Both were reported as a picture â€” "the cloister and the ossuary float in the
 * sky a little" â€” and both came from a vertical datum that was not the terrain:
 *
 *   1. `pushNecropolis` placed its twelve niches at `y: nicheHeight`, the
 *      literal 45 m, as the box's CENTRE. Every niche floor therefore stood
 *      22.5 m in the air, on both sides of the wire, because the client builder
 *      draws the very boxes this table declares.
 *   2. `pushFortress` placed every wall, tower and gate at a bare literal
 *      (`wallHeight * 0.5` = 4 m) â€” the world ORIGIN's height. `groundAt` is
 *      analytic noise around zero, so whether the fortress stood on its ground
 *      or hung off it depended on where the noise happened to put the surface.
 *
 * Neither could be caught by a "does it look right" test, so this file states
 * the invariant instead: **a structure's base is the terrain under it, minus
 * the sink it was authored with.** Nothing floats. Nothing buries itself past
 * its own foundation.
 *
 * The second half pins the RELIEF pass. Probed at seventeen landmark sites
 * before that pass existed, the natural lowland terrain spanned
 * [-0.50, +3.00] m: the two base fbm octaves are centred on zero while the sea
 * sits at -1.6, and the dry-floor guard compressed the entire lower half back
 * into a 3 m band. Every hill on the map came from one of the four regional
 * bands and the 10 km in between was a slab â€” which is precisely why a
 * monument standing on it looked like it was hovering.
 */

import { describe, expect, it } from 'vitest';
import {
  LANDMARK_SITES,
  type LandmarkSite,
} from '../../packages/shared-contracts/src/world/aurelia-landmarks';
import { buildLandmarkBoxes } from '../../packages/shared-contracts/src/world/aurelia-structures';
import {
  AURELIA_LANDFORMS,
  AURELIA_RIVERS,
  AURELIA_TERRAIN_CONFIG,
  AURELIA_SEA_LEVEL,
  FLAT_ZONE_CITADEL,
  FLAT_ZONE_CITADEL_TOWN,
  getAureliaSurfaceHeight,
  getDeterministicSurfaceHeight,
  getDeterministicForestDensityAtAurelia,
  type TerrainFormulaConfig,
} from '../../packages/shared-contracts/src/spatial/aurelia-terrain';

const BOXES = buildLandmarkBoxes();

/**
 * The same map with the relief pass removed, so a form's own contribution is
 * measurable. The RIVERS are left in, so the landform tests are unaffected by
 * the channel carve.
 */
const BARE_CONFIG = { ...AURELIA_TERRAIN_CONFIG, landforms: [] };
/** The same map with the river channels removed, so the carve is measurable. */
const NO_RIVERS_CONFIG = { ...AURELIA_TERRAIN_CONFIG, rivers: [] };

/** How far above the lowest ground under its footprint a box may stand. */
const MAX_FLOAT = 1.0;
/** How deep a box may sink â€” the largest authored sink is the monastery's 3 m. */
const MAX_SINK = 4.0;

/**
 * Lowest ground under a footprint, on the same 7Ã—7 grid the structures table
 * samples with (`lowestGroundUnder`). Restated rather than imported because the
 * point is to check the ARITHMETIC, and importing the helper under test would
 * make a wrong sample agree with itself.
 */
function lowestGroundUnder(x: number, z: number, halfWidth: number, halfDepth: number): number {
  const samples = 3;
  let lowest = Number.POSITIVE_INFINITY;
  for (let ix = -samples; ix <= samples; ix += 1) {
    for (let iz = -samples; iz <= samples; iz += 1) {
      lowest = Math.min(lowest, getAureliaSurfaceHeight(x + (ix / samples) * halfWidth, z + (iz / samples) * halfDepth));
    }
  }
  return lowest;
}

/**
 * The boxes authored to STAND ON the ground, by landmark kind.
 *
 * Everything else in the table is stacked geometry â€” the monastery's upper
 * tiers, stairs and summit buildings sit on the tier below by design, and the
 * necropolis chamber is deliberately half-buried (45 m of crypt under a 45 m
 * silhouette). Those are recorded here so the exclusion is visible rather than
 * implied: a new landmark kind whose boxes are missing from this map would
 * silently stop being checked.
 */
function groundStandingBoxIds(site: LandmarkSite): (id: string) => boolean {
  switch (site.kind) {
    case 'windmill':
      return (id) => id.endsWith('_tower');
    case 'mountain-monastery':
      // Only the shrine stands on the ground. The tiers are the rock itself and
      // are seated on the HIGHEST ground under a 150 m base (see
      // highestGroundUnder), so tier1's base is legitimately far above the
      // lowest sample under its own footprint -- that is what makes the
      // silhouette stand clear of the mountainside.
      // Only the shrine stands on the ground. The tiers are the rock itself and
      // are seated on the HIGHEST ground under a 150 m base (see
      // highestGroundUnder), so tier1's base is legitimately far above the
      // lowest sample under its own footprint -- that is what makes the
      // silhouette stand clear of the mountainside.
      return (id) => id.endsWith('_shrine');
    case 'necropolis':
      // Only the niches are checked. The chamber is deliberately half-buried
      // (45 m of crypt under a 45 m silhouette, by design), and the entrance hall
      // is a 90 m slab spanning an authored ridge -- seated on the lowest sample
      // under its own footprint it was buried 6 m under the hill it was authored
      // on, and seated on its own centre's ground it has daylight under its ends.
      // There is no single level for a slab that wide, so it is authored at its
      // centre and excluded here.
      return (id) => id.includes('_niche');
    case 'stone-circle':
      // Every stone and kerb block is groundedBox, so all of them stand on
      // the ground under them.
      return () => true;
    case 'fortress':
      // Only `_tower_<corner>_0` stands on the ground; tiers 1+ stack on the
      // tier below, and `_gate_h` is the lintel over the opening. Both are the
      // fortress's own stacked geometry, exactly like the monastery's.
      return (id) => !/_tower_[wnes]{2}_[1-9]$/.test(id) && !id.endsWith('_gate_h');
    case 'temple':
      // The pillars and tier 1 stand on the ground. Tiers 2+ stack on the tier
      // below, and the altar sits on the summit — both are the temple's own
      // stacked geometry, exactly like the monastery's.
      return (id) => id.includes('_pillar') || id.endsWith('_tier1');
    default:
      throw new Error(`unknown landmark kind: ${(site as LandmarkSite).kind}`);
  }
}

/**
 * The footprint the structures table samples its datum from, in half-extents.
 *
 * `lowestGroundUnder` takes HALF-extents, so a radius-45 necropolis models its
 * foundation over Â±90 m. Restated per kind because it is the authorial datum:
 * a foundation is sunk to the LOWEST ground under the site's whole footprint so
 * that it rests on solid ground on a slope instead of hovering over its low
 * corner â€” which is why "deeper than the site's lowest" is the failure mode and
 * "shallower" is not.
 */
function siteFootprintHalf(site: LandmarkSite): number {
  switch (site.kind) {
    case 'windmill':
      return site.params.towerWidth * 0.5;
    case 'mountain-monastery':
      return site.params.baseSpan * 0.5;
    case 'necropolis':
      return site.params.radius * 2;
    case 'stone-circle':
      return site.params.kerbRadius;
    case 'fortress':
      return site.params.wallSpan * 0.5;
    case 'temple':
      return site.params.baseSpan * 0.5;
    default:
      throw new Error(`unknown landmark kind: ${(site as LandmarkSite).kind}`);
  }
}

describe('landmarks stand on the terrain', () => {
  it('grounds every base box on the ground under it, with no float and no oversink', () => {
    // The regression for both floats. The two directions are measured against
    // different things on purpose:
    //
    //   FLOAT is measured against the box's OWN footprint, because that is the
    //   ground the player sees under it, and it is what the reported bug was â€”
    //   a structure hanging above its own floor.
    //
    //   SINK is measured against the SITE's datum, because sinking to the
    //   site's lowest point is the authored behaviour (see `lowestGroundUnder`)
    //   and a box may legitimately sit well above its own local ground when the
    //   site is a hillside.
    for (const site of LANDMARK_SITES) {
      const isGroundStanding = groundStandingBoxIds(site);
      const boxes = BOXES.filter((entry) => entry.id.startsWith(`${site.id}_`) && isGroundStanding(entry.id));
      expect(boxes.length, `${site.id} has no ground-standing boxes to check`).toBeGreaterThan(0);

      const siteHalf = siteFootprintHalf(site);
      const siteLowest = lowestGroundUnder(site.x, site.z, siteHalf, siteHalf);

      for (const entry of boxes) {
        const bottom = entry.position.y - entry.halfExtents.y;
        const ownGround = lowestGroundUnder(entry.position.x, entry.position.z, entry.halfExtents.x, entry.halfExtents.z);
        const float = bottom - ownGround;
        expect(
          float,
          `${entry.id} floats ${float.toFixed(2)} m above its own ground (y=${bottom.toFixed(2)}, ground=${ownGround.toFixed(2)})`,
        ).toBeLessThanOrEqual(MAX_FLOAT);
        const sink = bottom - siteLowest;
        expect(
          sink,
          `${entry.id} sinks ${(-sink).toFixed(2)} m below its site's lowest ground (${siteLowest.toFixed(2)}) â€” deeper than any authored foundation`,
        ).toBeGreaterThanOrEqual(-MAX_SINK);
      }
    }
  });

  it('keeps the fortress datum derived from the terrain, not from the origin', () => {
    // The specific second bug. `nelken-festung_wall_n` was centred at
    // `wallHeight * 0.5` â€” 4 m, the world origin's height â€” so the walls stood
    // or hung depending on the noise under them. The nelken-ridge landform now
    // raises that ground to about 20 m, which makes an absolute datum fail
    // loudly instead of accidentally-looking-right on flat ground.
    const walls = BOXES.filter((entry) => entry.id.startsWith('nelken-festung_wall_'));
    expect(walls.length).toBe(4);
    for (const wall of walls) {
      const bottom = wall.position.y - wall.halfExtents.y;
      const ground = lowestGroundUnder(wall.position.x, wall.position.z, wall.halfExtents.x, wall.halfExtents.z);
      expect(Math.abs(bottom - ground), `${wall.id} is not seated on its ground`).toBeLessThan(MAX_SINK);
    }
  });

  it('grounds every ossuary niche instead of parking it 22 m in the air', () => {
    // The specific first bug: `y: nicheHeight` as a CENTRE put the floor at
    // 22.5 m. Twelve pillars on nothing.
    for (const site of LANDMARK_SITES) {
      if (site.kind !== 'necropolis') continue;
      const niches = BOXES.filter((entry) => entry.id.startsWith(`${site.id}_niche`));
      expect(niches.length).toBe(12);
      for (const niche of niches) {
        const bottom = niche.position.y - niche.halfExtents.y;
        const ground = lowestGroundUnder(niche.position.x, niche.position.z, niche.halfExtents.x, niche.halfExtents.z);
        expect(Math.abs(bottom - ground), `${niche.id} is not seated on its ground`).toBeLessThan(MAX_SINK);
      }
    }
  });
  it('keeps every settlement rim walkable', () => {
    // A pad's height is absolute while the terrain around it moves, so a short
    // feather is a BERM: at the authored values five of the ten pads stood at
    // 16-22% at the rim (saltgate 22%, greenford 18%, riverwatch 17%) â€” a wall
    // around a village, with the player climbing it to reach the smith.
    //
    // Sampled just past the pad's own outer edge, the steepest part of the blend,
    // and asserted as a slope rather than a height so the number survives the
    // relief being retuned.
    for (const zone of AURELIA_TERRAIN_CONFIG.flatZones) {
      const rim = getAureliaSurfaceHeight(zone.x + zone.radius + zone.feather + 20, zone.z);
      const rise = rim - zone.height;
      const slope = Math.abs(rise / zone.feather);
      expect(
        slope,
        `pad at (${zone.x}, ${zone.z}) rises ${rise.toFixed(1)} m over a ${zone.feather} m feather â€” a ${(slope * 100).toFixed(0)}% slope`,
      ).toBeLessThanOrEqual(0.13);
    }
  });
});

describe('the forest gradient', () => {
  /** Mean density over one band of the map, on a 100 m grid. */
  function meanDensity(x0: number, x1: number): number {
    let sum = 0;
    let samples = 0;
    for (let x = x0; x < x1; x += 100) {
      for (let z = -4900; z <= 4900; z += 100) {
        sum += getDeterministicForestDensityAtAurelia(x, z);
        samples += 1;
      }
    }
    return sum / samples;
  }

  it('keeps the Verdant Deep the densest band on the map', () => {
    // The art direction is an east-west gradient, and the density function is
    // what encodes it. `base = smoothstep(-0.45, 0.85, nx)` saturates at
    // x = +4250, so the far east must out-rank every other band or a later edit
    // has inverted the gradient.
    const bands = [
      meanDensity(-5000, -3000),
      meanDensity(-3000, -1000),
      meanDensity(-1000, 1000),
      meanDensity(1000, 3000),
      meanDensity(3000, 5000),
    ];
    for (let index = 1; index < bands.length; index += 1) {
      expect(bands[index], `band ${index} is not denser than the band west of it`).toBeGreaterThan(bands[index - 1]);
    }
    expect(bands[4]).toBeGreaterThan(0.9);
  });

  it('keeps the western sea-board open', () => {
    // The windmill brief: 'rotten wooden skeletons on the west coast'. An open
    // west is also what makes the Verdant Deep read as old growth by contrast.
    expect(meanDensity(-5000, -1000)).toBeLessThan(0.08);
  });

  it('gives the Crownlands copses rather than a lawn or a forest', () => {
    // The central band was treeless outright until the gradient moved west:
    // `base` started at x = +1500, so it sat entirely on the builder's 4% floor.
    // It now needs enough to be worth walking through and not enough to hide the
    // landmarks the map is populated with.
    const crownlands = meanDensity(-1000, 1000);
    expect(crownlands).toBeGreaterThan(0.15);
    expect(crownlands).toBeLessThan(0.5);
  });

  it('lands several thousand trees from the builder candidate budget', () => {
    // The builder scatters 20,000 candidates and keeps one when
    // `random() <= max(0.04, density * 0.8)`, so the expected yield is the mean
    // of that chance over the world — the number the player actually sees.
    let chance = 0;
    let samples = 0;
    for (let x = -4900; x <= 4900; x += 100) {
      for (let z = -4900; z <= 4900; z += 100) {
        const density = getDeterministicForestDensityAtAurelia(x, z);
        chance += Math.max(0.04, density * 0.8);
        samples += 1;
      }
    }
    const expected = 20000 * (chance / samples);
    expect(expected, `only ${Math.round(expected)} trees expected`).toBeGreaterThan(6000);
  });
});

describe('the river channel', () => {
  /** Every point on a river's centreline, sampled finely along the polyline. */
  function riverCentrelines(): { id: string; x: number; z: number; terrain: number; bare: number }[] {
    const out: { id: string; x: number; z: number; terrain: number; bare: number }[] = [];
    for (const river of AURELIA_RIVERS) {
      for (let step = 0; step < river.path.length - 1; step += 1) {
        const a = river.path[step];
        const b = river.path[step + 1];
        for (let t = 0; t < 1; t += 0.1) {
          const x = a.x + (b.x - a.x) * t;
          const z = a.z + (b.z - a.z) * t;
          out.push({
            id: river.id,
            x,
            z,
            terrain: getAureliaSurfaceHeight(x, z),
            bare: getDeterministicSurfaceHeight(x, z, NO_RIVERS_CONFIG),
          });
        }
      }
    }
    return out;
  }

  /**
   * True where a settlement pad owns the terrain. Inside the FEATHER as well as
   * the disc: the pad's weight is 1 at the radius and decays to 0 at
   * `radius + feather`, so a point just outside the disc is already almost fully
   * pad-owned and the channel is legitimately almost fully refilled there.
   */
  function insideSettlementPad(x: number, z: number): boolean {
    for (const zone of AURELIA_TERRAIN_CONFIG.flatZones) {
      if (Math.hypot(x - zone.x, z - zone.z) <= zone.radius + zone.feather) return true;
    }
    return false;
  }

  it('cuts a real channel along the watercourse', () => {
    // The reported symptom: the water is a ribbon at `groundAt + 0.3`, so it rode
    // over whatever relief the terrain showed â€” after the relief pass that meant
    // a 0.3 m sheet of water draped 20 m up a hillside. The channel is what makes
    // the river run through a valley instead of over the map.
    //
    // Two authored later passes legitimately refill parts of it, and neither is
    // out-shouted here: Emberfall's pad sits on the course (pads apply last), and
    // the corridor blend keeps only 64% of the local height inside a road, where
    // the Emberfall road follows the bank for its first stretch. So:
    //
    // Measured in the aggregate, because the honest depth varies along the
    // course and a per-point minimum would be tuning against the terrain rather
    // than testing the feature. The channel is the full 2.5 m wherever the
    // ground carries it, and is floor-limited where the ground is low â€” the
    // lowest reach rests on -0.65 m and the bed cannot cross the water plane, so
    // it gets 0.45 m there. What must hold everywhere is that the channel exists
    // and that it is real over most of the course.
    const points = riverCentrelines();
    const open = points.filter((point) => !insideSettlementPad(point.x, point.z));
    const cuts = open.map((point) => point.bare - point.terrain);
    const mean = cuts.reduce((sum, cut) => sum + cut, 0) / cuts.length;
    expect(Math.min(...cuts), 'the channel is fully refilled somewhere').toBeGreaterThan(0.4);
    expect(mean, `mean channel depth is ${mean.toFixed(2)} m`).toBeGreaterThan(1.5);
    const full = cuts.filter((cut) => cut > 2.0).length;
    expect(full / cuts.length, `only ${full} of ${cuts.length} open points are fully cut`).toBeGreaterThan(0.6);
  });

  it('keeps the river bed above the water plane', () => {
    // The channel is a cut, and the whole point of the dry floor is that no land
    // goes under the sea. `isDeterministicOcean` refuses a height below
    // `seaLevel - 0.15`, so the bed is floored at `seaLevel + 0.5`; this asserts
    // the margin survives, not the whole 0.65 m of it.
    for (const point of riverCentrelines()) {
      expect(point.terrain, `${point.id} bed is under water`).toBeGreaterThan(AURELIA_SEA_LEVEL + 0.4);
    }
  });

  it('leaves the banks above the bed, so the water has something to sit in', () => {
    // A cut with no raised bank is a trench. The bank is the terrain just
    // outside the channel width.
    for (const river of AURELIA_RIVERS) {
      const mid = river.path[Math.floor(river.path.length / 2)];
      const bed = getAureliaSurfaceHeight(mid.x, mid.z);
      const bank = getAureliaSurfaceHeight(mid.x, mid.z + river.width + 15);
      expect(bed, 'the bed is not below its bank').toBeLessThan(bank);
    }
  });

  it('stops the carve outside the channel width', () => {
    // Otherwise the whole map down-slopes toward the river. Stepped along the
    // centreline's NORMAL, not along Z: the course meanders, so a point 80 m
    // north of a waypoint can still be 19 m from the polyline.
    for (const river of AURELIA_RIVERS) {
      const step = Math.floor(river.path.length / 2);
      const a = river.path[step - 1];
      const b = river.path[step];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const length = Math.hypot(dx, dz) || 1;
      const nx = -dz / length;
      const nz = dx / length;
      const outside = river.width + 60;
      const px = b.x + nx * outside;
      const pz = b.z + nz * outside;
      expect(Math.abs(getAureliaSurfaceHeight(px, pz) - getDeterministicSurfaceHeight(px, pz, NO_RIVERS_CONFIG)))
        .toBeLessThan(0.001);
    }
  });
});

describe('the authored relief', () => {
  it('gives every landform a real rise over the ground it stands on', () => {
    // A row that adds nothing is a row somebody will trust. Measured against
    // the SAME coordinates with the relief pass removed, which is the form's own
    // contribution and nothing else â€” a ring sample would dilute it with the
    // base terrain's own 4 m of drift, and a hull would confuse a form with its
    // neighbour's.
    for (const form of AURELIA_LANDFORMS) {
      const withForm = getAureliaSurfaceHeight(form.x, form.z);
      const without = getDeterministicSurfaceHeight(form.x, form.z, BARE_CONFIG);
      const contribution = withForm - without;
      if (form.height > 0) {
        expect(
          contribution,
          `${form.id} adds only ${contribution.toFixed(2)} m of its authored ${form.height} m (summit ${withForm.toFixed(2)}, bare ${without.toFixed(2)})`,
        ).toBeGreaterThan(form.height * 0.5);
      } else {
        expect(
          contribution,
          `${form.id} subtracts only ${(-contribution).toFixed(2)} m of its authored ${form.height} m (floor ${withForm.toFixed(2)}, bare ${without.toFixed(2)})`,
        ).toBeLessThan(-2);
      }
    }
  });

  it('keeps every landmark clear of every other', () => {
    // Forms ADD, they never average, so two overlapping rows would double the
    // authored rise where they meet â€” an invisible seam in the heightfield that
    // neither row's own number explains. The clearance is measured outer edge to
    // outer edge, so a form may sit on another's flank; it may not reach inside.
    for (let i = 0; i < AURELIA_LANDFORMS.length; i += 1) {
      for (let j = i + 1; j < AURELIA_LANDFORMS.length; j += 1) {
        const a = AURELIA_LANDFORMS[i];
        const b = AURELIA_LANDFORMS[j];
        const gap = Math.hypot(a.x - b.x, a.z - b.z) - (a.radius + a.feather) - (b.radius + b.feather);
        expect(
          gap,
          `${a.id} and ${b.id} overlap by ${(-gap).toFixed(1)} m â€” their rises would stack`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it('keeps every summit out of every settlement pad', () => {
    // THE RULE THAT MAKES THE TABLE SAFE. A landform centred inside a flat
    // zone's radius is overridden by it (pad weight = 1), so the authored rise
    // is replaced by the pad's absolute height and the hill becomes a RING â€” a
    // cliff you cannot walk down, and a hollow you cannot walk out of.
    for (const form of AURELIA_LANDFORMS) {
      for (const zone of AURELIA_TERRAIN_CONFIG.flatZones) {
        const distance = Math.hypot(form.x - zone.x, form.z - zone.z);
        const clearance = distance - zone.radius - zone.feather;
        expect(
          clearance,
          `${form.id} at (${form.x}, ${form.z}) overlaps the ${zone.radius + zone.feather} m pad at (${zone.x}, ${zone.z}) â€” its summit will be flattened into a ring`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it('keeps every falloff long enough for the terrain mesh to draw', () => {
    // 512 segments over 10 km is one quad per 19.5 m. A shorter feather is a
    // two-quad spike the player walks through as a step and the road ribbon
    // draws as a crease.
    for (const form of AURELIA_LANDFORMS) {
      expect(form.feather, `${form.id} falloff is too short for the mesh`).toBeGreaterThanOrEqual(50);
      expect(form.radius, `${form.id} has no level summit`).toBeGreaterThan(0);
    }
  });

  it('leaves the citadel pad exactly where it was authored', () => {
    // The relief pass runs BEFORE the pads, so it must not move one. This is
    // the guard for the ordering bug that put a spawn inside the citadel
    // foundation: pads last, and only pads.
    // Two terraces now: castle keep at height 14 (radius 45), town below at
    // height 6 (radius 110).
    for (const point of [
      { x: 0, z: 0 },        // castle keep centre
      { x: 0, z: 18 },       // inside keep terrace
      { x: 30, z: -30 },     // inside keep terrace
      { x: -20, z: 20 },     // inside keep terrace
    ]) {
      expect(
        getAureliaSurfaceHeight(point.x, point.z),
        `castle terrace drifted at (${point.x}, ${point.z})`,
      ).toBeCloseTo(FLAT_ZONE_CITADEL.height, 3);
    }
    for (const point of [
      { x: 115, z: 0 },      // town terrace, outside castle feather (109)
      { x: 0, z: 115 },      // town terrace, outside castle feather
      { x: -80, z: 80 },     // town terrace, distance 113, outside castle feather
    ]) {
      expect(
        getAureliaSurfaceHeight(point.x, point.z),
        `town terrace drifted at (${point.x}, ${point.z})`,
      ).toBeCloseTo(FLAT_ZONE_CITADEL_TOWN.height, 3);
    }
  });

  it('never puts land under the water plane outside the ocean basin', () => {
    // The invariant the dry floor exists for, sampled across the whole map on a
    // coarse grid. The basin is excluded by construction: `oceanBand > 0` skips
    // the clamp entirely, so this walks the inland half only.
    for (let x = -4800; x <= 4800; x += 240) {
      for (let z = -4800; z <= 4800; z += 240) {
        const nx = x / AURELIA_TERRAIN_CONFIG.worldHalf;
        if (nx < -0.7) continue; // the ocean band's fade-in
        const height = getAureliaSurfaceHeight(x, z);
        expect(height, `land under water at (${x}, ${z})`).toBeGreaterThan(AURELIA_SEA_LEVEL);
      }
    }
  });

  it('actually gives the lowlands relief, with or without the authored forms', () => {
    // The user-visible half of the report: "the entire map is too flat".
    // Measured twice, deliberately. With the relief pass removed the number is
    // the BASE terrain's own range â€” that is the half that was flat for other
    // reasons (the dry floor crushed the fbm's lower half) and it is what
    // catches a retuned or deleted base lift. With the pass in, it is what the
    // player walks over. A 10 km map whose lowlands roll under 10 m is a slab.
    const range = (config: TerrainFormulaConfig): number => {
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (let x = -600; x <= 600; x += 40) {
        for (let z = -600; z <= 600; z += 40) {
          const height = getDeterministicSurfaceHeight(x, z, config);
          min = Math.min(min, height);
          max = Math.max(max, height);
        }
      }
      return max - min;
    };
    expect(range(BARE_CONFIG), 'the base lowlands are still a slab').toBeGreaterThan(8);
    expect(range(AURELIA_TERRAIN_CONFIG), 'the Crownlands are still a slab').toBeGreaterThan(10);
  });
});
