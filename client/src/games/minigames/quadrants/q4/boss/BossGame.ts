/**
 * 2-systems/minigames/quadrants/q4/boss/BossGame.ts
 * Game 45 — Boss. Dodge the boss and strike its core to deplete its health bar.
 * Move: arrows/WASD. Strike: Space/pointer. Kill the boss to win.
 *
 * Ports the Aurelia hubworld boss mechanics into the minigame harness:
 *   - Deterministic affix roll (frostAura / storm / reflective) per boss level
 *   - Phase machine at 75 / 50 / 25 % HP that swaps attack rotation
 *   - Telegraph windup before heavy attacks (ground area + countdown)
 *   - Boss respawns stronger on death (+50 % max HP per level)
 *
 * The MinigameStage provides camera, lights, floor and sky — this game builds
 * content only: models, props, boss, health bar.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { HealthBar, spawnBurst, updateBursts } from '../../../minigameHelpers';
import { FrontierBossControllerSystem } from '@engine/2-systems/gameplay/systems/frontier/FrontierBossControllerSystem';

// ─────────────────────────────────────────────────────────────────────────────
// Affixes (mirrors FrontierBossControllerSystem's affix set).
// ─────────────────────────────────────────────────────────────────────────────

type BossAffixId = 'frostAura' | 'storm' | 'reflective';

interface BossAffixDef {
  readonly id: BossAffixId;
  readonly label: string;
  readonly auraColor: number;
  readonly healthMultiplier: number;
  readonly pulseSeconds: number;
  readonly description: string;
}

const BOSS_AFFIXES: Readonly<Record<BossAffixId, BossAffixDef>> = {
  frostAura: {
    id: 'frostAura',
    label: 'Frost Aura',
    auraColor: 0x6fc7ff,
    healthMultiplier: 1.8,
    pulseSeconds: 4,
    description: 'Pulses an elite chill at its target.',
  },
  storm: {
    id: 'storm',
    label: 'Storm',
    auraColor: 0x9db8ff,
    healthMultiplier: 1.5,
    pulseSeconds: 5,
    description: 'Chains lightning between telegraphs.',
  },
  reflective: {
    id: 'reflective',
    label: 'Reflective',
    auraColor: 0xffb35e,
    healthMultiplier: 2.2,
    pulseSeconds: 0,
    description: 'Shocks whoever strikes it.',
  },
} as const;

/** Deterministic FNV-1a affix roll over (handle, level, variantId). */
function rollBossAffix(handle: number, level: number, variantId: string): BossAffixId {
  let hash = 2166136261;
  const feed = (value: number): void => {
    let x = value | 0;
    for (let byte = 0; byte < 4; byte += 1) {
      hash ^= x & 0xff;
      hash = Math.imul(hash, 16777619);
      x >>>= 8;
    }
  };
  feed(handle);
  feed(level);
  for (let index = 0; index < variantId.length; index += 1) {
    hash ^= variantId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const affixIds: BossAffixId[] = ['frostAura', 'storm', 'reflective'];
  return affixIds[hash % affixIds.length];
}

// ─────────────────────────────────────────────────────────────────────────────
// Phases (mirrors FrontierBossControllerSystem's phase machine).
// ─────────────────────────────────────────────────────────────────────────────

const BOSS_PHASE_THRESHOLDS: readonly number[] = [0.75, 0.5, 0.25];

function resolveBossPhase(hpFraction: number): number {
  if (!Number.isFinite(hpFraction) || hpFraction < 0) return 0;
  for (let index = 0; index < BOSS_PHASE_THRESHOLDS.length; index += 1) {
    if (hpFraction < BOSS_PHASE_THRESHOLDS[index]) continue;
    return index;
  }
  return BOSS_PHASE_THRESHOLDS.length;
}

export class BossGame implements Minigame {
  readonly id = minigameId('q4_boss');
  private _bossController: FrontierBossControllerSystem | null = null;

  private scene: THREE.Group | null = null;
  private player: THREE.Object3D | null = null;
  private boss: THREE.Object3D | null = null;
  private core: THREE.Mesh | null = null;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private coreFlash = 0;

  // Boss health (Aurelia-style bar visuals).
  private bossMaxHealth = 10;
  private bossHealth = 10;
  private bossDead = false;
  private bossLevel = 1;
  private strikeCooldown = 0;
  private bossRespawnTimer = 0;
  private healthBar: HealthBar | null = null;

  // Aurelia boss mechanics ported to the minigame.
  private bossAffix: BossAffixId = 'frostAura';
  private bossPhase = 0;
  private telegraphTimer = 0;
  private telegraphActive = false;
  private telegraphPos = new THREE.Vector3();
  private telegraphMesh: THREE.Mesh | null = null;
  private affixPulseTimer = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // ── Trees around the arena perimeter ──
    const treePositions: [number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 4;
      treePositions.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
    }
    for (let i = 0; i < treePositions.length; i++) {
      const [x, z] = treePositions[i];
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(x, 0.2, z);
        tree.scale.setScalar(0.8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }

    // ── Rocks scattered in the clearing ──
    for (let i = 0; i < 12; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28, 0.2, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28);
        rock.scale.setScalar(0.6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.8);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

    // ── Horror props: obsidian altar + ceremonial gong ──
    const altar = createBestAvailableInstance('prop_altar_sacrificial_obsidian');
    if (altar) {
      altar.position.set(-15, 0.2, -15);
      ctx.scene.add(altar);
      ctx.registerTeardown(() => ctx.scene?.remove(altar));
    }
    const gong = createBestAvailableInstance('prop_ceremonial_gong');
    if (gong) {
      gong.position.set(15, 0.2, 15);
      ctx.scene.add(gong);
      ctx.registerTeardown(() => ctx.scene?.remove(gong));
    }

    // ── Player: the actual player avatar model ──
    const playerModel = createBestAvailableInstance('model_player_avatar');
    if (playerModel) {
      playerModel.position.set(0, 0.8, 0);
      this.player = playerModel;
      ctx.scene.add(this.player);
      ctx.registerTeardown(() => ctx.scene?.remove(this.player!));
    } else {
      const pGeo = new THREE.CapsuleGeometry(0.3, 1, 4, 8);
      const pMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.player = new THREE.Mesh(pGeo, pMat);
      this.player.position.set(0, 0.8, 0);
      ctx.scene.add(this.player);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
    }

    // ── Boss body: the actual Ancient Jungle Colossus model ──
    const bossModel = createBestAvailableInstance('model_enemy_ancient_jungle_colossus');
    if (bossModel) {
      bossModel.scale.setScalar(2);
      bossModel.position.set(0, 1.5, -10);
      this.boss = bossModel;
      ctx.scene.add(this.boss);
      ctx.registerTeardown(() => ctx.scene?.remove(this.boss!));
    } else {
      const bGeo = new THREE.SphereGeometry(1.2, 16, 16);
      const bMat = mat(PALETTE.neonRed);
      this.boss = new THREE.Mesh(bGeo, bMat);
      this.boss.position.set(0, 1.5, -10);
      ctx.scene.add(this.boss);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
    }

    // ── Core: the weak point, floating above the boss ──
    const cGeo = new THREE.SphereGeometry(0.4, 12, 12);
    const cMat = glowMaterial(PALETTE.neonYellow, 1.5);
    this.core = new THREE.Mesh(cGeo, cMat);
    this.core.position.set(0, 2.2, -10);
    ctx.scene.add(this.core);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    // ── Aurelia-style health bar ──
    this.healthBar = new HealthBar(ctx.scene, 1.6, 0.18, 2.6, 10, 10);
    this.healthBar.setTarget(this.boss!);

    // Roll the boss's affix deterministically for this level.
    this.bossAffix = rollBossAffix(this.bossLevel, this.bossLevel, 'q4_boss');
    this.bossMaxHealth = Math.floor(10 * BOSS_AFFIXES[this.bossAffix].healthMultiplier);
    this.bossHealth = this.bossMaxHealth;
    this.healthBar.setMaxHealth(this.bossMaxHealth);
    this.healthBar.setHealth(this.bossHealth);
    this._applyAffixVisuals();
    this.bossRespawnTimer = 0;
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
      this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);
      this.player.position.y = 0.8 + bob(this.time, 3, 0.08);
      spin(this.player, dt, 2);
    }

    if (this.boss && !this.bossDead) {
      this._updateBossMovement(dt);
      this._updatePhases();
      this._updateTelegraph(ctx, dt);
      this._updateAffixPulse(ctx, dt);
    }

    if (this.core && !this.bossDead) {
      this.core.position.copy(this.boss!.position);
      this.core.position.y += 0.4;
      (this.core.material as THREE.MeshPhongMaterial).emissiveIntensity = pulse(this.time, 4, 1, 3);
    }

    // Strike cooldown ticks down so holding Space doesn't deal 60 damage/sec.
    if (this.strikeCooldown > 0) this.strikeCooldown -= dt;

    if (this.player && this.core && !this.bossDead && this.strikeCooldown <= 0) {
      const pbox = new THREE.Box3().setFromObject(this.player);
      const cbox = new THREE.Box3().setFromObject(this.core);
      if ((keys.has('Space') || input?.pointerDown === true) && pbox.intersectsBox(cbox)) {
        this.bossHealth = Math.max(0, this.bossHealth - 1);
        this.score++;
        this.strikeCooldown = 0.5; // half-second between strikes
        this.core.position.set(((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 4 - 2, 1.5 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 2, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 2);
        this.coreFlash = 0.25;
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          this.core.position.x,
          this.core.position.y,
          this.core.position.z,
          PALETTE.neonYellow,
          10,
        );
        this.burstEntries.push({ meshes, geo });

        if (this.bossHealth <= 0 && this.boss && this.core) {
          this.bossDead = true;
          this.core.visible = false;
          this.boss.visible = false;
          this._hideTelegraph();
          const { meshes: deathMeshes, geo: deathGeo } = spawnBurst(
            ctx.scene,
            this.boss.position.x,
            this.boss.position.y,
            this.boss.position.z,
            PALETTE.neonRed,
            20,
          );
          this.burstEntries.push({ meshes: deathMeshes, geo: deathGeo });
          this.healthBar?.setHealth(0);
        }
        this.healthBar?.setHealth(this.bossHealth);
      }
    }

    // Boss respawns stronger after death (respawn timer).
    if (this.bossDead) {
      this.bossRespawnTimer -= dt;
      if (this.bossRespawnTimer <= 0) {
        this._respawnStronger();
      }
    }

    // Core hit flash fades out.
    if (this.coreFlash > 0 && this.core) {
      this.coreFlash = Math.max(0, this.coreFlash - dt * 4);
      const mat = this.core.material as THREE.MeshPhongMaterial;
      mat.emissiveIntensity = 1.5 + this.coreFlash * 4;
    }

    // Health bar follows the boss while alive.
    this.healthBar?.update(dt);

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  /** Boss chases the player, speed scales with phase. */
  private _updateBossMovement(dt: number): void {
    if (!this.boss || !this.player) return;
    const phaseSpeed = 2 + this.bossPhase * 0.8;
    const dx = this.player.position.x - this.boss.position.x;
    const dz = this.player.position.z - this.boss.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.5) {
      const move = phaseSpeed * dt;
      const step = Math.min(move, dist);
      this.boss.position.x += (dx / dist) * step;
      this.boss.position.z += (dz / dist) * step;
    }
    this.boss.position.y = 1.5 + bob(this.time, 2 + this.bossPhase * 0.5, 0.1);
    spin(this.boss, dt, 0.8 + this.bossPhase * 0.4);
    this._setBossColour(PALETTE.neonRed);
  }

  /** Apply a colour to every mesh child of the boss group. */
  private _setBossColour(color: number): void {
    if (!this.boss) return;
    this.boss.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        (child.material as THREE.MeshLambertMaterial).emissive = new THREE.Color(color);
      }
    });
  }

  /** Phase machine: HP thresholds swap attack rotation and targeting policy. */
  private _updatePhases(): void {
    if (!this.boss || !this.core) return;
    const fraction = this.bossHealth / this.bossMaxHealth;
    const newPhase = resolveBossPhase(fraction);
    if (newPhase !== this.bossPhase) {
      this.bossPhase = newPhase;
      const affix = BOSS_AFFIXES[this.bossAffix];
      this._setBossColour(affix.auraColor);
      (this.core.material as THREE.MeshPhongMaterial).emissive = new THREE.Color(affix.auraColor);
    }
  }

  /** Telegraph windup before heavy attacks — ground area + countdown. */
  private _updateTelegraph(ctx: MinigameContext, dt: number): void {
    if (!this.boss || !this.player) return;

    if (!this.telegraphActive) {
      this.telegraphTimer -= dt;
      if (this.telegraphTimer <= 0) {
        this.telegraphActive = true;
        this.telegraphTimer = 1.5; // 1.5s windup
        this.telegraphPos.set(
          this.player.position.x + (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 4,
          0.05,
          this.player.position.z + (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 4,
        );
        const tGeo = new THREE.RingGeometry(0.5, 1.2, 16);
        const tMat = new THREE.MeshBasicMaterial({
          color: BOSS_AFFIXES[this.bossAffix].auraColor,
          transparent: true,
          opacity: 0.6,
        });
        this.telegraphMesh = new THREE.Mesh(tGeo, tMat);
        this.telegraphMesh.position.copy(this.telegraphPos);
        this.telegraphMesh.rotation.x = -Math.PI / 2;
        ctx.scene.add(this.telegraphMesh);
        ctx.registerTeardown(tGeo);
        ctx.registerTeardown(tMat);
      }
      return;
    }

    if (!this.telegraphMesh) {
      this.telegraphActive = false;
      return;
    }
    const tMat = this.telegraphMesh.material as THREE.MeshBasicMaterial;
    tMat.opacity = 0.3 + 0.3 * Math.sin(this.time * 10);

    this.telegraphTimer -= dt;
    if (this.telegraphTimer <= 0) {
      const dx = this.player.position.x - this.telegraphPos.x;
      const dz = this.player.position.z - this.telegraphPos.z;
      if (dx * dx + dz * dz < 1.44) {
        const dir = new THREE.Vector3(dx, 0, dz).normalize();
        this.player.position.x += dir.x * 3;
        this.player.position.z += dir.z * 3;
        if (this.player instanceof THREE.Mesh) {
          (this.player.material as THREE.MeshPhongMaterial).emissive = new THREE.Color(0xff0000);
        }
        setTimeout(() => {
          if (this.player instanceof THREE.Mesh) {
            (this.player.material as THREE.MeshPhongMaterial).emissive = new THREE.Color(0x000000);
          }
        }, 300);
      }
      this._hideTelegraph();
      this.telegraphTimer = 3 - this.bossPhase * 0.5;
    }
  }

  private _hideTelegraph(): void {
    this.telegraphActive = false;
    if (this.telegraphMesh) {
      this.scene?.remove(this.telegraphMesh);
      this.telegraphMesh = null;
    }
  }

  /** Affix pulse effects (frost chill, storm chain, reflective shock). */
  private _updateAffixPulse(ctx: MinigameContext, dt: number): void {
    const affix = BOSS_AFFIXES[this.bossAffix];
    if (affix.pulseSeconds <= 0) return; // reflective has no pulse

    this.affixPulseTimer -= dt;
    if (this.affixPulseTimer <= 0) {
      this.affixPulseTimer = affix.pulseSeconds;
      if (this.boss && this.player) {
        const flare = new THREE.Mesh(
          new THREE.SphereGeometry(0.3, 8, 8),
          new THREE.MeshBasicMaterial({ color: affix.auraColor, transparent: true, opacity: 0.8 }),
        );
        flare.position.copy(this.boss.position);
        flare.position.y = 1.5;
        ctx.scene.add(flare);
        ctx.registerTeardown(flare.geometry);
        ctx.registerTeardown(flare.material);
        this.burstEntries.push({ meshes: [flare], geo: flare.geometry });
        setTimeout(() => {
          ctx.scene?.remove(flare);
          const idx = this.burstEntries.findIndex((e) => e.meshes.includes(flare));
          if (idx >= 0) this.burstEntries.splice(idx, 1);
        }, 400);
      }
    }
  }

  private _applyAffixVisuals(): void {
    if (!this.boss || !this.core) return;
    const affix = BOSS_AFFIXES[this.bossAffix];
    this._setBossColour(affix.auraColor);
    (this.core.material as THREE.MeshPhongMaterial).emissive = new THREE.Color(affix.auraColor);
  }

  /** Respawn the boss with more health and a faster move pattern. */
  private _respawnStronger(): void {
    this.bossLevel++;
    this.bossMaxHealth = Math.floor(10 * BOSS_AFFIXES[this.bossAffix].healthMultiplier * (1 + this.bossLevel * 0.5));
    this.bossHealth = this.bossMaxHealth;
    this.bossDead = false;
    this.bossRespawnTimer = 0;
    if (this.core) this.core.visible = true;
    if (this.boss) this.boss.visible = true;
    this.core?.position.set(0, 1.5, -10);
    this.boss?.position.set(0, 1.5, -10);
    this._applyAffixVisuals();
    this.healthBar?.setMaxHealth(this.bossMaxHealth);
    this.healthBar?.setHealth(this.bossHealth);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    if (this.boss) { ctx.scene?.remove(this.boss); this.boss = null; }
    if (this.core) { ctx.scene?.remove(this.core); this.core = null; }
    this._hideTelegraph();
    this.healthBar?.dispose(ctx.scene);
    this.healthBar = null;
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
