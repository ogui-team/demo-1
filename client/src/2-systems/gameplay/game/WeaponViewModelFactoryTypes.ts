/**
 * WeaponViewModelFactoryTypes.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * All interfaces and the enum formerly defined inline in WeaponViewModelFactory.ts,
 * extracted so the factory file is not a wall of type declarations. No behaviour
 * changes — every field, docblock and enum member is identical.
 */

import * as THREE from 'three';

export interface WeaponViewModelBuild {
  readonly root: THREE.Group;
  /** At the muzzle (or the tip, for melee). Parent of nothing; pure marker. */
  readonly muzzleAnchor: THREE.Object3D;
  /** The glowing inlays. Hidden below +7. */
  readonly accents: THREE.Group;
  /**
   * Owned by THIS build only, so one weapon's smith level never tints another's
   * inlays. Never share it: the shared `accent` material is a different
   * material and is only used for non-emissive trim.
   */
  readonly accentMaterial: THREE.MeshLambertMaterial;
}

export interface WeaponViewModelMaterials {
  readonly body: THREE.Material;
  readonly grip: THREE.Material;
  readonly accent: THREE.Material;
}

/**
 * Emissive tiers for the silkroad accent treatment.
 *
 * Boundaries are the ones the design brief names (violet from +7, gold from
 * +10, turquoise at +12) rather than the alchemy system's own five bands, so a
 * weapon reads the same whether you look at the mesh or at the light.
 */
export interface EmissiveTier {
  readonly from: number;
  readonly color: number;
  readonly intensity: number;
}

/**
 * The shape families, used for FEEL INHERITANCE and as the factory's fallback
 * arm. One weapon per builder is the norm; this enum is what a weapon with no
 * builder of its own borrows, and what the presentation system falls back on.
 */
export const enum WeaponSilhouetteClass {
  /** Pistol and flare gun. */
  SIDEARM = 0,
  /** Twin-barrel shoulder gun. */
  SHOTGUN = 1,
  /** Rifle and burst rifle; the burst variant is a parameter, not a class. */
  LONG_GUN = 2,
  /** Grenade launcher. */
  LAUNCHER = 3,
  /** The long thin poison tube. */
  BLOWGUN = 4,
  /** The three melee blades, which share a reach band but nothing else. */
  BLADE = 5,
  /** Spirit-swarm staff. */
  STAFF = 6,
  /** The science-fiction tool. Always lit. */
  PHYSGUN = 7,
  /** Compact full-auto. A class of its own, because it used to be a pistol. */
  SMG = 8,
  /**
   * The longbow. A family of its own rather than a stretched long gun because a
   * bow is a CURVE seen edge-on: limbs that sweep forward and back from a riser
   * in the middle, a string that is not a barrel, and no stock at all. Nothing
   * else in the table has that silhouette, and a parameter on the long-gun
   * builder cannot produce it.
   */
  BOW = 9,
}
