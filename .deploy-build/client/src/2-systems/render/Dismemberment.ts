/**
 * DISMEMBERMENT — a body part that leaves the body, with no mesh swap and no load.
 *
 * WHAT CHANGED, AND WHY IT IS THE SAME FILE
 * -----------------------------------------
 * This started as "cut the head off when the mob dies". That was wrong twice over,
 * and both mistakes were visible:
 *
 *   1. It cut the head off EVERY death, including the ones where the player never
 *      touched the head. The part that survived on screen after the body had gone
 *      was a single grey box, so the whole death animation read as "the model broke".
 *   2. It fired from `updateDeathFeedback`, which has no idea where the shot came
 *      from and cannot know which part was hit. There was one hit volume on the mob
 *      — a single 0.42 m sphere at chest height — and no per-limb geometry at all.
 *
 * So the module keeps everything that worked (the pool, the own-material rule, the
 * ground chain, the deferred removal) and changes the QUESTION it answers, from
 * "which part is being detached?" to "which part did the shot hit?".
 * `dismemberLimb` takes a limb id; `resolveLimbAtHit` produces it from the impact
 * point. The death no longer detaches anything at all.
 *
 * WHY NOT A GPU VERTEX-MASK DISCARD
 * ---------------------------------
 * The reference approach stamps an 8-bit group id into every vertex of a skinned
 * mesh and writes a bitmask into the instance data, then throws the masked
 * vertices past the far plane in the vertex shader. That is the right technique for
 * THIS art, and it is not available here: the mobs are not skinned. They are
 * procedural composites — `createDummyPrefabObject` builds a Group of boxes, and
 * the skull is a child mesh inside it. There is no vertex buffer carrying a group
 * id, so there is nothing to mask.
 *
 * Which is why this works on the structure the art actually has. Every part is
 * already its own `THREE.Mesh` with its own geometry, so "cutting it off" is hiding
 * that mesh and putting an identical one somewhere else in the world. No pipeline
 * stall, no new shader, no second draw-call scheme — and it works today rather than
 * the day the art moves to skinned `.glb`s. Should that day arrive, this becomes the
 * fallback and the mask path becomes the fast one.
 *
 * THE DISPOSAL HAZARD, WHICH IS THE WHOLE REASON FOR THE POOL'S OWN MATERIAL
 * ---------------------------------------------------------------------------
 * Each mob's materials are created per prefab and flagged `perEntityMaterial`,
 * because `HitFlash` writes to them and a shared GLTF material must not be flashed.
 * That means the material belongs to the mob and is disposed with it. A detached arm
 * that held a reference to the source material would therefore be rendering with a
 * disposed material within a second — and it would look like a shading bug, not like
 * a lifetime bug, because the geometry, the transform and the draw call are all
 * still perfectly valid.
 *
 * So every pooled part owns its own material, configured to match, and never
 * touches the mob's. The geometry IS shared: `sharedBodyGeometry` caches one
 * `BufferGeometry` per proportion key and disposes it only with the renderer, so
 * holding that reference across a mob's death is safe by construction.
 */

import * as THREE from 'three';
import { TerrainHeightProvider } from '@engine/0-foundation/foundation/TerrainHeightProvider';

/**
 * `userData` key marking a mesh as detachable.
 *
 * A TAG and not a name lookup. The prefab builds a flat list of children in which
 * the skull, the jaw, the brow and two eyes sit within centimetres of each other, so
 * "the first mesh above the neck" or "the mesh named head" is a guess — and a guess
 * that returns the brow produces a decapitation with the eyebrows still on the
 * corpse.
 */
export const DISMEMBER_TAG = 'dismemberPart';

/**
 * `userData` key naming WHICH limb a detachable mesh belongs to, as a string.
 *
 * This is what makes a limb one object instead of several. A decapitation has to
 * take the skull, the jaw, the brow and both eyes with it, and without an id they
 * would be four independent cuts — four separate launch vectors, four separate
 * lifetimes, and a jaw left on the stump because the shot resolved to the skull.
 * The id is what lets one call say "the left arm" and get the whole arm.
 *
 * A STRING rather than an enum index, because the values are written in a
 * different module (`EntityRenderer`, building the prefab) from the one that reads
 * them. An enum would make the art module import this one, which is the dependency
 * direction this file exists to avoid.
 */
export const DISMEMBER_LIMB_ID_TAG = 'dismemberLimbId';

/**
 * The limb ids the prefab publishes.
 *
 * Named constants rather than inline strings at every tag site, because a typo in a
 * `userData` key is invisible: the mesh is built, it animates, it takes damage, and
 * it simply never detaches. A misspelled id here fails the same way, so the values
 * are spelled once.
 */
export const LIMB_HEAD = 'head';
export const LIMB_LEFT_ARM = 'leftArm';
export const LIMB_RIGHT_ARM = 'rightArm';
export const LIMB_LEFT_LEG = 'leftLeg';
export const LIMB_RIGHT_LEG = 'rightLeg';

/** How far, in seconds, a severed head lives before it is retired. */
const DEFAULT_LIFETIME = 6;

/**
 * Bounces before a head stops moving.
 *
 * One, not two. A skull that pings twice reads as a rubber ball; one bounce and
 * then it rolls to a stop is what a heavy object does. Loot uses two because a coin
 * bag is a light bag — the numbers differ because the objects differ, and using
 * one shared constant for both would mean one of them is wrong.
 */
const BOUNCE_LIMIT = 1;

/** Restitution. Lower than the loot's 0.35: bone and soil do not bounce. */
const RESTITUTION = 0.18;

/** Horizontal speed kept across the bounce. */
const FRICTION = 0.55;

/** Below this impact speed the head stops rather than hopping. */
const MIN_BOUNCE_SPEED = 0.7;

const GRAVITY = 9.8;

/**
 * Vertical launch speed, m/s.
 *
 * Higher than the loot spill's: a limb comes off with the swing behind it, while a
 * coin bag trickles out. About 0.8 m of rise and 1.3 s of air time, which is long
 * enough to read the arc against the body it left.
 */
const LAUNCH_UP = 3.9;

/** Planar launch speed, m/s. */
const LAUNCH_PLANAR = 1.6;

/** Tumble rates, rad/s. A limb that only translates looks like a sliding prop. */
const SPIN_X = 7.5;
const SPIN_Z = 5.5;

/** How far it sinks into the ground while resting, m/s. */
const SINK_SPEED = 0.35;

export type DismembermentGroundSampler = (x: number, z: number) => number;

interface DetachedPart {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  /** Rotates while in flight; the body already gave it its own heading. */
  age: number;
  /**
   * The floor under this part when no sampler answers.
   *
   * `NaN` means "not known", and unknown means the part keeps falling and is
   * retired on its lifetime rather than resting in mid-air.
   */
  localGroundY: number;
  bounces: number;
  resting: boolean;
  active: boolean;
}

function makeRecord(): DetachedPart {
  return {
mesh: null as unknown as THREE.Mesh,
  vx: 0, vy: 0, vz: 0,
  localGroundY: Number.NaN,
  age: 0,
    bounces: 0,
    resting: false,
    active: false,
  };
}

const parts: DetachedPart[] = [];
for (let i = 0; i < 32; i++) parts.push(makeRecord());

/**
 * The pool. Each entry owns its material FOREVER, which is the point — see the
 * disposal hazard above. Reused meshes are never disposed, only re-parented.
 */
const freeMeshes: THREE.Mesh[] = [];

let nextSlot = 0;
let liveCount = 0;
let retiredTotal = 0;
let groundSampler: DismembermentGroundSampler | null = null;

const scratchWorld = new THREE.Vector3();
const scratchLocal = new THREE.Vector3();
const scratchHitPoint = new THREE.Vector3();
const scratchQuaternion = new THREE.Quaternion();

/**
 * The bone material every pooled part wears.
 *
 * Matches `createDummyPrefabObject`'s `headMaterial` in GEOMETRY and deliberately
 * not in colour. That material is a pale tan with a warm emissive, which on a
 * living head reads as bone. Detached, it reads as a WHITE CUBE — the thing it is
 * made of is a box either way, and a bright box lying in the grass where an enemy
 * just got shot reads like a dropped prop rather than like remains. The observable
 * symptom was a player reporting "there's a white cube where I killed something".
 *
 * So: darker, more saturated, and with the emissive GONE. A detached part is lit by
 * the same sun as everything else; a self-lit one is what made it read as an object
 * rather than as remains. Emissive was never needed here anyway — nothing lights a
 * severed limb that the scene does not.
 *
 * This is also what makes a detached ARM acceptable where a detached head was not.
 * The colour problem was reported against the head because the head was the only
 * thing that ever came off, and it came off on every kill. On a limb, and only on a
 * limb the player actually shot, the darker material reads as what it is instead of
 * as a rendering error — the same object in a different context is allowed to look
 * different, and that is the whole argument for driving this off the hit rather than
 * off the death.
 *
 * Emptiness of emissive is also what keeps this independent of the mob's material,
 * which is the actual reason the pool owns a material at all. See the disposal
 * hazard at the top of this file.
 */
function makeBoneMaterial(): THREE.MeshPhongMaterial {
  return new THREE.MeshPhongMaterial({
    // Bone grey with enough warmth to read as remains and enough darkness to read
    // as an object with a surface, rather than as a white cutout.
    color: 0x8c7a63,
    emissive: 0x000000,
    flatShading: true,
    // Slightly self-shadowing so the box reads as a solid from any angle rather
    // than as a flat silhouette when the sun is behind it.
    shininess: 4,
  });
}

function acquireMesh(geometry: THREE.BufferGeometry): THREE.Mesh {
  const recycled = freeMeshes.pop();
  if (recycled) {
    recycled.geometry = geometry;
    recycled.visible = true;
    recycled.scale.set(1, 1, 1);
    recycled.quaternion.identity();
    return recycled;
  }
  return new THREE.Mesh(geometry, makeBoneMaterial());
}

function releaseMesh(mesh: THREE.Mesh): void {
  // Detached from whatever it was parented to, and never disposed: the material
  // belongs to the pool and the geometry to the renderer's shared cache.
  if (mesh.parent) mesh.parent.remove(mesh);
  mesh.visible = false;
  if (freeMeshes.length < 32) freeMeshes.push(mesh);
}

/** Wire the ground the heads bounce off. Null falls back to a flat plane. */
export function setDismembermentGround(sampler: DismembermentGroundSampler | null): void {
  groundSampler = sampler;
}

/**
 * Cut one limb off a body and put it in the world.
 *
 * @param root The body root to search for tagged meshes under. Usually the mob's
 *   mesh — the tagged parts are nested inside it, and a search of `root`'s whole
 *   subtree is what makes this work regardless of which group they hang off.
 * @param container Where the detached parts are added. Normally an ancestor of the
 *   body, so a part is in the same coordinate space as everything else nearby and
 *   inherits the same visibility rules.
 * @param directionX/Z Unit-ish planar direction the blow came from. The limb goes
 *   the OTHER way, because it is being knocked off rather than thrown.
 * @param groundY The ground height under the body at the moment of the cut. See
 *   below for why this is passed in rather than sampled.
 * @param limbId Which limb. Every mesh carrying this id comes off together, which
 *   is what makes a head a head rather than a skull with a jaw left on the stump.
 * @returns how many parts were detached. Zero means the body had no mesh with that
 *   limb id — a mesh type with no tags on it, most likely.
 */
export function dismemberLimb(
  root: THREE.Object3D | null | undefined,
  container: THREE.Object3D | null | undefined,
  directionX: number,
  directionZ: number,
  /**
   * The ground height under the body at the moment of the cut.
   *
   * PASSED IN RATHER THAN SAMPLED, and this is the third attempt at getting this
   * right, so the reasoning is worth having in one place.
   *
   * A prefab mob's origin is at its SOLE — `createDummyPrefabObject` anchors the
   * legs so the sole sits exactly on the model's origin. The mesh's own world `y`
   * is therefore the ground the mob is standing on, available at the instant of the
   * hit with no sampler, no provider and no mode-specific wiring at all.
   *
   * Both samplers were tried first and both fail in practice. The collision
   * authority is injected per mode and answers nothing in the horde arena; and
   * `TerrainHeightProvider` is only ever installed by the AURELIA FRONTIER world
   * builder, so in every other mode its base provider is null. The symptom of both
   * failures was the same — a severed part hanging in mid-air where the enemy had
   * been standing, which reads as a broken mob rather than as debris.
   *
   * It is stored per part as a local floor rather than used for the whole flight,
   * because a part that rolls two metres should meet the ground it rolled onto. If
   * a sampler IS wired and answers, it wins; this is the floor of last resort.
   */
  groundY: number = Number.NaN,
  limbId: string = LIMB_HEAD,
): number {
  if (!root || !container) return 0;

  // Normalised so the caller's direction does not scale the arc: a caller passing
  // an un-normalised delta would fling the limb to the horizon, and one passing
  // (0,0) would drop it straight down.
  let dx = Number.isFinite(directionX) ? directionX : 0;
  let dz = Number.isFinite(directionZ) ? directionZ : 0;
  const length = Math.hypot(dx, dz);
  if (length > 1e-4) {
    dx /= length;
    dz /= length;
  } else {
    // No direction supplied: pick one deterministically off the object's own
    // position, so two limbs cut at the same spot do not leave identically.
    const seed = Math.floor(root.position.x * 131 + root.position.z * 17 + 1000);
    const angle = ((seed % 360) / 360) * Math.PI * 2;
    dx = Math.cos(angle);
    dz = Math.sin(angle);
  }

  // Tag-based, and only the SUBTREE: a search of the container would find every
  // other mob's limbs in the scene.
  //
  // `visible` IS the "already taken" flag, and the filter is load-bearing. A
  // detached limb stays in the subtree with its tag intact and `visible = false`, so
  // without this check the second shot at the same mob detaches the SAME limb a
  // second time — a second pool mesh, a second launch vector, a second lifetime —
  // and a shotgun blast at point-blank range puts eight copies of one arm in the
  // air at once. Nothing downstream can tell the difference, because by then the
  // tags are all it has.
  //
  // It also means a limb is spent by the first hit, which is the honest model: an
  // arm has one shoulder.
  const tagged: THREE.Mesh[] = [];
  root.traverse((child) => {
    const object = child as THREE.Mesh;
    if (!object.visible) return;
    if (!object.userData) return;
    if (object.userData[DISMEMBER_TAG] !== true) return;
    if (object.userData[DISMEMBER_LIMB_ID_TAG] !== limbId) return;
    tagged.push(object);
  });
  if (tagged.length === 0) return 0;

  let detached = 0;
  for (const source of tagged) {
    const record = acquireRecord();
    if (!record) break;

    source.getWorldPosition(scratchWorld);
    // Into the container's space. Added as a child of `container`, so its
    // position is container-local — parenting without this conversion is the bug
    // that puts every severed part at the world origin.
    scratchLocal.copy(scratchWorld);
    container.worldToLocal(scratchLocal);

    const mesh = acquireMesh(source.geometry as THREE.BufferGeometry);
    mesh.position.copy(scratchLocal);
    // The part keeps the body's own rotation, so a mob that was facing away does
    // not leave its arm facing the camera.
    mesh.quaternion.copy(source.getWorldQuaternion(scratchQuaternion));
    container.add(mesh);

    // Backwards along the blow, plus a little per-part scatter so a skull and a
    // jaw do not travel as one rigid object.
    const scatter = 1 + detached * 0.18;
    record.mesh = mesh;
    record.vx = -dx * LAUNCH_PLANAR * scatter;
    record.vz = -dz * LAUNCH_PLANAR * scatter;
    record.vy = LAUNCH_UP * scatter;
    record.localGroundY = Number.isFinite(groundY) ? groundY : Number.NaN;
    record.age = 0;
    record.bounces = 0;
    record.resting = false;
    record.active = true;
    liveCount += 1;

    // Hidden rather than removed: it shares its geometry with the pool's next
    // user, and removing it would also remove it from the body's silhouette for
    // good — which is the point, but it has to be VISIBLE that it is gone.
    source.visible = false;
    detached += 1;
  }

  return detached;
}

function acquireRecord(): DetachedPart | null {
  for (let i = 0; i < parts.length; i++) {
    const candidate = parts[(nextSlot + i) % parts.length];
    if (!candidate.active) {
      nextSlot = (nextSlot + i + 1) % parts.length;
      return candidate;
    }
  }
  return null;
}

/**
 * Which limb did a shot at this world point hit?
 *
 * This is the function that did not exist, and its absence is why the module could
 * only ever answer "head, on every death". There was one hit volume on a mob — a
 * 0.42 m sphere at chest height — and no way to ask which part of the composite a
 * point belonged to.
 *
 * THE ANSWER IS READ OFF THE MESH, NOT OFF A TABLE
 * -------------------------------------------------
 * The obvious alternative is a hand-written table of limb volumes, and it is wrong
 * twice over. It duplicates the proportions the art already owns
 * (`BODY_PROPORTIONS` is where leg length and head centre come from), so it drifts
 * the moment the art changes; and a 2.2x `TANK_BRUTE` would need a second table,
 * because a volume in model units is not a volume in world units.
 *
 * Instead: put the impact point into each tagged mesh's own local space and ask the
 * geometry whether it contains the point. The bounds come from the geometry the art
 * already built, they scale with the mesh for free, and a mesh that is added to the
 * prefab later is covered without touching this file.
 *
 * ONE SHARED `THREE.Vector3` for the whole traversal, and no `THREE.Box3` of our
 * own: the boxes come from `geometry.boundingBox`, which the art already computed
 * for us and which is correct at any body scale. `Box3.copy().setFromObject()` would
 * allocate a box per candidate and would also test against the mesh's WORLD box,
 * which is not what is wanted — the point has to be tested against the mesh's LOCAL
 * bounds so that a rotated limb pivot needs no extra maths.
 *
 * Returns `null` for "nothing was hit", which is the honest answer when the point is
 * inside the mob's collision sphere but outside every detachable mesh: the torso
 * and the waist carry no limb id, so a chest shot has nothing to take off and the
 * caller should not invent one.
 */
export function resolveLimbAtHit(
  root: THREE.Object3D | null | undefined,
  worldX: number,
  worldY: number,
  worldZ: number,
): string | null {
  if (!root) return null;
  if (!Number.isFinite(worldX) || !Number.isFinite(worldY) || !Number.isFinite(worldZ)) return null;

  scratchLocal.set(worldX, worldY, worldZ);

  let hit: string | null = null;
  root.traverse((child) => {
    if (hit !== null) return;
    const object = child as THREE.Mesh;
    // Same filter as `dismemberLimb`, and for the same reason: a limb that has
    // already been taken is invisible, and an invisible limb must not answer. The
    // two functions are the read and the write of one state machine, and the
    // `visible` flag is that state.
    if (!object.visible) return;
    const data = object.userData;
    if (!data || data[DISMEMBER_TAG] !== true) return;

    const limbId = data[DISMEMBER_LIMB_ID_TAG];
    if (typeof limbId !== 'string' || limbId.length === 0) return;

    const geometry = object.geometry as THREE.BufferGeometry | undefined;
    if (!geometry) return;
    // The geometries are shared across every mob of this proportion, so the bound
    // is computed once and then lives on the shared object for the rest of the
    // session. `computeBoundingBox` early-outs if the box is already there, so this
    // is not a per-shot cost after the first one.
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box) return;

    // The point must be expressed in the MESH's own space, which is what makes a
    // rotated limb pivot work without any extra maths: `worldToLocal` applies the
    // mesh's inverse world matrix, so a leg hanging forward at 40 degrees is tested
    // against its unrotated box in its own frame.
    //
    // `updateWorldMatrix` FIRST, and this is not defensive. `matrixWorld` is written
    // by the renderer, and this runs from a damage callback — which fires during the
    // shot, before anything has rendered this frame. So the matrix it would read is
    // last frame's pose, and a mob walking at 0.07 m a frame has already moved by
    // the time we test a box only 0.26 m across. Near a box edge that is the
    // difference between the right limb and no limb at all. Updating explicitly
    // costs a matrix multiply per tagged mesh on a shot, which is not a cost.
    object.updateWorldMatrix(true, false);
    scratchHitPoint.copy(scratchLocal);
    object.worldToLocal(scratchHitPoint);
    if (box.containsPoint(scratchHitPoint)) hit = limbId;
  });

  return hit;
}

/**
 * Every limb id this mesh carries, for a console census or a test.
 *
 * Distinct values rather than a count of tagged meshes: the head is five meshes
 * carrying one id, and "how many limb ids" is the question anyone actually asks.
 */
export function listLimbs(root: THREE.Object3D | null | undefined): string[] {
  if (!root) return [];
  const found: string[] = [];
  root.traverse((child) => {
    const object = child as THREE.Mesh;
    if (!object.visible) return;
    const data = object.userData;
    if (!data || data[DISMEMBER_TAG] !== true) return;
    const limbId = data[DISMEMBER_LIMB_ID_TAG];
    if (typeof limbId === 'string' && limbId.length > 0 && !found.includes(limbId)) found.push(limbId);
  });
  return found;
}

/**
 * Integrate every live part and retire the finished ones.
 *
 * Called once per frame from `DummyEnemySystem.update()`, ABOVE its
 * `dummies.size === 0` guard. That placement is not incidental and has already been
 * got wrong twice:
 *
 *   - It lived at the end of the mob visual synchroniser's `sync()`, on the argument
 *     that this was "the one per-frame hook that runs whether or not any mob is
 *     alive". That is backwards: `sync()` sits behind that guard, so it runs on
 *     every frame that HAS a mob and on none that has not — while a severed part is
 *     designed to outlive the mob that produced it. Symptom: a head frozen in
 *     mid-air.
 *   - Then it was removed along with the death-driven decapitation, and the empty
 *     space was left as a comment explaining that there was nothing left to tick.
 *
 * A limb now outlives its mob again — the mob is not destroyed by the hit that took
 * its arm — so the guard is live a second time and the tick goes back above it.
 */
export function updateDismemberments(dt: number): void {
  if (liveCount === 0) return;
  if (!Number.isFinite(dt) || dt <= 0) return;
  const step = Math.min(dt, 0.1);

  for (let i = 0; i < parts.length; i++) {
    const record = parts[i];
    if (!record.active) continue;
    record.age += step;

    // The container this head was parented into can be destroyed under it by a
    // mode change. An orphaned mesh has no parent, and integrating its transform
    // would be work for something nobody can see — so it is retired here rather
    // than waiting out a six-second lifetime in a world that no longer exists.
    if (!record.mesh.parent) {
      retire(record);
      continue;
    }

    if (record.resting) {
      // Sinking, not hovering: a head that stops dead on the ground reads as an
      // object that was switched off.
      record.mesh.position.y -= SINK_SPEED * step;
      if (record.age >= DEFAULT_LIFETIME) retire(record);
      continue;
    }

    // Semi-implicit Euler, same form as the loot spill.
    record.vy -= GRAVITY * step;
    record.mesh.position.x += record.vx * step;
    record.mesh.position.y += record.vy * step;
    record.mesh.position.z += record.vz * step;
    record.mesh.rotation.x += SPIN_X * step;
    record.mesh.rotation.z += SPIN_Z * step;

    if (!Number.isFinite(record.mesh.position.y)) {
      retire(record);
      continue;
    }

    const ground = resolveGround(record.mesh.position.x, record.mesh.position.z, record.localGroundY);
    // NO GROUND IS NOT THE SAME AS A FLOOR AT THE SPAWN HEIGHT.
    //
    // The fallback here used to be `flatY`, the height the head detached at — which
    // is a bug wearing a sensible-looking default. A head comes off at roughly
    // 1.8 m, so "no terrain information" resolved to "the ground is 1.8 m up" and
    // the head stopped dead in mid-air at chest height. It did not hover because of
    // the launch impulse; it hovered because it was told the floor was where it
    // started, and the reported symptom was a head floating where the enemy died.
    //
    // The loot spill's flat fallback is correct and this one was not, and the
    // difference is worth stating: a coin bag spawns ON the ground, so its spawn
    // height IS the ground. A head spawns where the neck is.
    //
    // So an unknown ground is reported as unknown, and an unknown ground means the
    // part keeps falling and is retired on its lifetime instead. A head that
    // vanishes is a bug nobody will remember; a head that hangs in the air is the
    // kind of thing that gets the whole build distrusted.
    if (ground !== null && record.mesh.position.y <= ground) {
      record.mesh.position.y = ground;
      record.bounces += 1;
      const rebound = -record.vy * RESTITUTION;
      if (record.bounces >= BOUNCE_LIMIT || rebound < MIN_BOUNCE_SPEED) {
        record.resting = true;
        record.vx = 0;
        record.vy = 0;
        record.vz = 0;
        continue;
      }
      record.vy = rebound;
      record.vx *= FRICTION;
      record.vz *= FRICTION;
    } else if (record.age >= DEFAULT_LIFETIME) {
      // Falling through a world that never told us where the floor is. Retired on
      // the same lifetime as a landed head, so nothing lives forever.
      retire(record);
    }
  }
}

/**
 * The ground under a point, or `null` when nobody knows.
 *
 * THREE SOURCES, IN ORDER, and each one exists because the two above it turned
 * out to be absent in practice.
 *
 * 1. `groundSampler` — the collision authority, authoritative where it exists, but
 *    injected per mode and silent in the horde arena.
 * 2. `TerrainHeightProvider` — the engine's canonical placement query, installed
 *    ONLY by the Aurelia frontier world builder, and therefore null everywhere
 *    else.
 * 3. `localGroundY` — the body's own origin at the moment of the cut. Always
 *    available, because a prefab mob's origin is its sole.
 *
 * `null` only when all three fail, and the caller treats that as "keep falling":
 * a head that vanishes is a bug nobody remembers, a head that hangs in the air is
 * what gets a build distrusted.
 */
function resolveGround(x: number, z: number, localGroundY: number): number | null {
  if (groundSampler) {
    const height = groundSampler(x, z);
    if (Number.isFinite(height)) return height;
  }

  if (TerrainHeightProvider.getBaseProvider() !== null || TerrainHeightProvider.hasActiveMesh()) {
    const height = TerrainHeightProvider.getHeightAt(x, z, Number.NaN);
    if (Number.isFinite(height)) return height;
  }

  return Number.isFinite(localGroundY) ? localGroundY : null;
}

function retire(record: DetachedPart): void {
  releaseMesh(record.mesh);
  record.active = false;
  record.mesh = null as unknown as THREE.Mesh;
  retiredTotal += 1;
  liveCount = Math.max(0, liveCount - 1);
}

/** Live heads. For a test, or an admin readout. */
export function activeDismembermentCount(): number {
  return liveCount;
}

export function getDismembermentDiagnostics(): Record<string, unknown> {
  return {
    live: liveCount,
    capacity: parts.length,
    pooledMeshes: freeMeshes.length,
    retired: retiredTotal,
    bounceLimit: BOUNCE_LIMIT,
    hasGroundSampler: groundSampler !== null,
  };
}

/**
 * Retire everything and hand the pooled meshes back.
 *
 * A mode change needs this: the containers these heads were parented into are
 * about to be disposed, and a record left pointing at a destroyed mesh would be
 * retired one at a time by the orphan check over the next six seconds, holding
 * geometries alive that the outgoing world had already released.
 */
export function clearDismemberments(): void {
  for (const record of parts) {
    if (record.active) retire(record);
  }
  liveCount = 0;
  nextSlot = 0;
  retiredTotal = 0;
}