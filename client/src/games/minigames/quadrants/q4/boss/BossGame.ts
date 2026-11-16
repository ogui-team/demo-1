/**
 * 2-systems/minigames/quadrants/q4/boss/BossGame.ts
 * Game 45 — Boss. Dodge the boss and strike its core to deplete its health bar.
 * Move: arrows/WASD. Strike: Space/pointer.
 *
 * ENGINE FEATURE: `boss-affix-phase-telegraph` — deterministic affix roll, phase
 * thresholds (75/50/25%), telegraphed heavy attacks and stronger respawns are
 * driven as legible combat state (visuals + timing), not hidden numbers.
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin, glowPulse } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { HealthBar, spawnBurst, spawnBigBurst, updateBursts, createStatusBeacon } from '../../../minigameHelpers';
import {
  FRONTIER_BOSS_AFFIXES,
  resolveBossPhase,
  rollBossAffix,
  type FrontierBossAffixId,
} from '@engine/2-systems/gameplay/systems/frontier/FrontierBossControllerSystem';

// ─────────────────────────────────────────────────────────────────────────────
// Affixes and phases — owned by FrontierBossControllerSystem.
//
// This game used to carry its own copy of the affix table, the affix roll and
// the phase thresholds, "mirroring" the module in a comment. The copy had
// drifted: its roll indexed a 3-element array with a SIGNED hash (`hash % 3`
// goes negative), so ~35% of seeds returned `undefined` and the next
// `BOSS_AFFIXES[affix].healthMultiplier` threw. The owner's roll is unsigned
// and uses the documented 40/35/25 split. One owner now, so the drift cannot
// come back.
// ─────────────────────────────────────────────────────────────────────────────

export class BossGame implements Minigame {
  readonly id = minigameId('q4_boss');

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
  private bossAffix: FrontierBossAffixId = 'frostAura';
  private bossPhase = 0;
  private telegraphTimer = 0;
  private telegraphActive = false;
  private telegraphPos = new THREE.Vector3();
  private telegraphMesh: THREE.Mesh | null = null;
  private affixPulseTimer = 0;
  private playerHurtTimer = 0;
  private statusBeacon: THREE.Mesh | null = null;
  private phaseMarkers: THREE.Mesh[] = [];

  private rnd(): number {
    return (globalThis as any).Engine?.random?.next?.() ?? Math.random();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.player = null;
    this.boss = null;
    this.core = null;
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.coreFlash = 0;
    this.bossLevel = 1;
    this.strikeCooldown = 0;
    this.bossRespawnTimer = 0;
    this.bossDead = false;
    this.bossPhase = 0;
    this.telegraphTimer = 2.2;
    this.telegraphActive = false;
    this.telegraphMesh = null;
    this.affixPulseTimer = 0;
    this.playerHurtTimer = 0;
    this.statusBeacon = null;
    this.phaseMarkers = [];
    this.healthBar = null;

    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + this.rnd() * 4;
      const tree = i % 2 === 0 ? createBestAvailableInstance('model_tree_pine') : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(Math.cos(angle) * radius, 0.2, Math.sin(angle) * radius);
        tree.scale.setScalar(0.8 + this.rnd() * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }
    for (let i = 0; i < 12; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((this.rnd() - 0.5) * 28, 0.2, (this.rnd() - 0.5) * 28);
        rock.scale.setScalar(0.6 + this.rnd() * 0.8);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }
    const altar = createBestAvailableInstance('prop_altar_sacrificial_obsidian');
    if (altar) { altar.position.set(-15, 0.2, -15); ctx.scene.add(altar); ctx.registerTeardown(() => ctx.scene?.remove(altar)); }
    const gong = createBestAvailableInstance('prop_ceremonial_gong');
    if (gong) { gong.position.set(15, 0.2, 15); ctx.scene.add(gong); ctx.registerTeardown(() => ctx.scene?.remove(gong)); }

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

    const cGeo = new THREE.SphereGeometry(0.4, 12, 12);
    const cMat = glowMaterial(PALETTE.neonYellow, 1.5);
    this.core = new THREE.Mesh(cGeo, cMat);
    this.core.position.set(0, 2.2, -10);
    ctx.scene.add(this.core);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    this.healthBar = new HealthBar(ctx.scene, 1.8, 0.18, 2.8, 10, 10);
    this.healthBar.setTarget(this.boss!);

    // Affix/phase telegraph readability: status beacon + phase pips.
    this.statusBeacon = createStatusBeacon(PALETTE.neonRed, 0.28);
    this.statusBeacon.position.set(0, 4.2, -10);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown(this.statusBeacon.geometry as THREE.BufferGeometry);
    ctx.registerTeardown(this.statusBeacon.material as THREE.Material);

    const pipGeo = new THREE.BoxGeometry(0.22, 0.12, 0.12);
    for (let i = 0; i < 3; i++) {
      const pip = new THREE.Mesh(pipGeo, new THREE.MeshLambertMaterial({ color: PALETTE.slateGray, emissive: new THREE.Color(PALETTE.slateGray), emissiveIntensity: 0.2 }));
      pip.position.set(-0.5 + i * 0.5, 3.6, -10);
      ctx.scene.add(pip);
      this.phaseMarkers.push(pip);
      ctx.registerTeardown(pip.material as THREE.Material);
    }
    ctx.registerTeardown(pipGeo);

    // The affix table, the deterministic roll and the phase resolver above are
    // the engine feature; this game renders them and drives its own timers. It
    // does not need a controller instance: a controller with no ECS handles or
    // GAS port would be constructed solely to be unused (the "constructed is not
    // wired" trap).
    this.bossAffix = rollBossAffix(this.bossLevel, this.bossLevel, 'q4_boss');
    this.bossMaxHealth = Math.floor(10 * FRONTIER_BOSS_AFFIXES[this.bossAffix].healthMultiplier);
    this.bossHealth = this.bossMaxHealth;
    this.healthBar.setMaxHealth(this.bossMaxHealth);
    this.healthBar.setHealth(this.bossHealth);
    this.affixPulseTimer = FRONTIER_BOSS_AFFIXES[this.bossAffix].pulseSeconds;
    this._applyAffixVisuals();
    this._syncPhaseVisuals();
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
      const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
      const up = keys.has('ArrowUp') || keys.has('KeyW') || keys.has('w');
      const down = keys.has('ArrowDown') || keys.has('KeyS') || keys.has('s');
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
      const cm = this.core.material as THREE.MeshPhongMaterial;
      cm.emissiveIntensity = pulse(this.time, 4, 1, 3) + (this.coreFlash > 0 ? this.coreFlash * 4 : 0);
    }

    if (this.strikeCooldown > 0) this.strikeCooldown -= dt;
    if (this.playerHurtTimer > 0) this.playerHurtTimer = Math.max(0, this.playerHurtTimer - dt);

    if (this.player && this.core && !this.bossDead && this.strikeCooldown <= 0) {
      const pbox = new THREE.Box3().setFromObject(this.player);
      const cbox = new THREE.Box3().setFromObject(this.core);
      const striking = keys.has('Space') || keys.has(' ') || input?.pointerDown === true;
      if (striking && pbox.intersectsBox(cbox)) {
        this.bossHealth = Math.max(0, this.bossHealth - 1);
        this.score++;
        this.strikeCooldown = 0.45;
        this.core.position.set(this.rnd() * 4 - 2, 1.5 + this.rnd() * 2, -10 + this.rnd() * 2);
        this.coreFlash = 0.3;
        const b = this.score % 5 === 0
          ? spawnBigBurst(ctx.scene, this.core.position.x, this.core.position.y, this.core.position.z, PALETTE.gold, 16)
          : spawnBurst(ctx.scene, this.core.position.x, this.core.position.y, this.core.position.z, PALETTE.neonYellow, 10);
        this.burstEntries.push(b);

        if (this.bossHealth <= 0 && this.boss && this.core) {
          this.bossDead = true;
          this.core.visible = false;
          this.boss.visible = false;
          this._hideTelegraph();
          this.bossRespawnTimer = 2.2; // legible defeat window before stronger respawn
          const death = spawnBigBurst(ctx.scene, this.boss.position.x, this.boss.position.y, this.boss.position.z, FRONTIER_BOSS_AFFIXES[this.bossAffix].auraColor, 28);
          this.burstEntries.push(death);
          this.healthBar?.setHealth(0);
        } else {
          this.healthBar?.setHealth(this.bossHealth);
        }
      }
    }

    if (this.bossDead) {
      this.bossRespawnTimer -= dt;
      if (this.bossRespawnTimer <= 0) this._respawnStronger();
    }

    if (this.coreFlash > 0) this.coreFlash = Math.max(0, this.coreFlash - dt * 4);
    this.healthBar?.update(dt);
    this._syncBeacon(dt);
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
      this._applyAffixVisuals();
      this._syncPhaseVisuals();
      const b = spawnBurst(this.scene!, this.boss.position.x, 2.2, this.boss.position.z, FRONTIER_BOSS_AFFIXES[this.bossAffix].auraColor, 12);
      this.burstEntries.push(b);
    }
  }

  /** Telegraph windup before heavy attacks — ground area + countdown (lifecycle-safe). */
  private _updateTelegraph(ctx: MinigameContext, dt: number): void {
    if (!this.boss || !this.player) return;

    if (!this.telegraphActive) {
      this.telegraphTimer -= dt;
      if (this.telegraphTimer <= 0) {
        this.telegraphActive = true;
        this.telegraphTimer = Math.max(0.9, 1.6 - this.bossPhase * 0.15); // windup
        this.telegraphPos.set(
          this.player.position.x + (this.rnd() - 0.5) * 4,
          0.05,
          this.player.position.z + (this.rnd() - 0.5) * 4,
        );
        const tGeo = new THREE.RingGeometry(0.5, 1.3, 20);
        const tMat = new THREE.MeshBasicMaterial({
          color: FRONTIER_BOSS_AFFIXES[this.bossAffix].auraColor,
          transparent: true,
          opacity: 0.75,
          side: THREE.DoubleSide,
        });
        this.telegraphMesh = new THREE.Mesh(tGeo, tMat);
        this.telegraphMesh.position.copy(this.telegraphPos);
        this.telegraphMesh.rotation.x = -Math.PI / 2;
        ctx.scene.add(this.telegraphMesh);
        // lifecycle-safe: removed/disposed via _hideTelegraph/teardown, no timers
      }
      return;
    }

    if (!this.telegraphMesh) {
      this.telegraphActive = false;
      return;
    }
    const tMat = this.telegraphMesh.material as THREE.MeshBasicMaterial;
    tMat.opacity = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(this.time * 12));
    const shrink = 0.85 + 0.15 * Math.max(0, this.telegraphTimer);
    this.telegraphMesh.scale.setScalar(shrink);

    this.telegraphTimer -= dt;
    if (this.telegraphTimer <= 0) {
      const dx = this.player.position.x - this.telegraphPos.x;
      const dz = this.player.position.z - this.telegraphPos.z;
      if (dx * dx + dz * dz < 1.6) {
        const len = Math.hypot(dx, dz) || 1;
        this.player.position.x += (dx / len) * 3;
        this.player.position.z += (dz / len) * 3;
        this.playerHurtTimer = 0.35;
        const hit = spawnBurst(ctx.scene, this.player.position.x, 0.8, this.player.position.z, PALETTE.neonRed, 12);
        this.burstEntries.push(hit);
      } else {
        const miss = spawnBurst(ctx.scene, this.telegraphPos.x, 0.2, this.telegraphPos.z, PALETTE.neonCyan, 6);
        this.burstEntries.push(miss);
      }
      this._hideTelegraph();
      this.telegraphTimer = Math.max(1.4, 3 - this.bossPhase * 0.4);
    }
  }

  private _hideTelegraph(): void {
    this.telegraphActive = false;
    if (this.telegraphMesh) {
      this.scene?.remove(this.telegraphMesh);
      this.telegraphMesh.geometry.dispose();
      (this.telegraphMesh.material as THREE.Material).dispose();
      this.telegraphMesh = null;
    }
  }

  /** Affix pulse effects (frost chill, storm chain) — lifecycle-safe burst. */
  private _updateAffixPulse(ctx: MinigameContext, dt: number): void {
    const affix = FRONTIER_BOSS_AFFIXES[this.bossAffix];
    if (affix.pulseSeconds <= 0) return; // reflective: passive shock, no pulse
    this.affixPulseTimer -= dt;
    if (this.affixPulseTimer <= 0) {
      this.affixPulseTimer = affix.pulseSeconds;
      if (this.boss) {
        const b = spawnBurst(ctx.scene, this.boss.position.x, 1.6, this.boss.position.z, affix.auraColor, 14);
        this.burstEntries.push(b);
      }
    }
  }

  private _syncPhaseVisuals(): void {
    const affix = FRONTIER_BOSS_AFFIXES[this.bossAffix];
    for (let i = 0; i < this.phaseMarkers.length; i++) {
      const m = this.phaseMarkers[i];
      const reached = i < this.bossPhase;
      const mat = m.material as THREE.MeshLambertMaterial;
      mat.color.setHex(reached ? affix.auraColor : PALETTE.slateGray);
      mat.emissive.setHex(reached ? affix.auraColor : 0x000000);
      mat.emissiveIntensity = reached ? 0.9 : 0.15;
      m.scale.y = reached ? 1.8 : 1;
    }
  }

  private _syncBeacon(dt: number): void {
    if (!this.statusBeacon || !this.boss) return;
    const affix = FRONTIER_BOSS_AFFIXES[this.bossAffix];
    const color = this.bossDead ? PALETTE.gold : affix.auraColor;
    this.statusBeacon.position.set(this.boss.position.x, this.boss.position.y + 2.8 + bob(this.time, 2.0, 0.12), this.boss.position.z);
    this.statusBeacon.rotation.y += dt * (1.2 + this.bossPhase * 0.4);
    const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
    if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, this.bossDead ? 1.4 : 1.0 + this.bossPhase * 0.2, 0.45, 4);
    sm.color?.setHex?.(color); (sm as any).emissive?.setHex?.(color);
    if (this.player && this.playerHurtTimer > 0) {
      this.player.traverse((c) => { if (c instanceof THREE.Mesh) { const m = c.material as any; m.emissive?.setHex?.(PALETTE.neonRed); } });
    }
  }

  private _applyAffixVisuals(): void {
    if (!this.boss || !this.core) return;
    const affix = FRONTIER_BOSS_AFFIXES[this.bossAffix];
    this._setBossColour(affix.auraColor);
    (this.core.material as THREE.MeshPhongMaterial).emissive = new THREE.Color(affix.auraColor);
  }

  /** Respawn the boss with more health and a faster move pattern. */
  private _respawnStronger(): void {
    this.bossLevel++;
    this.bossAffix = rollBossAffix(this.bossLevel, this.bossLevel + 17, 'q4_boss'); // deterministic affix shift per respawn
    this.bossMaxHealth = Math.floor(10 * FRONTIER_BOSS_AFFIXES[this.bossAffix].healthMultiplier * (1 + this.bossLevel * 0.5));
    this.bossHealth = this.bossMaxHealth;
    this.bossDead = false;
    this.bossRespawnTimer = 0;
    this.bossPhase = 0;
    this.telegraphTimer = 1.8;
    this.affixPulseTimer = FRONTIER_BOSS_AFFIXES[this.bossAffix].pulseSeconds;
    if (this.core) this.core.visible = true;
    if (this.boss) this.boss.visible = true;
    this.core?.position.set(0, 2.0, -10);
    this.boss?.position.set(0, 1.5, -10);
    this._applyAffixVisuals();
    this._syncPhaseVisuals();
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
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const p of this.phaseMarkers) ctx.scene?.remove(p);
    this.phaseMarkers = [];
    this._hideTelegraph();
    this.healthBar?.dispose(ctx.scene);
    this.healthBar = null;
    for (const e of this.burstEntries) { for (const m of e.meshes) ctx.scene?.remove(m); e.geo.dispose(); }
    this.burstEntries = [];
    this.scene = null;
  }
}
