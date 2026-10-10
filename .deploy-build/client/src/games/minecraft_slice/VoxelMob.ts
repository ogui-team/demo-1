/**
 * VoxelMob
 * ========
 * The slice's inhabitants: blocky bodies that use the SAME `VoxelBodyPhysics`
 * solver as the player, so they walk up the same one-block ledges, fall off the
 * same cliffs and get stopped by the same walls the player builds.
 *
 * They are intentionally slice-native rather than engine enemies: the engine's
 * Frontier mobs run on their own terrain/navmesh assumptions, and teaching
 * those to a voxel grid is separate work. What this slice proves is the block
 * world, the mining/building loop and voxel collision — a mob layer is the
 * cheapest thing that makes all three observable.
 */

import * as THREE from 'three';

import {
  DEFAULT_MOB_PHYSICS,
  VoxelBodyPhysics,
  createBody,
  type VoxelBody,
  type VoxelSolidWorld,
} from './VoxelBodyPhysics';

/**
 * What a mob needs from a world: the solver's two methods, plus a single-cell
 * solidity probe for its obstacle jump.
 *
 * Extends `VoxelSolidWorld` rather than restating a subset of it — the mob hands
 * this straight to `VoxelBodyPhysics`, so a narrower interface here would not
 * satisfy the constructor.
 */
export interface VoxelSolidProbe extends VoxelSolidWorld {
  isSolidAt(x: number, y: number, z: number): boolean;
}

export interface VoxelMobOptions {
  world: VoxelSolidProbe;
  position: { x: number; y: number; z: number };
  color?: number;
  /** 1 = normal, >1 = faster. */
  speedScale?: number;
  aggroRange?: number;
  attackRange?: number;
  damage?: number;
  attackCooldownSeconds?: number;
  maxHealth?: number;
}

export interface MobTarget {
  x: number;
  y: number;
  z: number;
}

const MOB_WIDTH = 0.62;
const MOB_HEIGHT = 1.85;
const MOB_EYE_OFFSET = 1.45;

function createMobMesh(color: number): THREE.Group {
  const group = new THREE.Group();
  const skin = new THREE.MeshLambertMaterial({ color });
  const dark = new THREE.MeshLambertMaterial({ color: 0x2b2f3a });
  const eyeWhite = new THREE.MeshBasicMaterial({ color: 0xf2f2f2 });
  const eyePupil = new THREE.MeshBasicMaterial({ color: 0x14161c });

  const legGeometry = new THREE.BoxGeometry(0.24, 0.78, 0.24);
  const leftLeg = new THREE.Mesh(legGeometry, dark);
  leftLeg.position.set(-0.17, 0.39, 0);
  const rightLeg = new THREE.Mesh(legGeometry, dark);
  rightLeg.position.set(0.17, 0.39, 0);

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.72, 0.36), skin);
  torso.position.set(0, 1.14, 0);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.56, 0.56), skin);
  head.position.set(0, MOB_EYE_OFFSET + 0.28, 0);

  const eyeGeometry = new THREE.BoxGeometry(0.14, 0.1, 0.04);
  const eyeLeft = new THREE.Mesh(eyeGeometry, eyeWhite);
  eyeLeft.position.set(-0.14, MOB_EYE_OFFSET + 0.32, -0.29);
  const eyeRight = new THREE.Mesh(eyeGeometry, eyeWhite);
  eyeRight.position.set(0.14, MOB_EYE_OFFSET + 0.32, -0.29);

  const pupilGeometry = new THREE.BoxGeometry(0.06, 0.06, 0.03);
  const pupilLeft = new THREE.Mesh(pupilGeometry, eyePupil);
  pupilLeft.position.set(-0.14, MOB_EYE_OFFSET + 0.32, -0.31);
  const pupilRight = new THREE.Mesh(pupilGeometry, eyePupil);
  pupilRight.position.set(0.14, MOB_EYE_OFFSET + 0.32, -0.31);

  group.add(leftLeg, rightLeg, torso, head, eyeLeft, eyeRight, pupilLeft, pupilRight);
  group.userData.leftLeg = leftLeg;
  group.userData.rightLeg = rightLeg;
  return group;
}

export class VoxelMob {
  readonly body: VoxelBody;
  readonly group: THREE.Group;
  readonly damage: number;

  private readonly world: VoxelSolidProbe;
  private readonly physics: VoxelBodyPhysics;
  private readonly aggroRange: number;
  private readonly attackRange: number;
  private readonly attackCooldownSeconds: number;
  private readonly maxHealth: number;

  private health: number;
  private alive = true;
  private attackCooldown = 0;
  private walkPhase = 0;
  private flashTimer = 0;
  private yaw = 0;

  constructor(options: VoxelMobOptions) {
    this.world = options.world;

    const scale = options.speedScale ?? 1;
    this.physics = new VoxelBodyPhysics(options.world, {
      ...DEFAULT_MOB_PHYSICS,
      walkSpeed: DEFAULT_MOB_PHYSICS.walkSpeed * scale,
      sprintSpeed: DEFAULT_MOB_PHYSICS.sprintSpeed * scale,
    });

    this.body = createBody(options.position, MOB_WIDTH, MOB_HEIGHT);
    this.aggroRange = options.aggroRange ?? 18;
    this.attackRange = options.attackRange ?? 1.3;
    this.damage = options.damage ?? 6;
    this.attackCooldownSeconds = options.attackCooldownSeconds ?? 1.1;
    this.maxHealth = options.maxHealth ?? 12;
    this.health = this.maxHealth;

    this.group = createMobMesh(options.color ?? 0x5f9e5f);
    this.group.name = 'voxel_mob';
    this.group.position.set(options.position.x, options.position.y, options.position.z);
  }

  get isAlive(): boolean {
    return this.alive;
  }

  get healthFraction(): number {
    return this.maxHealth > 0 ? Math.max(0, this.health / this.maxHealth) : 0;
  }

  get eyePosition(): MobTarget {
    return {
      x: this.body.position.x,
      y: this.body.position.y + MOB_EYE_OFFSET,
      z: this.body.position.z,
    };
  }

  getBounds(): {
    minX: number; minY: number; minZ: number;
    maxX: number; maxY: number; maxZ: number;
  } {
    const half = this.body.width / 2;
    return {
      minX: this.body.position.x - half,
      minY: this.body.position.y,
      minZ: this.body.position.z - half,
      maxX: this.body.position.x + half,
      maxY: this.body.position.y + this.body.height,
      maxZ: this.body.position.z + half,
    };
  }

  /**
   * Advances one frame and returns true when the mob landed a hit.
   *
   * The jump decision is made BEFORE integration by probing the block in front:
   * a mob that discovers it is stuck after it already moved costs an extra
   * integration pass, and the probe is what lets a mob climb a one-block ledge
   * instead of grinding against it.
   */
  update(dt: number, target: MobTarget | null, targetAlive: boolean): boolean {
    if (!this.alive) return false;

    this.attackCooldown = Math.max(0, this.attackCooldown - dt);
    this.updateFlash(dt);

    let forward = 0;
    let sprint = false;
    let distance = Number.POSITIVE_INFINITY;
    let dirX = 0;
    let dirZ = 0;

    if (target && targetAlive) {
      const dx = target.x - this.body.position.x;
      const dz = target.z - this.body.position.z;
      const dy = target.y - this.body.position.y;
      distance = Math.hypot(dx, dz);

      if (distance <= this.aggroRange && Math.abs(dy) < 6) {
        const inv = distance > 1e-4 ? 1 / distance : 0;
        dirX = dx * inv;
        dirZ = dz * inv;
        this.yaw = Math.atan2(-dx, -dz);
        forward = 1;
        sprint = distance > 6;
      }
    }

    const jump = forward > 0 && this.shouldJump(dirX, dirZ);

    const beforeX = this.body.position.x;
    const beforeZ = this.body.position.z;

    this.physics.integrate(this.body, dt, { forward, strafe: 0, jump, sprint }, this.yaw);

    if (forward > 0) {
      const travelled = Math.hypot(
        this.body.position.x - beforeX,
        this.body.position.z - beforeZ,
      );
      this.walkPhase += travelled * 5.5;
    }

    this.syncMesh();

    if (target && targetAlive && distance <= this.attackRange && this.attackCooldown === 0) {
      this.attackCooldown = this.attackCooldownSeconds;
      return true;
    }
    return false;
  }

  /** True when a wall is directly ahead and the block above it is free. */
  private shouldJump(dirX: number, dirZ: number): boolean {
    if (!this.body.onGround) return false;
    if (Math.abs(dirX) < 1e-4 && Math.abs(dirZ) < 1e-4) return false;

    const probe = this.body.width / 2 + 0.12;
    const aheadX = this.body.position.x + dirX * probe;
    const aheadZ = this.body.position.z + dirZ * probe;
    const footY = Math.floor(this.body.position.y);
    const blocked = this.world.isSolidAt(Math.floor(aheadX), footY, Math.floor(aheadZ));
    if (!blocked) return false;
    return !this.world.isSolidAt(Math.floor(aheadX), footY + 1, Math.floor(aheadZ));
  }

  /** Returns true when this hit killed the mob. */
  applyDamage(amount: number): boolean {
    if (!this.alive) return false;
    this.flashTimer = 0.18;
    this.health -= amount;
    if (this.health > 0) return false;
    this.alive = false;
    this.health = 0;
    this.group.visible = false;
    return true;
  }

  /**
   * Puts a killed mob back in the world at a new spot.
   *
   * Deliberately not a constructor call: the runtime keeps one mob instance per
   * slot and recycles it, so the mesh, materials and physics solver survive a
   * death and only the body state is reset.
   */
  revive(position: { x: number; y: number; z: number }): void {
    this.alive = true;
    this.health = this.maxHealth;
    this.attackCooldown = 0;
    this.flashTimer = 0;
    this.walkPhase = 0;
    this.body.position.x = position.x;
    this.body.position.y = position.y;
    this.body.position.z = position.z;
    this.body.velocity.x = 0;
    this.body.velocity.y = 0;
    this.body.velocity.z = 0;
    this.body.onGround = false;
    this.body.inLiquid = false;
    this.group.visible = true;
    this.group.scale.set(1, 1, 1);
    this.syncMesh();
  }

  /** Knock the mob away from a hit — keeps mining from feeling weightless. */  applyImpulse(x: number, z: number, strength: number): void {
    const length = Math.hypot(x, z);
    if (length < 1e-4) return;
    this.body.velocity.x += (x / length) * strength;
    this.body.velocity.z += (z / length) * strength;
    if (this.body.onGround) {
      this.body.velocity.y = Math.max(this.body.velocity.y, 3.2);
      this.body.onGround = false;
    }
  }

  private updateFlash(dt: number): void {
    if (this.flashTimer <= 0) return;
    this.flashTimer = Math.max(0, this.flashTimer - dt);
    if (this.flashTimer === 0) {
      this.group.scale.set(1, 1, 1);
      return;
    }
    const squash = 1 - this.flashTimer * 0.9;
    this.group.scale.set(1 + squash * 0.12, 1 - squash * 0.12, 1 + squash * 0.12);
  }

  private syncMesh(): void {
    this.group.position.set(
      this.body.position.x,
      this.body.position.y,
      this.body.position.z,
    );
    this.group.rotation.y = this.yaw;

    const swing = Math.sin(this.walkPhase) * 0.55;
    const leftLeg = this.group.userData.leftLeg as THREE.Mesh | undefined;
    const rightLeg = this.group.userData.rightLeg as THREE.Mesh | undefined;
    if (leftLeg) leftLeg.rotation.x = swing;
    if (rightLeg) rightLeg.rotation.x = -swing;
  }

  dispose(): void {
    this.group.traverse((child) => {
      const mesh = child as THREE.Mesh;
      mesh.geometry?.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
      else material?.dispose();
    });
    this.group.removeFromParent();
  }
}
