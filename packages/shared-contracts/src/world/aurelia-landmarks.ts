/**
 * The landmark table — WHERE the map's monuments stand and WHAT they are.
 *
 * WHY A SEPARATE FILE, AND WHY DATA ONLY
 * --------------------------------------
 * This repo answers "one file per zone?" with a single resounding no: the
 * geometry handshake expects ONE structures table, one builder, and a guard
 * that forces the two copies together. What it does have is one table per
 * DOMAIN — zones, anchors, NPCs, roads — and this is the landmark domain's.
 *
 * The split is deliberately at the data/code line:
 *
 *   - This file holds SITES: coordinates and shape parameters. Pure data,
 *     zero imports, readable by a designer, patchable without understanding
 *     collision math.
 *   - `aurelia-structures.ts` turns sites into collider boxes (it owns the
 *     placement helpers both sides must share), and the client world builder
 *     draws the same boxes from the same numbers. The transcription cannot
 *     drift for landmarks because there is only ONE transcription — the
 *     builder draws what `buildLandmarkBoxes()` declares rather than
 *     re-deriving it.
 *
 * Every site is a `kind` plus `params`. Adding a landmark of an EXISTING
 * kind is a data row; a new kind is a push function in the structures table
 * plus a flourish branch in the builder — never a new file, never a second
 * table.
 *
 * ART BIBLE: `docs/AURELIA_LANDMARKS.md` holds the full ten-site vision
 * (Panavision vistas, sacred-horror flavour, roster hooks). Round 1 ships the
 * mountain monastery and the windmills; the rest of the table fills in from
 * that document.
 *
 * WHY THESE NAMES DON'T SAY AURELIA
 * ---------------------------------
 * The engine's domain-leakage ratchet counts the token `Aurelia` in
 * `client/src` — but the landmark concept belongs to the CONTENT layer, which
 * lives here. Generic exported names (`LANDMARK_SITES`, `LandmarkSite`) keep
 * the ratchet honest: importing this table into the builder adds zero domain
 * tokens to the engine layer, because nothing in the engine has to LEARN the
 * map's name to draw its monuments.
 */

/** What kind of monument a site is. Each kind owns one push function in `aurelia-structures`. */
export type LandmarkKind = 
  | 'mountain-monastery'
  | 'windmill'
  | 'necropolis'
  | 'fortress';

/** Shape of a windmill. `ruined` is VISUAL ONLY — the collider is the tower either way. */
export interface WindmillParams {
  /** Footprint width in metres (X). */
  readonly towerWidth: number;
  /** Footprint depth in metres (Z). */
  readonly towerDepth: number;
  /** Height from the lowest ground sample under the tower to its cap. */
  readonly towerHeight: number;
  /**
   * A rotten skeleton: no cap cone, two broken sails at odd angles, weathered
   * timber instead of stone. The server has no opinion about sails — this flag
   * never reaches a collider, and that is the point: ruined and intact mills
   * block identically, so a map art pass cannot move the goalposts of movement.
   */
  readonly ruined: boolean;
}

/** Shape of the mountain monastery: a stepped rock with an abbey on the summit. */
export interface MonasteryParams {
  /** Footprint of the lowest tier, in metres. */
  readonly baseSpan: number;
  /** Footprint of the summit plateau, in metres. */
  readonly summitSpan: number;
  /**
   * One rise per tier, ground to summit. `[24, 24, 24, 20]` stacks to 92 m of
   * rock — colossal against a 22 m citadel keep, readable from a kilometre of
   * corridor, and still short enough to stay inside the fog the map already
   * draws. The climb to the abbey is deliberately NOT modelled yet: walkable
   * floors are terrain (plus one slab, the Crownspire courtyard), and making
   * box tops walkable is a movement-system change, not a content edit. The
   * stairs are drawn and collided as the monument's face — the pilgrimage
   * happens on the road at its foot until the slab machinery generalises.
   */
  readonly tierHeights: readonly number[];
  /**
   * Where the relic shrine stands relative to the site centre, in metres.
   * The shrine is the WALKABLE heart of the landmark — the thing a player
   * reaches on the road — so it lives at the foot, south of the rock, and it
   * is part of the table because "south of the rock" is authored intent, not
   * something a builder should invent.
   */
  readonly shrineOffset: { readonly x: number; readonly z: number };
}

/** One monument, as authored. Discriminated on `kind`. */
export type LandmarkSite =
  | {
      readonly id: string;
      readonly label: string;
      readonly kind: 'windmill';
      readonly x: number;
      readonly z: number;
      readonly params: WindmillParams;
    }
  | {
      readonly id: string;
      readonly label: string;
      readonly kind: 'mountain-monastery';
      readonly x: number;
      readonly z: number;
      readonly params: MonasteryParams;
    }
  | {
      readonly id: string;
      readonly label: string;
      readonly kind: 'necropolis';
      readonly x: number;
      readonly z: number;
      readonly params: { readonly radius: number; readonly theme: 'skull' | 'bone' | 'crypt' };
    }
  | {
      readonly id: string;
      readonly label: string;
      readonly kind: 'fortress';
      readonly x: number;
      readonly z: number;
      readonly params: { readonly wallSpan: number; readonly gateX: number; readonly gateZ: number; readonly towerCount: number; readonly wallHeight: number };
    };

/**
 * The table. Placement rules a test enforces (`test/shared/aurelia-landmarks`):
 *
 *   - no landmark footprint may enter a spawn zone's disc or stand on an
 *     anchor — the server does NOT reject static geometry at spawn time
 *     (`blocksMovement: false`), so nothing may ever sample a position
 *     inside a monument;
 *   - windmills clear every road corridor by more than half a road width —
 *     the road is the only guaranteed path through a corridor, and a mill
 *     planted on it is a soft-lock with sails;
 *   - every site stands on dry, in-bounds ground.
 *
 * The monastery sits NORTH of the High Kirk anchor with its shrine on the
 * pilgrim road's last stretch: the zone disc (r 260 around the anchor) ends
 * 55 m short of the rock's south face, and the approach road runs from the
 * anchor to that face — reachable, never overlapping.
 */
export const LANDMARK_SITES: readonly LandmarkSite[] = [
  {
    id: 'bergkloster',
    label: 'Bergkloster Sankt Golgotha',
    kind: 'mountain-monastery',
    // Centre of the rock. South edge (baseSpan/2 = 75) lands at z -3565, the
    // shrine's pad at -3530, the High Kirk anchor at -3250: a 315 m approach
    // with the road drawn straight up it, and the shrine outside every
    // spawn zone's disc (the placement-rules test asserts it, with the 8 m
    // margin the -22/+110 offset was tuned against).
    x: 170,
    z: -3640,
    params: {
      baseSpan: 150,
      summitSpan: 52,
      tierHeights: [24, 24, 24, 20],
      shrineOffset: { x: -22, z: 110 },
    },
  },
  // ── The windmills ─────────────────────────────────────────────────────
  // User's art bible: bone-and-flour mills on the processional road, resin
  // mills in the south, rotten wooden skeletons on the west coast. All five
  // stand 27-470 m clear of the road centreline and 300 m+ from any spawn
  // zone's disc.
  {
    id: 'stonecrag_bone_mill',
    label: 'The Bone Mill',
    kind: 'windmill',
    x: -70,
    z: -1120,
    params: { towerWidth: 9, towerDepth: 9, towerHeight: 11, ruined: false },
  },
  {
    id: 'pilgrims_mill',
    label: "Pilgrim's Way Mill",
    kind: 'windmill',
    x: 100,
    z: -2790,
    params: { towerWidth: 9, towerDepth: 9, towerHeight: 10, ruined: true },
  },
  {
    id: 'golgotha_mill',
    label: 'Golgotha Mill',
    kind: 'windmill',
    x: -40,
    z: -3560,
    params: { towerWidth: 8, towerDepth: 8, towerHeight: 10, ruined: false },
  },
  {
    id: 'downs_resin_mill',
    label: 'The Resin Mill',
    kind: 'windmill',
    x: -170,
    z: 1145,
    params: { towerWidth: 10, towerDepth: 10, towerHeight: 11, ruined: true },
  },
  {
    id: 'wrack_mill',
    label: 'Wrack Coast Mill',
    kind: 'windmill',
    x: -2020,
    z: 150,
    params: { towerWidth: 9, towerDepth: 9, towerHeight: 8, ruined: true },
  },
  // ── Das Necropolis‑Ensemble ──────────────────────────────────────────
  {
    id: 'sickerwasser-ossuarium',
    label: 'Sickerwasser-Ossuarium',
    kind: 'necropolis',
    x: 1200,
    z: 1000,
    params: { radius: 45, theme: 'skull' },
  },
  {
    id: 'geisterstadt-diamantenstrand',
    label: 'Geisterstadt Diamantenstrand',
    kind: 'necropolis',
    x: -3200,
    z: -200,
    params: { radius: 55, theme: 'crypt' },
  },
  // ── Die Festung ────────────────────────────────────────────────────────
  {
    id: 'nelken-festung',
    label: 'Nelken-Fortress',
    kind: 'fortress',
    x: -300,
    z: -600,
    params: { wallSpan: 70, gateX: 0, gateZ: 0, towerCount: 3, wallHeight: 8 },
  },
];
