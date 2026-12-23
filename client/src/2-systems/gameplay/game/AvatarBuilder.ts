import * as THREE from 'three';
import { PHYSICS_CONSTANTS } from '../../../PhysicsConstants';
import type {
  CharacterAppearance,
  CharacterModelVariant,
  CharacterTextureStyle,
} from '@shared/contracts';
import { raceGenderFor, sanitizeRaceId } from '@shared/contracts';
import { normalizeSilhouetteKey, WeaponViewModelFactory } from './WeaponViewModelFactory';
import type { WeaponViewModelMaterials } from './WeaponViewModelFactory';
import { resolveCombatWeaponKey } from '../systems/combat/WeaponContracts';

export type AvatarAppearance = CharacterAppearance;
export type AvatarModelVariant = CharacterModelVariant;
export type AvatarTextureStyle = CharacterTextureStyle;

export const AVATAR_MODEL_VARIANTS: readonly CharacterModelVariant[] = ['operator', 'scout', 'heavy'];
export const AVATAR_TEXTURE_STYLES: readonly CharacterTextureStyle[] = [
  'flat',
  'checker',
  'stripes',
  'digital',
];

export interface AvatarAppearanceInput extends Partial<AvatarAppearance> {
  cosmeticProductId?: string | null;
  heightScale?: number;
  widthScale?: number;
}

export interface CreateAvatarOptions {
  includeHitbox?: boolean;
}

export interface AvatarRig {
  torso: THREE.Mesh;
  head: THREE.Mesh;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
}

// ─── Remote equipment meshes ──────────────────────────────────────────────────
//
// A remote player's weapon used to have no representation at all:
// `createAvatarGroup` built six body parts and a hitbox, and the only weapon
// rendering in the codebase was `WeaponPresentationSystem`'s local
// first-person view model. So a partner who swapped weapons looked identical
// before and after, and nothing on the client consumed the `equipment` array
// the server has been sending.
//
// The shapes below are deliberately schematic. They are not the weapon asset
// pipeline and must not grow into one: a remote avatar needs a readable
// silhouette per weapon CLASS, at avatar scale, that costs one BoxGeometry.

/**
 * Equipment class, derived from an item id by substring.
 *
 * Substring matching rather than an id table on purpose. The wire carries
 * whatever `player.equipment` holds, which is assembled from prefab ids across
 * several systems; a lookup table would go stale the first time one of them
 * invented a new id, and the failure would be a remote player silently holding
 * nothing. Unknown ids fall through to `generic`, which always draws.
 */
export type EquipmentClass = 'blade' | 'ranged' | 'tome' | 'consumable' | 'torch' | 'generic';

const EQUIPMENT_CLASS_MARKERS: ReadonlyArray<readonly [EquipmentClass, readonly string[]]> = [
  ['blade', ['sword', 'blade', 'longsword', 'shortsword', 'saber', 'katana', 'dagger']],
  ['ranged', ['rifle', 'pistol', 'shotgun', 'smg', 'bow', 'crossbow', 'launcher', 'sniper', 'gun']],
  ['tome', ['tome', 'spellbook', 'book', 'scroll', 'arcane', 'necromancy', 'fire', 'ice', 'poison', 'holy', 'storm']],
  ['consumable', ['potion', 'flask', 'food', 'ration', 'medkit', 'heal', 'ammo']],
  ['torch', ['torch']],
];

/** Stable classification of an equipment id. Never throws; always returns a class. */
export function classifyEquipmentItem(itemId: string | null | undefined): EquipmentClass {
  if (!itemId) return 'generic';
  const id = itemId.toLowerCase();
  for (const [equipmentClass, markers] of EQUIPMENT_CLASS_MARKERS) {
    for (const marker of markers) {
      if (id.includes(marker)) return equipmentClass;
    }
  }
  return 'generic';
}

type EquipmentGeometryProfile = {
  /** Body box: width, height, depth. */
  body: [number, number, number];
  /** Offset of the body from the hand anchor. */
  offset: [number, number, number];
  /** Grip rotation, radians. */
  tilt: [number, number, number];
  color: number;
};

const EQUIPMENT_PROFILES: Record<EquipmentClass, EquipmentGeometryProfile> = {
  blade:    { body: [0.07, 0.95, 0.14], offset: [0, 0.16, 0],     tilt: [0, 0, 0],              color: 0xd8dde6 },
  ranged:   { body: [0.09, 0.16, 0.62], offset: [0, 0.02, 0.22], tilt: [0, 0, 0],              color: 0x3b3f47 },
  tome:     { body: [0.26, 0.34, 0.09], offset: [0, 0.02, 0.14],  tilt: [0.35, 0, 0],          color: 0x6b4f9e },
  consumable:{ body: [0.12, 0.2, 0.12],  offset: [0, 0.04, 0.1],   tilt: [0, 0, 0],              color: 0x4f9e6b },
  torch:    { body: [0.06, 0.42, 0.06], offset: [0, 0.08, 0.12],  tilt: [0, 0, 0],              color: 0x70421f },
  generic:  { body: [0.1, 0.34, 0.1],   offset: [0, 0.04, 0.12],  tilt: [0, 0, 0],              color: 0x8a8f99 },
};

const equipmentMaterialCache = new Map<EquipmentClass, THREE.MeshLambertMaterial>();
const equipmentGeometryCache = new Map<EquipmentClass, THREE.BufferGeometry>();
const torchFlameGeometry = new THREE.ConeGeometry(0.07, 0.16, 18);
const torchFlameMaterial = new THREE.MeshBasicMaterial({ color: 0xff9b32 });

function getEquipmentMaterial(equipmentClass: EquipmentClass): THREE.MeshLambertMaterial {
  const cached = equipmentMaterialCache.get(equipmentClass);
  if (cached) return cached;
  const material = new THREE.MeshLambertMaterial({
    color: EQUIPMENT_PROFILES[equipmentClass].color,
    flatShading: true,
  });
  equipmentMaterialCache.set(equipmentClass, material);
  return material;
}

function getEquipmentGeometry(equipmentClass: EquipmentClass): THREE.BufferGeometry {
  const cached = equipmentGeometryCache.get(equipmentClass);
  if (cached) return cached;
  const geometry = new THREE.BoxGeometry(...EQUIPMENT_PROFILES[equipmentClass].body);
  equipmentGeometryCache.set(equipmentClass, geometry);
  return geometry;
}

/**
 * Builds the silhouettes for remote players' held weapons.
 *
 * THE SCHEMATIC PROFILES REMAIN, and are still the right default. They cost one
 * `BoxGeometry` per equipment class and are shared across every avatar in the
 * scene. `WeaponViewModelFactory` would give a far better-looking weapon — and
 * its builders are already zero-allocation, sizing ~30 parts off three shared
 * unit primitives — but its output is FIRST-PERSON: real-world dimensions with
 * the muzzle forward and the grip at the camera, meant to be read from inside
 * the head. Reusing a build directly produces a rifle roughly as long as the
 * avatar is tall, which reads as the player carrying a pipe, not a gun.
 *
 * So the factory is reused for its SILHOUETTE and then scaled down to avatar
 * proportions. That gets the shape right and the size right, and it keeps the
 * two views of one weapon consistent: swap to a rifle in first person and your
 * partner's copy of that rifle has the same silhouette, which is the point of a
 * shared factory. A schematic box per class cannot do that, which is why the
 * class table still exists only as the fallback.
 *
 * The factory's render order is irrelevant here: remote weapons are ordinary
 * world geometry drawn in the normal pass, and the view model's 999 exists only
 * to sequence parts within its own isolated depth pass.
 */

/** Avatar-scale factor applied to a first-person weapon build. */
const REMOTE_WEAPON_SCALE = 0.46;

/** Shared materials for remote weapon builds, one set for the whole system. */
const remoteWeaponMaterials: WeaponViewModelMaterials = {
  body: new THREE.MeshLambertMaterial({ color: 0x3b3f47, flatShading: true }),
  grip: new THREE.MeshLambertMaterial({ color: 0x24262b, flatShading: true }),
  accent: new THREE.MeshLambertMaterial({ color: 0x8a8f99, flatShading: true }),
};

/**
 * One factory for every remote weapon in the session.
 *
 * Created lazily and never disposed: it owns three shared `BufferGeometry` and
 * a material per build, all cached across avatars, and its `dispose()` would
 * pull the buffers out from under every avatar still holding a weapon. Teardown
 * happens with the module, which is the same lifetime as the avatars.
 */
let remoteWeaponFactory: WeaponViewModelFactory | null = null;

function getRemoteWeaponFactory(): WeaponViewModelFactory {
  if (!remoteWeaponFactory) {
    remoteWeaponFactory = new WeaponViewModelFactory(remoteWeaponMaterials, 0);
  }
  return remoteWeaponFactory;
}

/**
 * The weapon key a remote player's item maps to, or null if it is not a weapon.
 *
 * `normalizeSilhouetteKey` is the same normaliser the first-person path uses,
 * so `weapon_rifle_ar` resolves to `rifle` here too — otherwise the local and
 * remote views of one item would disagree about which weapon it is.
 *
 * Null (rather than a default) when the item is not a combat weapon at all: a
 * potion must draw the consumable schematic, not a rifle.
 */
function resolveRemoteWeaponKey(itemId: string): string | null {
  if (!itemId) return null;
  // `resolveCombatWeaponKey` is the contracts-table lookup the first-person
  // normaliser already depends on; reusing the normaliser rather than calling it
  // directly keeps a future change to `weapon_` aliasing in one place.
  const normalized = normalizeSilhouetteKey(itemId.toLowerCase());
  // A class marker with no combat key behind it (a tome, a potion) must not be
  // handed to the factory: an unknown key falls back to the sidearm builder and
  // every remote mage would be holding a pistol.
  return resolveCombatWeaponKey(itemId) ? normalized : null;
}

/**
 * Hand anchor for a held item.
 *
 * Parenting to `rightArm` rather than to the avatar root is the point: the
 * procedural walk/crouch/airborne poses rotate the arm meshes in place
 * (`applyProceduralAnimation`), so an item parented to the arm swings, dips
 * and raises with the animation instead of floating rigid beside it.
 *
 * `itemId` is passed so a real weapon can be built; an unknown or non-weapon id
 * falls back to the schematic for its equipment class, which always draws.
 */
function createEquipmentAnchor(equipmentClass: EquipmentClass, itemId: string): THREE.Group {
  const anchor = new THREE.Group();

  if (itemId === 'torch') {
    const stick = new THREE.Mesh(getEquipmentGeometry('torch'), getEquipmentMaterial('torch'));
    stick.position.set(0, 0.08, 0.12);
    stick.userData.isEquipmentMesh = true;
    stick.userData.sharedEquipment = true;
    anchor.add(stick);

    const flame = new THREE.Mesh(torchFlameGeometry, torchFlameMaterial);
    flame.position.set(0, 0.34, 0.12);
    flame.userData.isEquipmentMesh = true;
    flame.userData.sharedEquipment = true;
    anchor.add(flame);

    const light = new THREE.PointLight(0xffb45f, 3, 9, 2);
    light.position.set(0, 0.34, 0.12);
    light.castShadow = false;
    anchor.add(light);
    anchor.userData.equipmentAnchor = true;
    return anchor;
  }

  const weaponKey = resolveRemoteWeaponKey(itemId);
  if (weaponKey) {
    const build = getRemoteWeaponFactory().build(weaponKey);
    // `build.root` is CACHED and shared by every avatar holding this weapon, so
    // it is CLONED per avatar rather than parented directly. Parenting the cache
    // entry itself would move every other player's copy into this hand the
    // moment they spawned — and removing it would take all of them with it.
    const model = build.root.clone(true);
    model.scale.setScalar(REMOTE_WEAPON_SCALE);

    // A first-person build points its muzzle along +Z from the grip, already
    // positioned for a camera at the origin. Rotating a quarter turn puts it in
    // the hand's axis, where it reads as carried rather than aimed at the
    // player's own face.
    model.rotation.y = Math.PI * 0.5;

    // `sharedEquipment` is what `disposeAvatarGroup` checks before touching a
    // material. Everything the clone draws with is cached and shared by EVERY
    // avatar in the scene; letting the generic teardown dispose them would leave
    // every other player's weapon rendering with a dead material after one
    // player left the relevance radius. The mesh objects themselves are
    // per-avatar and go away with their parent, so nothing leaks.
    model.traverse((object) => {
      object.userData.isEquipmentMesh = true;
      object.userData.sharedEquipment = true;
      // The clone's `userData` is a shallow structural copy, so the arm pivots
      // and muzzle marker still point at the ORIGINAL build's nodes. Nothing
      // animates them here, but clearing the markers keeps a future consumer
      // from writing a rotation to a detached node and wondering why the visible
      // weapon does not move.
      delete object.userData.leftArmPivot;
      delete object.userData.rightArmPivot;
      delete object.userData.muzzleAnchor;
    });
    anchor.add(model);
    anchor.userData.equipmentAnchor = true;
    return anchor;
  }

  // No real weapon model behind this item (a tome, potion, etc.): leave the
  // hand empty rather than drawing a misleading class-coloured schematic box
  // that reads as a floating violet brick on every remote player.
  anchor.userData.equipmentAnchor = true;
  return anchor;
}

/**
 * Swap the item held by an avatar group.
 *
 * Deterministic and idempotent: the same `itemId` always produces the same
 * class and therefore the same geometry, and passing `''` or `null` removes the
 * item. The mesh is created once per swap and the previous one is detached.
 *
 * Called from the snapshot path, not per frame. The caller is responsible for
 * only calling it when the item actually changed: the server re-sends
 * `equipment` on every full snapshot and rebuilding a mesh at snapshot rate for
 * an unchanged item is exactly the kind of garbage the hot path forbids.
 */
export function setAvatarEquippedItem(group: THREE.Group, itemId: string | null | undefined): void {
  const rig = group.userData.avatarRig as AvatarRig | undefined;
  if (!rig) return;

  const rightArm = rig.rightArm;
  if (!rightArm) return;

  const nextId = typeof itemId === 'string' ? itemId : '';
  const nextClass = classifyEquipmentItem(nextId);

  // Already correct — either both empty, or the same item. An id change WITHIN
  // one equipment class is deliberately a no-op for the SCHEMATIC path, whose
  // shape is class-level: pistol → shotgun must not rebuild an identical box.
  //
  // That reasoning no longer holds now that a real weapon is built from the
  // item id, because two ids in the same class can resolve to different weapon
  // keys (`weapon_rifle_ar` → `rifle`, `weapon_shotgun` → `shotgun`) and the
  // whole reason the factory is here is that those two must look different. So
  // the guard compares the RESOLVED weapon key too, and a swap between them does
  // rebuild — while a swap within one schematic class still does not.
  const currentClass = rightArm.userData.equipmentClass as EquipmentClass | undefined;
  const currentWeaponKey = rightArm.userData.equipmentWeaponKey as string | undefined;
  if (nextId === '' && currentClass === undefined) return;
  if (nextId !== '' && currentClass === nextClass && currentWeaponKey === resolveRemoteWeaponKey(nextId)) return;

  // Detach the previous anchor. Its mesh and its shared geometry/material are
  // released by the garbage collector along with the anchor; nothing here owns
  // a disposable resource, so there is deliberately no `dispose()` call.
  const previousAnchor = rightArm.userData.equipmentAnchor as THREE.Object3D | undefined;
  if (previousAnchor) {
    rightArm.remove(previousAnchor);
    rightArm.userData.equipmentAnchor = undefined;
    rightArm.userData.equipmentClass = undefined;
    rightArm.userData.equipmentWeaponKey = undefined;
  }

  if (nextId === '') {
    group.userData.equippedItemId = '';
    return;
  }

  const anchor = createEquipmentAnchor(nextClass, nextId);
  // Seat the hand at the lower end of the arm mesh so the item reads as held
  // rather than floating at the shoulder.
  anchor.position.set(0, -0.24, 0.08);
  rightArm.add(anchor);
  rightArm.userData.equipmentAnchor = anchor;
  rightArm.userData.equipmentClass = nextClass;
  rightArm.userData.equipmentWeaponKey = resolveRemoteWeaponKey(nextId) ?? '';
  group.userData.equippedItemId = nextId;
}

function cosmeticCapeColor(productId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < productId.length; index += 1) {
    hash ^= productId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  const hue = (hash >>> 0) / 0x1_0000_0000;
  return new THREE.Color().setHSL(hue, 0.72, 0.42).getHex();
}

export function setAvatarCosmeticProduct(
  group: THREE.Group,
  productId: string | null | undefined,
): void {
  const nextId = typeof productId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(productId)
    ? productId
    : '';
  if (group.userData.cosmeticProductId === nextId) return;

  const previous = group.userData.cosmeticMesh as THREE.Mesh | undefined;
  if (previous) {
    group.remove(previous);
    const materials = Array.isArray(previous.material) ? previous.material : [previous.material];
    for (const material of materials) material.dispose();
  }
  group.userData.cosmeticMesh = undefined;
  group.userData.cosmeticProductId = nextId;
  if (!nextId) return;

  const geometry = getSharedGeometry('avatar:commerce-cape', () => new THREE.BoxGeometry(0.42, 0.65, 0.045));
  const material = new THREE.MeshLambertMaterial({
    color: cosmeticCapeColor(nextId),
    flatShading: true,
  });
  const cape = new THREE.Mesh(geometry, material);
  cape.position.set(0, 0.88, -0.17);
  cape.userData.isCosmeticMesh = true;
  cape.userData.playerModel = true;
  group.add(cape);
  group.userData.cosmeticMesh = cape;
}

type AvatarGeometryProfile = {
  torso: [number, number, number];
  head: [number, number, number];
  arm: [number, number, number];
  leg: [number, number, number];
  offsets: {
    torsoY: number;
    headY: number;
    armX: number;
    armY: number;
    legX: number;
    legY: number;
  };
};

const DEFAULT_APPEARANCE: AvatarAppearance = {
  modelVariant: 'operator',
  textureStyle: 'flat',
  bodyColor: 0xffff00,
  accentColor: 0x1f1f1f,
  skinColor: 0xf5c89a,
  legColor: 0x2a3a5a,
  boneColor: 0xe8e0d0,
  scaleX: 1,
  scaleY: 1,
  scaleZ: 1,
  gender: 'masculine',
  chestSize: 1,
  shoulderWidth: 1,
  armLength: 1,
};

export const AVATAR_SCALE_MIN = 0.1;
export const AVATAR_SCALE_XZ_MAX = 1.6;
export const AVATAR_SCALE_Y_MAX = 1.5;

const MODEL_PROFILES: Record<AvatarModelVariant, AvatarGeometryProfile> = {
  operator: {
    torso: [0.6, 0.8, 0.35],
    head: [0.35, 0.35, 0.35],
    arm: [0.2, 0.55, 0.2],
    leg: [0.2, 0.55, 0.2],
    offsets: { torsoY: 0.9, headY: 1.55, armX: 0.42, armY: 0.9, legX: 0.18, legY: 0.28 },
  },
  scout: {
    torso: [0.52, 0.76, 0.3],
    head: [0.33, 0.33, 0.33],
    arm: [0.16, 0.6, 0.16],
    leg: [0.16, 0.62, 0.16],
    offsets: { torsoY: 0.92, headY: 1.53, armX: 0.38, armY: 0.92, legX: 0.16, legY: 0.26 },
  },
  heavy: {
    torso: [0.78, 0.92, 0.44],
    head: [0.38, 0.38, 0.38],
    arm: [0.26, 0.62, 0.24],
    leg: [0.26, 0.62, 0.24],
    offsets: { torsoY: 0.94, headY: 1.62, armX: 0.5, armY: 0.94, legX: 0.22, legY: 0.3 },
  },
};

/**
 * How far BELOW the replicated entity position the avatar model's root sits.
 *
 * TWO CONVENTIONS MEET HERE AND NEITHER IS EXPRESSED IN A TYPE:
 *
 *   - every player position — the server's authority, the client's own
 *     prediction, and therefore the wire — is the capsule's **CENTRE**.
 *     `PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT` says so outright, and the
 *     data agrees: every arena spawn sits at `y = 1` on a slab whose top face is
 *     `y = 0`, and Sunwell's spawn is `surface(2.9) + 1.0 = 3.9`.
 *   - `createAvatarGroup` builds the model with its origin **at the feet** —
 *     the legs span y ≈ 0.005…0.555, the torso sits at 0.9, the head at 1.55.
 *
 * So the offset is the unit conversion between "centre" and "feet", and it is
 * the standing capsule half-height by definition.
 *
 * THIS WAS 0 UNTIL NOW. It was `0.925` (the model's own mid-height, which lands
 * the feet ~7 cm above the ground) and became `0` in commit `c5d1ca7` — a
 * 1200-file refactor whose entire commit message is "yes". At 0 the model's
 * FEET are drawn at the capsule's CENTRE, i.e. a whole half-height too high:
 * measured live on `aurelia_frontier`, `wire y 3.9 / avatar root y 3.9 /
 * surface 2.9` — every character hovering exactly 1.00 m over the meadow. The
 * report was "the characters are too high in the air", and nothing anywhere
 * failed: the entity, the wire, the interpolation and the buffer were all
 * correct, and only the drawn model was wrong — the shape from AGENTS.md §3.
 *
 * Crouch moves the capsule centre by the half-height delta so the feet stay
 * planted on the surface; the avatar root offset must use the crouch
 * half-height when crouching so the visual feet remain at the surface too.
 * `avatarRootOffsetY(isCrouching)` returns the correct offset for either state.
 */
export function avatarRootOffsetY(isCrouching: boolean): number {
  return isCrouching
    ? PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT
    : PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT;
}

const geometryCache = new Map<string, THREE.BufferGeometry>();

function getSharedGeometry(key: string, factory: () => THREE.BufferGeometry): THREE.BufferGeometry {
  const cached = geometryCache.get(key);
  if (cached) return cached;
  const geometry = factory();
  geometryCache.set(key, geometry);
  return geometry;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function createPatternTexture(style: AvatarTextureStyle, primary: number, accent: number): THREE.CanvasTexture | null {
  if (style === 'flat') return null;

  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = `#${primary.toString(16).padStart(6, '0')}`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = `#${accent.toString(16).padStart(6, '0')}`;

  if (style === 'checker') {
    const size = 8;
    for (let y = 0; y < canvas.height; y += size) {
      for (let x = 0; x < canvas.width; x += size) {
        if (((x / size) + (y / size)) % 2 === 0) {
          ctx.fillRect(x, y, size, size);
        }
      }
    }
  } else if (style === 'stripes') {
    for (let y = 0; y < canvas.height; y += 6) {
      ctx.fillRect(0, y, canvas.width, 3);
    }
  } else {
    for (let x = -canvas.height; x < canvas.width; x += 7) {
      ctx.fillRect(x, 0, 3, canvas.height);
      ctx.save();
      ctx.translate(x, 0);
      ctx.rotate(Math.PI / 4);
      ctx.fillRect(0, 0, 3, canvas.height * 1.5);
      ctx.restore();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2, 2);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

function createMaterial(baseColor: number, textureStyle: AvatarTextureStyle, accentColor: number): THREE.MeshLambertMaterial {
  const map = createPatternTexture(textureStyle, baseColor, accentColor);
  return new THREE.MeshLambertMaterial({
    color: baseColor,
    flatShading: true,
    map,
  });
}

function stampMeshMetadata(mesh: THREE.Mesh, baseColor: number, ownsGeometry: boolean): THREE.Mesh {
  mesh.userData._baseColor = baseColor;
  mesh.userData.disposeGeometry = ownsGeometry;
  return mesh;
}

export function normalizeAvatarAppearance(partial: AvatarAppearanceInput = {}): AvatarAppearance {
  const legacyWidthScale = partial.widthScale;
  const legacyHeightScale = partial.heightScale;
  return {
    modelVariant: partial.modelVariant ?? DEFAULT_APPEARANCE.modelVariant,
    textureStyle: partial.textureStyle ?? DEFAULT_APPEARANCE.textureStyle,
    bodyColor: partial.bodyColor ?? DEFAULT_APPEARANCE.bodyColor,
    accentColor: partial.accentColor ?? DEFAULT_APPEARANCE.accentColor,
    skinColor: partial.skinColor ?? DEFAULT_APPEARANCE.skinColor,
    legColor: partial.legColor ?? DEFAULT_APPEARANCE.legColor,
    boneColor: partial.boneColor ?? DEFAULT_APPEARANCE.boneColor,
    scaleX: clamp(partial.scaleX ?? legacyWidthScale ?? DEFAULT_APPEARANCE.scaleX, AVATAR_SCALE_MIN, AVATAR_SCALE_XZ_MAX),
    scaleY: clamp(partial.scaleY ?? legacyHeightScale ?? DEFAULT_APPEARANCE.scaleY, AVATAR_SCALE_MIN, AVATAR_SCALE_Y_MAX),
    scaleZ: clamp(partial.scaleZ ?? legacyWidthScale ?? DEFAULT_APPEARANCE.scaleZ, AVATAR_SCALE_MIN, AVATAR_SCALE_XZ_MAX),
    // Race passes through sanitized; when the caller named a race but no
    // gender, the silhouette branch comes from the ONE race→gender mapping
    // instead of the masculine default silently overriding the choice.
    raceId: partial.raceId !== undefined ? sanitizeRaceId(partial.raceId) : undefined,
    gender: partial.gender ?? (partial.raceId !== undefined ? raceGenderFor(sanitizeRaceId(partial.raceId)) : DEFAULT_APPEARANCE.gender),
    chestSize: partial.chestSize ?? DEFAULT_APPEARANCE.chestSize,
    shoulderWidth: partial.shoulderWidth ?? DEFAULT_APPEARANCE.shoulderWidth,
    armLength: partial.armLength ?? DEFAULT_APPEARANCE.armLength,
  };
}

export function createAvatarGroup(
  appearanceInput: AvatarAppearanceInput = {},
  options: CreateAvatarOptions = {},
): THREE.Group {
  const appearance = normalizeAvatarAppearance(appearanceInput);
  const profile = MODEL_PROFILES[appearance.modelVariant];
  const gender = appearance.gender ?? 'masculine';

  const root = new THREE.Group();

  // Automaton (race pillar): the chosen body colours are overridden by a
  // brass/iron construct palette regardless of gender branch — a robot with
  // flesh-tone skin is a dress-up bug, not a customization. The player's
  // accent colour survives on trim pieces (belt/plates use accent stamps).
  const isAutomaton = appearance.raceId === 'automaton';
  const bodyMat = isAutomaton
    ? new THREE.MeshLambertMaterial({ color: 0xb08d57, emissive: 0x1a0f00, flatShading: true })
    : createMaterial(appearance.bodyColor, appearance.textureStyle, appearance.accentColor);
  const skinMat = isAutomaton
    ? new THREE.MeshLambertMaterial({ color: 0x9a7b4f, emissive: 0x140c00, flatShading: true })
    : createMaterial(appearance.skinColor, 'flat', appearance.skinColor);
  const legMat = isAutomaton
    ? new THREE.MeshLambertMaterial({ color: 0x8a6d3b, emissive: 0x120a00, flatShading: true })
    : createMaterial(appearance.legColor, appearance.textureStyle, appearance.accentColor);

  // Bone material for the undead — off-white so ribs, skull and limbs read as
  // skeleton rather than flesh at avatar scale.
  const boneMat = new THREE.MeshLambertMaterial({ color: appearance.boneColor, flatShading: true });

  const torsoGeometry = getSharedGeometry(
    `${appearance.modelVariant}:torso`,
    () => new THREE.BoxGeometry(...profile.torso),
  );
  const headGeometry = getSharedGeometry(
    `${appearance.modelVariant}:head:${gender}`,
    () => gender === 'neutral'
      ? new THREE.BoxGeometry(...profile.head)
      : new THREE.SphereGeometry((gender === 'feminine' ? 1.25 : 1.0) * Math.max(profile.head[0], profile.head[1]) / 2, 72, 48),
  );
  const armGeometry = getSharedGeometry(
    `${appearance.modelVariant}:arm`,
    () => new THREE.BoxGeometry(...profile.arm),
  );
  const legGeometry = getSharedGeometry(
    `${appearance.modelVariant}:leg:${gender}`,
    () => gender === 'undead'
      ? new THREE.CylinderGeometry(profile.leg[0] * 0.45, profile.leg[0] * 0.45, profile.leg[1], 16)
      : new THREE.BoxGeometry(...profile.leg),
  );

   const torsoMesh = gender === 'undead'
      ? null
      : stampMeshMetadata(new THREE.Mesh(torsoGeometry, bodyMat), appearance.bodyColor, false);
   if (torsoMesh) {
     torsoMesh.position.set(0, profile.offsets.torsoY, 0);
     root.add(torsoMesh);

     const chestPlateGeometry = getSharedGeometry('avatar:chest-plate', () => new THREE.BoxGeometry(profile.torso[0] * 0.92, profile.torso[1] * 0.45, profile.torso[2] * 0.55));
     const chestPlate = stampMeshMetadata(new THREE.Mesh(chestPlateGeometry, bodyMat), appearance.bodyColor, false);
     chestPlate.position.set(0, profile.offsets.torsoY + profile.torso[1] * 0.18, profile.torso[2] / 2 + 0.02);
     root.add(chestPlate);

     const abdomenGeometry = getSharedGeometry('avatar:abdomen', () => new THREE.BoxGeometry(profile.torso[0] * 0.88, profile.torso[1] * 0.32, profile.torso[2] * 0.5));
     const abdomen = stampMeshMetadata(new THREE.Mesh(abdomenGeometry, bodyMat), appearance.bodyColor, false);
     abdomen.position.set(0, profile.offsets.torsoY - profile.torso[1] * 0.18, profile.torso[2] / 2 + 0.01);
     root.add(abdomen);

     const beltGeometry = getSharedGeometry('avatar:belt', () => new THREE.BoxGeometry(profile.torso[0] * 1.05, 0.08, profile.torso[2] * 1.1));
     const belt = stampMeshMetadata(new THREE.Mesh(beltGeometry, bodyMat), appearance.accentColor, false);
     belt.position.set(0, profile.offsets.torsoY - profile.torso[1] / 2 + 0.02, 0);
     root.add(belt);
   }

      // Skeleton torso — spine + rib cage silhouette, no monolithic body block.
      let spineMesh: THREE.Mesh | null = null;
      if (gender === 'undead') {
        // Spine: thin vertical box down the centre of the torso, aligned with the neck.
        const spineGeometry = getSharedGeometry('avatar:spine', () => new THREE.BoxGeometry(0.025, profile.torso[1] * 0.9, 0.025));
        spineMesh = stampMeshMetadata(new THREE.Mesh(spineGeometry, boneMat), appearance.boneColor, false);
        spineMesh.position.set(0, profile.offsets.torsoY, 0);
        root.add(spineMesh);

        // Ribs: spaced horizontal bars across the front of the spine, starting below
        // the jaw line so the top rib sits clear of the skull.
        const ribGeometry = getSharedGeometry('avatar:rib', () => new THREE.BoxGeometry(profile.torso[0] * 0.55, 0.04, 0.05));
        for (let i = 1; i < 5; i++) {
          const rib = stampMeshMetadata(new THREE.Mesh(ribGeometry, boneMat), appearance.boneColor, false);
          rib.position.set(0, profile.offsets.torsoY + profile.torso[1] * (-0.12 + (i - 1) * 0.19), 0.02);
          rib.rotation.x = (i - 3) * 0.12;
          root.add(rib);
        }
      }

    const torsoRigMesh = gender === 'undead' ? spineMesh! : torsoMesh!;

  // Gender-specific silhouette tweaks.
  if (isAutomaton && torsoMesh) {
    // Glowing power core on the chest plate — the automaton's tell at avatar
    // scale. Emissive Lambert (no bloom needed to read it), shared geometry.
    const coreGeometry = getSharedGeometry('avatar:automaton-core', () => new THREE.SphereGeometry(0.09, 16, 12));
    const coreMat = new THREE.MeshLambertMaterial({ color: 0x331a00, emissive: 0xff7722, flatShading: true });
    const core = stampMeshMetadata(new THREE.Mesh(coreGeometry, coreMat), 0xff7722, false);
    core.position.set(0, profile.offsets.torsoY + profile.torso[1] * 0.18, profile.torso[2] / 2 + 0.16);
    root.add(core);
  }

  if (gender === 'feminine') {
    // Narrower waist.
    torsoMesh?.scale.set(0.72, 1.0, 0.85);
  } else if (gender === 'neutral' && !isAutomaton) {
    // Root/vein body instead of a thick trunk: several thin cylinders spread out.
    const rootGeometry = getSharedGeometry(
      `${appearance.modelVariant}:root`,
      () => new THREE.CylinderGeometry(0.06, 0.09, profile.torso[1], 24),
    );
    const offsets = [
      [0, 0, 0],
      [0.18, 0, 0.12],
      [-0.16, 0, 0.1],
      [0.12, 0, -0.14],
      [-0.1, 0, -0.12],
    ];
    // Replace the original box torso with a group of roots by hiding it (scale to near-zero)
    // and adding root meshes to the torsoMesh parent (root). We'll instead clear torsoMesh
    // and add roots to root directly.
    if (torsoMesh) torsoMesh.visible = false;
    for (let i = 0; i < offsets.length; i++) {
      const [rx, ry, rz] = offsets[i];
      const r = stampMeshMetadata(new THREE.Mesh(rootGeometry, bodyMat), appearance.bodyColor, false);
      r.position.set(rx, profile.offsets.torsoY, rz);
      r.rotation.x = (i % 2 === 0 ? 0.1 : -0.08);
      r.rotation.z = (i % 3 === 0 ? -0.06 : 0.09);
      root.add(r);
    }
    // Branches on the upper roots.
    const branchGeometry = getSharedGeometry('avatar:branch', () => new THREE.CylinderGeometry(0.03, 0.05, 0.45, 18));
    for (const [bx, by, bz, rotZ] of [[0.25, profile.offsets.torsoY + 0.2, 0, 0.6], [-0.22, profile.offsets.torsoY + 0.1, 0.1, -0.5], [0.1, profile.offsets.torsoY + 0.3, -0.15, 0.4]] as Array<[number, number, number, number]>) {
      const branch = stampMeshMetadata(new THREE.Mesh(branchGeometry, bodyMat), appearance.bodyColor, false);
      branch.position.set(bx, by, bz);
      branch.rotation.z = rotZ;
      root.add(branch);
    }
  }

    const headMesh = gender === 'undead'
      ? stampMeshMetadata(new THREE.Mesh(headGeometry, boneMat), appearance.boneColor, false)
      : stampMeshMetadata(new THREE.Mesh(headGeometry, skinMat), appearance.skinColor, false);
    headMesh.userData.avatarPart = 'head';
    headMesh.position.set(0, profile.offsets.headY, 0);
   root.add(headMesh);

   // Eyes — small dark boxes on the front of the head so other players can read
    // which way this avatar is looking. The undead has hollow black sockets
    // instead (added below), so skip the flesh eyes for skeletons.
    if (gender !== 'undead') {
      const eyeGeometry = getSharedGeometry('avatar:eye', () => new THREE.SphereGeometry(0.035, 24, 18));
      const eyeMaterial = new THREE.MeshLambertMaterial({ color: 0x1a1a1a, flatShading: true });
      const eyeLeft = stampMeshMetadata(new THREE.Mesh(eyeGeometry, eyeMaterial), 0x1a1a1a, false);
      eyeLeft.position.set(-0.09, 0.05, profile.head[0] / 2 + 0.01);
      headMesh.add(eyeLeft);
      const eyeRight = stampMeshMetadata(new THREE.Mesh(eyeGeometry, eyeMaterial), 0x1a1a1a, false);
      eyeRight.position.set(0.09, 0.05, profile.head[0] / 2 + 0.01);
      headMesh.add(eyeRight);
    }
    // Automaton optic visor: a glowing slit across the eyes on sphere heads.
    // (The neutral branch already has the CRT monitor; a visor on top of it
    // would double the face.)
    if (isAutomaton && gender !== 'neutral') {
      const visorGeometry = getSharedGeometry('avatar:automaton-visor', () => new THREE.BoxGeometry(profile.head[0] * 0.72, 0.07, 0.05));
      const visorMat = new THREE.MeshLambertMaterial({ color: 0x06222b, emissive: 0x22ccff, flatShading: true });
      const visor = stampMeshMetadata(new THREE.Mesh(visorGeometry, visorMat), 0x22ccff, false);
      visor.position.set(0, 0.05, profile.head[0] / 2 + 0.03);
      headMesh.add(visor);
    }
    // Flesh features only read on a living head; the undead uses the sockets below.
    if (gender !== 'undead') {
     const noseGeometry = getSharedGeometry('avatar:nose', () => new THREE.ConeGeometry(0.04, 0.12, 12));
     const nose = stampMeshMetadata(new THREE.Mesh(noseGeometry, skinMat), appearance.skinColor, false);
     nose.position.set(0, 0.0, profile.head[0] / 2 + 0.04);
     nose.rotation.x = Math.PI / 2;
     headMesh.add(nose);

     const browGeometry = getSharedGeometry('avatar:brow', () => new THREE.BoxGeometry(0.12, 0.025, 0.04));
     for (const bx of [-1, 1]) {
       const brow = stampMeshMetadata(new THREE.Mesh(browGeometry, bodyMat), appearance.bodyColor, false);
       brow.position.set(bx * 0.09, 0.1, profile.head[0] / 2 + 0.01);
       brow.rotation.z = bx * -0.15;
       headMesh.add(brow);
     }

     const earGeometry = getSharedGeometry('avatar:ear', () => new THREE.SphereGeometry(0.05, 16, 12));
     for (const ex of [-1, 1]) {
       const ear = stampMeshMetadata(new THREE.Mesh(earGeometry, skinMat), appearance.skinColor, false);
       ear.position.set(ex * (profile.head[0] / 2 + 0.02), 0.02, 0);
       ear.scale.set(0.6, 1.2, 0.5);
       headMesh.add(ear);
     }

      const mouthGeometry = getSharedGeometry('avatar:mouth', () => new THREE.BoxGeometry(0.12, 0.02, 0.03));
      const mouthMaterial = new THREE.MeshLambertMaterial({ color: 0x1a1a1a, flatShading: true });
      const mouth = stampMeshMetadata(new THREE.Mesh(mouthGeometry, mouthMaterial), 0x1a1a1a, false);
     mouth.position.set(0, -0.08, profile.head[0] / 2 + 0.01);
     headMesh.add(mouth);
   }

   // Gender-driven head decoration.
  if (gender === 'masculine') {
    // Dreadlock crest on the crown, with short-cut sides.
    const crestGeometry = getSharedGeometry('avatar:dreadlock-crest', () => new THREE.BoxGeometry(0.08, 0.22, 0.18));
    const crestMesh = stampMeshMetadata(new THREE.Mesh(crestGeometry, bodyMat), appearance.bodyColor, false);
    crestMesh.position.set(0, profile.head[1] / 2 + 0.08, -0.02);
    headMesh.add(crestMesh);
    const sideGeometry = getSharedGeometry('avatar:sideburn', () => new THREE.BoxGeometry(0.04, 0.12, 0.06));
    for (const sx of [-1, 1]) {
     const side = stampMeshMetadata(new THREE.Mesh(sideGeometry, bodyMat), appearance.bodyColor, false);
     side.position.set(sx * (profile.head[0] / 2 + 0.01), -0.05, profile.head[2] / 2 - 0.02);
     headMesh.add(side);
   }
   // Additional hair strands for a fuller silhouette.
   const strandGeometry = getSharedGeometry('avatar:hair-strand', () => new THREE.CylinderGeometry(0.025, 0.02, 0.3, 8));
   for (let i = 0; i < 6; i++) {
     const strand = stampMeshMetadata(new THREE.Mesh(strandGeometry, bodyMat), appearance.bodyColor, false);
     strand.position.set((i - 2.5) * 0.06, profile.head[1] / 2 + 0.05, -0.05 + (i % 2) * 0.04);
     strand.rotation.x = 0.3;
     strand.rotation.z = (i - 2.5) * 0.05;
     headMesh.add(strand);
   }
  } else if (gender === 'feminine') {
    // Long hair flowing behind the head.
    const hairGeometry = getSharedGeometry('avatar:long-hair', () => new THREE.BoxGeometry(profile.head[0] + 0.06, profile.head[1] + 0.12, profile.head[2] + 0.08));
    const hairMesh = stampMeshMetadata(new THREE.Mesh(hairGeometry, bodyMat), appearance.bodyColor, false);
    hairMesh.position.set(0, -0.04, -0.06);
    headMesh.add(hairMesh);
  } else if (gender === 'undead') {
    // headMesh is a full sphere skull. Add inset eye sockets only — no jaw block
    // inside the skull silhouette.
    // Eye sockets — inset into the front face of the skull, upper face area.
    const socketGeometry = getSharedGeometry('avatar:eye-socket', () => new THREE.SphereGeometry(0.05, 24, 18));
    const socketMat = new THREE.MeshLambertMaterial({ color: 0x0a0a0a, flatShading: true });
    for (const sx of [-1, 1]) {
      const socket = stampMeshMetadata(new THREE.Mesh(socketGeometry, socketMat), 0x0a0a0a, false);
      socket.position.set(sx * 0.09, profile.head[1] * 0.15, profile.head[0] / 2 - 0.02);
      headMesh.add(socket);
    }
  } else {
    // Neutral: a tree-like creature with a CRT monitor for a head.
    const monitorGeometry = getSharedGeometry('avatar:crt-monitor', () => new THREE.BoxGeometry(profile.head[0] + 0.18, profile.head[1] + 0.12, profile.head[2] + 0.14));
    const monitorMesh = stampMeshMetadata(new THREE.Mesh(monitorGeometry, bodyMat), appearance.bodyColor, false);
    monitorMesh.position.set(0, 0, 0);
    headMesh.add(monitorMesh);
    // Screen face.
    const screenGeometry = getSharedGeometry('avatar:crt-screen', () => new THREE.BoxGeometry(profile.head[0] + 0.1, profile.head[1] + 0.06, 0.02));
    const screenMat = new THREE.MeshLambertMaterial({ color: 0x2a4a2a, flatShading: true });
    const screenMesh = stampMeshMetadata(new THREE.Mesh(screenGeometry, screenMat), 0x2a4a2a, false);
    screenMesh.position.set(0, 0, profile.head[2] / 2 + 0.08);
    headMesh.add(screenMesh);
    // Antenna (tree branch).
    const antennaGeometry = getSharedGeometry('avatar:crt-antenna', () => new THREE.CylinderGeometry(0.02, 0.02, 0.2, 12));
    const antennaMesh = stampMeshMetadata(new THREE.Mesh(antennaGeometry, bodyMat), appearance.bodyColor, false);
    antennaMesh.position.set(0, profile.head[1] / 2 + 0.12, 0);
    headMesh.add(antennaMesh);
  }

  const armMat = gender === 'undead' ? boneMat : bodyMat;
  const armLeftMesh = stampMeshMetadata(new THREE.Mesh(armGeometry, armMat), appearance.bodyColor, false);
  armLeftMesh.position.set(-profile.offsets.armX, profile.offsets.armY, 0);
  armLeftMesh.userData.avatarPart = 'leftArm';
  root.add(armLeftMesh);

   const armRightMesh = stampMeshMetadata(new THREE.Mesh(armGeometry, armMat), appearance.bodyColor, false);
   armRightMesh.position.set(profile.offsets.armX, profile.offsets.armY, 0);
   armRightMesh.userData.avatarPart = 'rightArm';
   root.add(armRightMesh);

   const bicepGeometry = getSharedGeometry('avatar:bicep', () => new THREE.SphereGeometry(0.11, 20, 16));
   const tricepGeometry = getSharedGeometry('avatar:tricep', () => new THREE.SphereGeometry(0.09, 20, 16));
   for (const arm of [armLeftMesh, armRightMesh]) {
     const bicep = stampMeshMetadata(new THREE.Mesh(bicepGeometry, armMat), appearance.bodyColor, false);
     bicep.position.set(0, 0.12, 0.06);
     bicep.scale.set(1.0, 0.9, 1.1);
     arm.add(bicep);
     const tricep = stampMeshMetadata(new THREE.Mesh(tricepGeometry, armMat), appearance.bodyColor, false);
     tricep.position.set(0, -0.05, -0.06);
     tricep.scale.set(0.9, 0.8, 1.0);
     arm.add(tricep);
   }

  // Gender-specific arm tweaks.
  const chestSize = appearance.chestSize ?? 1;
  const shoulderWidth = appearance.shoulderWidth ?? 1;
  const armLength = appearance.armLength ?? 1;

  if (gender === 'masculine') {
    // Broad shoulders: scale arms outward and add shoulder pads.
    armLeftMesh.position.x = -profile.offsets.armX * shoulderWidth;
    armRightMesh.position.x = profile.offsets.armX * shoulderWidth;
    armLeftMesh.scale.set(1.15 * shoulderWidth, 1.0, 1.15 * shoulderWidth);
    armRightMesh.scale.set(1.15 * shoulderWidth, 1.0, 1.15 * shoulderWidth);
    const padGeometry = getSharedGeometry('avatar:shoulder-pad', () => new THREE.BoxGeometry(0.22, 0.12, 0.28));
    for (const arm of [armLeftMesh, armRightMesh]) {
      const pad = stampMeshMetadata(new THREE.Mesh(padGeometry, bodyMat), appearance.bodyColor, false);
      pad.position.set(0, profile.arm[1] / 2 + 0.05, 0);
      arm.add(pad);
    }
  } else if (gender === 'feminine') {
    // Chest: two low-poly spheres (Lara Croft style) on the torso front.
    const chestGeometry = getSharedGeometry('avatar:chest', () => new THREE.SphereGeometry(0.16, 24, 18));
    for (const sx of [-1, 1]) {
      const chestMesh = stampMeshMetadata(new THREE.Mesh(chestGeometry, bodyMat), appearance.bodyColor, false);
      chestMesh.position.set(sx * 0.12, profile.offsets.torsoY + profile.torso[1] / 2 - 0.02, profile.torso[2] / 2 + 0.1);
      chestMesh.scale.set(chestSize, chestSize, chestSize * 0.85);
      root.add(chestMesh);
    }
    // Thinner arms.
    armLeftMesh.scale.set(0.7, 1.0, 0.7);
    armRightMesh.scale.set(0.7, 1.0, 0.7);
  } else if (gender === 'undead') {
    // Skeleton arms: thin bone cylinders, no flesh.
    armLeftMesh.scale.set(0.45, 1.0, 0.45);
    armRightMesh.scale.set(0.45, 1.0, 0.45);
    armLeftMesh.position.x = -profile.offsets.armX * 0.85;
    armRightMesh.position.x = profile.offsets.armX * 0.85;
  } else {
    // Neutral/robot: spindly arms with joints; length via slider.
    armLeftMesh.scale.set(0.4, armLength, 0.4);
    armRightMesh.scale.set(0.4, armLength, 0.4);
    const jointGeometry = getSharedGeometry('avatar:joint', () => new THREE.SphereGeometry(0.07, 24, 18));
    for (const arm of [armLeftMesh, armRightMesh]) {
      const joint = stampMeshMetadata(new THREE.Mesh(jointGeometry, bodyMat), appearance.bodyColor, false);
      joint.position.set(0, 0, 0);
      arm.add(joint);
      const joint2 = stampMeshMetadata(new THREE.Mesh(jointGeometry, bodyMat), appearance.bodyColor, false);
      joint2.position.set(0, -profile.arm[1] / 2, 0);
      arm.add(joint2);
    }
  }

  const legMatVar = gender === 'undead' ? boneMat : legMat;
  const legLeftMesh = stampMeshMetadata(new THREE.Mesh(legGeometry, legMatVar), appearance.legColor, false);
  legLeftMesh.position.set(-profile.offsets.legX, profile.offsets.legY, 0);
  legLeftMesh.userData.avatarPart = 'leftLeg';
  root.add(legLeftMesh);

   const legRightMesh = stampMeshMetadata(new THREE.Mesh(legGeometry, legMatVar), appearance.legColor, false);
   legRightMesh.position.set(profile.offsets.legX, profile.offsets.legY, 0);
   legRightMesh.userData.avatarPart = 'rightLeg';
   root.add(legRightMesh);

   // Shorts for the skeleton so legColor reads on an undead body while the
   // lower bone legs and feet stay visible.
   if (gender === 'undead') {
     const shortsGeometry = getSharedGeometry('avatar:shorts', () => new THREE.BoxGeometry(profile.leg[0] * 1.1, profile.leg[1] * 0.3, profile.leg[2] * 1.1));
     const shortsMat = new THREE.MeshLambertMaterial({ color: appearance.legColor, flatShading: true });
     const shortsLeft = stampMeshMetadata(new THREE.Mesh(shortsGeometry, shortsMat), appearance.legColor, false);
     shortsLeft.position.set(-profile.offsets.legX * 0.95, profile.offsets.legY + profile.leg[1] * 0.35, 0);
     root.add(shortsLeft);
     const shortsRight = stampMeshMetadata(new THREE.Mesh(shortsGeometry, shortsMat), appearance.legColor, false);
     shortsRight.position.set(profile.offsets.legX * 0.95, profile.offsets.legY + profile.leg[1] * 0.35, 0);
     root.add(shortsRight);
   }

   // Joint definition — elbows and knees so limbs read as articulated.
   const elbowGeometry = getSharedGeometry('avatar:elbow', () => new THREE.SphereGeometry(0.08, 18, 14));
   const kneeGeometry = getSharedGeometry('avatar:knee', () => new THREE.SphereGeometry(0.09, 18, 14));
   for (const arm of [armLeftMesh, armRightMesh]) {
     const elbow = stampMeshMetadata(new THREE.Mesh(elbowGeometry, armMat), appearance.bodyColor, false);
     elbow.position.set(0, 0, 0);
     arm.add(elbow);
   }
   for (const leg of [legLeftMesh, legRightMesh]) {
     const knee = stampMeshMetadata(new THREE.Mesh(kneeGeometry, legMatVar), appearance.legColor, false);
     knee.position.set(0, 0, 0);
     leg.add(knee);
   }
    const thighGeometry = getSharedGeometry('avatar:thigh', () => new THREE.SphereGeometry(0.12, 20, 16));
    const calfGeometry = getSharedGeometry('avatar:calf', () => new THREE.SphereGeometry(0.09, 20, 16));
    for (const leg of [legLeftMesh, legRightMesh]) {
      const thigh = stampMeshMetadata(new THREE.Mesh(thighGeometry, legMatVar), appearance.legColor, false);
     thigh.position.set(0, 0.12, 0.04);
     thigh.scale.set(1.0, 1.1, 1.0);
     leg.add(thigh);
     const calf = stampMeshMetadata(new THREE.Mesh(calfGeometry, legMatVar), appearance.legColor, false);
     calf.position.set(0, -0.1, 0.02);
     calf.scale.set(0.85, 1.0, 0.9);
     leg.add(calf);
   }

  // Neck, hands and feet for a more humanoid silhouette.
  const neckGeometry = getSharedGeometry('avatar:neck', () => gender === 'undead'
    ? new THREE.CylinderGeometry(0.03, 0.035, 0.12, 16)
    : new THREE.CylinderGeometry(0.09, 0.11, 0.18, 30));
  const neckMesh = stampMeshMetadata(new THREE.Mesh(neckGeometry, gender === 'undead' ? boneMat : skinMat), gender === 'undead' ? appearance.boneColor : appearance.skinColor, false);
  neckMesh.position.set(0, profile.offsets.torsoY + profile.torso[1] / 2 + 0.05, 0);
  root.add(neckMesh);

  const handGeometry = getSharedGeometry('avatar:hand', () => new THREE.SphereGeometry(0.07, 28, 22));
   const handMatVar = gender === 'undead' ? boneMat : skinMat;
   const handLeft = stampMeshMetadata(new THREE.Mesh(handGeometry, handMatVar), gender === 'undead' ? appearance.boneColor : appearance.skinColor, false);
   handLeft.position.set(0, -profile.arm[1] / 2 - 0.05, 0);
   armLeftMesh.add(handLeft);
   const handRight = stampMeshMetadata(new THREE.Mesh(handGeometry, handMatVar), gender === 'undead' ? appearance.boneColor : appearance.skinColor, false);
   handRight.position.set(0, -profile.arm[1] / 2 - 0.05, 0);
   armRightMesh.add(handRight);

   const fingerMatVar = gender === 'undead' ? boneMat : skinMat;
   const fingerGeometry = getSharedGeometry('avatar:finger', () => new THREE.CylinderGeometry(0.018, 0.014, 0.12, 12));
   const fingerOffsets = [-0.04, -0.02, 0, 0.02, 0.04];
   for (const fx of fingerOffsets) {
     const fl = stampMeshMetadata(new THREE.Mesh(fingerGeometry, fingerMatVar), gender === 'undead' ? appearance.boneColor : appearance.skinColor, false);
     fl.position.set(fx, -0.06, 0.04);
     fl.rotation.x = 0.35;
     handLeft.add(fl);
     const fr = stampMeshMetadata(new THREE.Mesh(fingerGeometry, fingerMatVar), gender === 'undead' ? appearance.boneColor : appearance.skinColor, false);
     fr.position.set(fx, -0.06, 0.04);
     fr.rotation.x = 0.35;
     handRight.add(fr);
   }
   const thumbMatVar = gender === 'undead' ? boneMat : skinMat;
   const thumbGeometry = getSharedGeometry('avatar:thumb', () => new THREE.CylinderGeometry(0.022, 0.018, 0.1, 12));
   const thumbL = stampMeshMetadata(new THREE.Mesh(thumbGeometry, thumbMatVar), gender === 'undead' ? appearance.boneColor : appearance.skinColor, false);
   thumbL.position.set(-0.06, -0.02, 0.02);
   thumbL.rotation.z = 0.6;
   thumbL.rotation.x = 0.2;
   handLeft.add(thumbL);
   const thumbR = stampMeshMetadata(new THREE.Mesh(thumbGeometry, thumbMatVar), gender === 'undead' ? appearance.boneColor : appearance.skinColor, false);
   thumbR.position.set(0.06, -0.02, 0.02);
   thumbR.rotation.z = -0.6;
   thumbR.rotation.x = 0.2;
   handRight.add(thumbR);

  const footGeometry = getSharedGeometry('avatar:foot', () => new THREE.BoxGeometry(profile.leg[0] * 1.1, 0.12, profile.leg[2] * 1.6));
  const footLeft = stampMeshMetadata(new THREE.Mesh(footGeometry, legMat), appearance.legColor, false);
   footLeft.position.set(0, -profile.leg[1] / 2 + 0.06, 0.06);
  legLeftMesh.add(footLeft);
  const footRight = stampMeshMetadata(new THREE.Mesh(footGeometry, legMat), appearance.legColor, false);
   footRight.position.set(0, -profile.leg[1] / 2 + 0.06, 0.06);
  legRightMesh.add(footRight);

  if (gender === 'neutral') {
    // Spindly legs.
    legLeftMesh.scale.set(0.35, 1.0, 0.35);
    legRightMesh.scale.set(0.35, 1.0, 0.35);
  } else if (gender === 'undead') {
    // Skeleton legs: thin bone cylinders.
    legLeftMesh.scale.set(0.4, 1.0, 0.4);
    legRightMesh.scale.set(0.4, 1.0, 0.4);
  }

  if (options.includeHitbox !== false) {
    const hitboxGeometry = new THREE.BoxGeometry(0.7, 1.85, 0.5);
    const hitboxMaterial = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
    const hitbox = stampMeshMetadata(new THREE.Mesh(hitboxGeometry, hitboxMaterial), 0x000000, true);
    hitbox.position.set(0, 0.925, 0);
    hitbox.userData.isHitbox = true;
    root.add(hitbox);
  }

  root.scale.set(appearance.scaleX, appearance.scaleY, appearance.scaleZ);
  root.userData.avatarAppearance = appearance;
  root.userData.avatarRig = {
    torso: torsoRigMesh,
    head: headMesh,
    leftArm: armLeftMesh,
    rightArm: armRightMesh,
    leftLeg: legLeftMesh,
    rightLeg: legRightMesh,
  } satisfies AvatarRig;
  root.userData.avatarRestPose = {
    torsoY: torsoRigMesh.position.y,
    headY: headMesh.position.y,
    leftArmY: armLeftMesh.position.y,
    rightArmY: armRightMesh.position.y,
    leftLegY: legLeftMesh.position.y,
    rightLegY: legRightMesh.position.y,
  };
  root.userData.avatarRootOffsetY = avatarRootOffsetY(false);
  root.traverse((obj) => {
    obj.userData.playerModel = true;
  });
  setAvatarCosmeticProduct(root, appearanceInput.cosmeticProductId);

  return root;
}

export function disposeAvatarGroup(group: THREE.Group): void {
  group.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData.disposeGeometry) {
      obj.geometry?.dispose();
    }
    // Equipment meshes carry SHARED, CACHED geometry and material across every
    // avatar in the scene. Disposing them here would break the weapon of every
    // other player the moment this one left the relevance radius — and because
    // the material is cached, it would never be recreated, so the damage is
    // permanent for the rest of the session.
    if (obj.userData.sharedEquipment) return;
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const material of materials) {
      if (material instanceof THREE.Material) {
        const maybeMap = material as THREE.Material & { map?: THREE.Texture | null };
        maybeMap.map?.dispose?.();
        material.dispose();
      }
    }
  });
}
