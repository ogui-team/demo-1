import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../types';
import { buildArena, buildCharacter, buildEnemy, buildBoss, buildProjectile, buildProp, buildEngineProp, buildTelegraph, buildHitFlash, buildBlobShadow, buildSwingArc, registerGroupTeardown, disposeMesh, disposeGroup, CHARACTER_COLORS, CHARACTER_SCALE, ENEMY_MODEL_KEYS, BOSS_MODEL_KEY } from './CheetahmenBuilder';
import { loadGltfModel, hasLoadedGltfModel } from '@engine/2-systems/gameplay/systems/assets/GltfModelCache';
import { applyDamage, hitboxesOverlap, makeHitbox, meleeHitbox, projectileHitbox, enemyMeleeHitbox, applyKnockback, startEnemyAttack, updateEnemyAttack, reachedGoal, allEnemiesDefeated, bossDefeated } from './CheetahmenCombat';
import { findStageDef, PLAYABLE_CHARACTERS, CHARACTER_STATS, ENEMY_STATS, type StageDef, type EnemyType, type CharacterType } from './CheetahmenStage';
import { getCheetahmenAudio, disposeCheetahmenAudio, musicIdForStageType } from './CheetahmenAudio';
import { CheetahmenHUD } from './CheetahmenHUD';
import { HealthBar } from '../minigameHelpers';
import type { CharacterState, EnemyState, BossState, StageType } from './CheetahmenTypes';
import { DEFAULT_INVULNERABILITY_CONFIG } from '@engine/2-systems/gameplay/systems/combat/InvulnerabilityFrames';

const GROUND_Y = 0.6;
// Bodies are normalized to ~3.3 m by the builder; frame them with headroom
// for the HUD and the enemies converging from both sides.
const CAM_DISTANCE = 9;
const CAM_HEIGHT = 5;
const GRAVITY = 36;
const JUMP_IMPULSE = 13;
const MOVE_SPEED = 8;
const PROJECTILE_SPEED = 16;
const PROJECTILE_LIFE = 1.2;

declare global {
  interface Window {
    /** QA probe handle (same pattern as __flythroughProbe) — set while the game is live. */
    __cheetahmenDebug?: CheetahmenGame;
  }
}

export class CheetahmenGame implements Minigame {
  readonly id = minigameId('cheetahmen');
  private ctx: MinigameContext | null = null;

  private scene: THREE.Group | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private audio: ReturnType<typeof getCheetahmenAudio> | null = null;
  private hud: CheetahmenHUD | null = null;
  private characters: CharacterState[] = [];
  private activeIndex = 0;
  private enemies: EnemyState[] = [];
  private projectiles: Array<{mesh: THREE.Mesh; velocity: THREE.Vector3; life: number; damage: number; ownerId: string; hitbox: any}> = [];
  private bosses: BossState[] = [];
  private stageDef: StageDef | null = null;
  private arena: THREE.Group | null = null;
  private stageIndex = 0;
  private currentSection = 0;
  private sectionCleared = false;
  private spawnTimer = 0;
  private gameTime = 0;
  /** Seconds since the current stage started — waves/bossTime are authored against this, not the run clock. */
  private stageTime = 0;
  /** Platforms/props/engine props of the current stage, removed wholesale on stage change. */
  private stageDressing: THREE.Object3D[] = [];
  private stageAdvanceTimer: ReturnType<typeof setTimeout> | null = null;
  private timeRemaining = 0;
  private score = 0;
  private stageState: 'playing' | 'cleared' | 'failed' | 'character_select' | 'death_screen' = 'character_select';
  private iFramesTimer = 0;
  private shakeTimer = 0;
  private shakeIntensity = 0;
  private selectedCharacter: CharacterType | null = null;
  private deadCharacters = new Set<CharacterType>();
  private _initialCameraPosition: THREE.Vector3 | null = null;
  private _initialCameraQuaternion: THREE.Quaternion | null = null;
  private _ambientLight: THREE.AmbientLight | null = null;
  private _dirLight: THREE.DirectionalLight | null = null;
  private _hemiLight: THREE.HemisphereLight | null = null;
  private _fillLight: THREE.PointLight | null = null;

  setup(ctx: MinigameContext): void {
    this.ctx = ctx;
    if (typeof window !== 'undefined') window.__cheetahmenDebug = this;
    this.scene = ctx.scene;
    this.camera = ctx.camera ?? null;
    if (this.camera) { this._initialCameraPosition = this.camera.position.clone(); this._initialCameraQuaternion = this.camera.quaternion.clone(); }
    this.audio = getCheetahmenAudio();
    this.audio.init();
    // Kick off authored-model loads now: characters built this frame may get
    // the procedural body, but tick() swaps them to the real GLB on arrival,
    // and later enemy/boss spawns resolve authored directly.
    for (const key of ['model_player_avatar', BOSS_MODEL_KEY, ...Object.values(ENEMY_MODEL_KEYS)]) {
      if (!hasLoadedGltfModel(key)) void loadGltfModel(key);
    }
    this.hud = new CheetahmenHUD();
    this.stageDef = findStageDef('stage_1');
    // Arena
    const arena = buildArena(this.stageDef.size, this.stageDef.type);
    this.arena = arena;
    this.scene!.add(arena);
    registerGroupTeardown(ctx, arena);
    // Lighting — bright arcade look over the stage's night sky: hemisphere
    // sky/ground bounce so shaded faces stay readable, a warm front fill
    // (decay 1 so it does not fall off like a physical lamp at game scale),
    // and the shadow-casting key.
    const ambient = new THREE.AmbientLight(0xdfe8ff, 0.9);
    ambient.name = 'cheetahmen_ambient';
    this.scene!.add(ambient);
    this._ambientLight = ambient;
    const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x8c7a5e, 0.85);
    hemi.name = 'cheetahmen_hemi';
    this.scene!.add(hemi);
    this._hemiLight = hemi;
    const dir = new THREE.DirectionalLight(0xfff2dd, 1.7);
    dir.position.set(10, 20, 10);
    dir.name = 'cheetahmen_dir';
    dir.castShadow = true;
    this.scene!.add(dir);
    this._dirLight = dir;
    const fill = new THREE.PointLight(0xffd9a8, 45, 0, 1);
    fill.position.set(0, 6, 10);
    fill.name = 'cheetahmen_fill';
    this.scene!.add(fill);
    this._fillLight = fill;
    ctx.registerTeardown(ambient);
    ctx.registerTeardown(hemi);
    ctx.registerTeardown(dir);
    ctx.registerTeardown(fill);
    this.buildStageDressing(ctx);
    // Characters (2D: stack on X axis, all at Z=0)
    let x = -10;
    for (const type of PLAYABLE_CHARACTERS) {
      const mesh = buildCharacter(type);
      // Builder normalizes every body with feet at the wrapper origin.
      mesh.position.set(x, GROUND_Y, 0);
      x += 3.4;
      this.scene!.add(mesh);
      registerGroupTeardown(ctx, mesh);
      const shadow = buildBlobShadow(0.75);
      shadow.position.y = 0.04;
      mesh.add(shadow);
      registerGroupTeardown(ctx, shadow);
      const stats = CHARACTER_STATS[type];
      const combatant: any = { id: `char_${type}`, mesh, health: stats.maxHealth, maxHealth: stats.maxHealth, isEnemy: false, invulnerableUntil: 0 };
      const healthBar = new HealthBar(this.scene, 1.6, 0.18, 2.4, stats.maxHealth, stats.maxHealth);
      healthBar.setTarget(mesh);
      this.characters.push({ type, mesh, combatant, facing: new THREE.Vector3(1, 0, 0), attackTimer: 0, animTime: 0, velY: 0, grounded: true, healthBar, flashTimer: 0, knockbackZ: 0, isAlive: true, specialTimer: 0, footOffset: 0, shadow });
    }
    this.activeIndex = 0;
    this.selectedCharacter = this.characters[0].type;
    this.stageTime = 0;
    this.timeRemaining = this.stageDef.timeLimit ?? 0;
    this.hud.setStage(this.stageDef.label);
    this.hud.setTimer(this.timeRemaining);
    this.hud.setScore(0);
    this.updateHud();
    this.hud.setAliveCharacters(PLAYABLE_CHARACTERS);
    this.audio.startMusic(this.trackForStageType(this.stageDef.type));
    this.stageState = 'character_select';
    // Spawn enemies once at stage start (never again on character switch — prevents lag)
    if (this.stageDef.type === 'beat-em-up') {
      this.spawnEnemiesForSection(ctx);
    }
  }

  tick(ctx: MinigameContext, dt: number, input: MinigameInput): void {
    dt = Math.max(0, Math.min(dt, 0.1)); // a negative first-frame dt made the HUD timer read -1:-1
    this.gameTime += dt;
    this.stageTime += dt;
    this.audio!.update();
    if (this.hud && this.stageDef!.timeLimit) { this.timeRemaining = Math.max(0, this.timeRemaining - dt); this.hud.setTimer(this.timeRemaining); } else if (this.hud) { this.hud.setTimer(this.gameTime); }
    const keys = input.keys;
    this.swapInAuthoredBodies(ctx);
    // State machine
    if (this.stageState === 'character_select') {
      this.hud?.showSelectPrompt();
      this.updateCamera(ctx, dt);
      if (keys.has('1')) { this.selectCharacter(ctx, 0); }
      else if (keys.has('2')) { this.selectCharacter(ctx, 1); }
      else if (keys.has('3')) { this.selectCharacter(ctx, 2); }
      // Forgiving start: Enter/Space/click/right-arrow begins with the
      // currently highlighted brother instead of demanding a number key.
      else if (keys.has('Enter') || keys.has(' ') || keys.has('ArrowRight') || input.pointerDown) {
        this.selectCharacter(ctx, this.activeIndex);
      }
      return;
    }
    if (this.stageState === 'death_screen' || this.stageState === 'failed') {
      this.updateCamera(ctx, dt);
      if (input.pointerDown || keys.size > 0) { ctx.emit('minigame_complete', { id: this.id, score: this.score }); }
      return;
    }
    if (this.stageState === 'cleared') { this.updateCamera(ctx, dt); return; }
    this.maybeSpawnBoss(ctx);
    // Playing
    if (keys.has('O') || keys.has('o')) { this.hud!.setControlsHint(true); } else { this.hud!.setControlsHint(false); }
    if (keys.has('1')) { this.selectCharacter(ctx, 0); }
    else if (keys.has('2')) { this.selectCharacter(ctx, 1); }
    else if (keys.has('3')) { this.selectCharacter(ctx, 2); }
    const character = this.characters[this.activeIndex];
    if (!character || !character.isAlive) return;
    this.updateActiveCharacter(ctx, dt, input, character);
    this.updateEnemies(ctx, dt);
    this.updateProjectiles(ctx, dt);
    this.updateBosses(ctx, dt);
    this.updateCamera(ctx, dt);
    this.checkStageClear(ctx);
    this.updateHud();
  }

  private selectCharacter(ctx: MinigameContext, index: number): void {
    if (index < 0 || index >= this.characters.length) return;
    const char = this.characters[index];
    if (!char.isAlive) return;
    this.activeIndex = index;
    this.selectedCharacter = char.type;
    this.stageState = 'playing';
  }

  private trackForStageType(type: string): string {
    // One owner of the stage-type → track mapping (CheetahmenAudio); an unknown
    // type throws there rather than silently falling back to menu music.
    return musicIdForStageType(type as StageType);
  }

  private updateActiveCharacter(ctx: MinigameContext, dt: number, input: MinigameInput, character: CharacterState): void {
    const stats = CHARACTER_STATS[character.type];
    const keys = input.keys;
    // Movement (2D Double Dragon style: X axis only; platformer adds Y climb)
    const moveX = (keys.has('ArrowRight') || keys.has('d') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('a') ? 1 : 0);
    if (Math.abs(character.knockbackZ) < 0.01 && moveX !== 0) {
      const prevX = character.mesh.position.x;
      character.mesh.position.x += moveX * stats.moveSpeed * dt;
      // Clamp to stage bounds (X only)
      const half = (this.stageDef!.size / 2) - 1;
      character.mesh.position.x = Math.max(-half, Math.min(half, character.mesh.position.x));
      if (this.collidesWithProps(character.mesh.position)) {
        character.mesh.position.x = prevX;
      } else {
        character.facing.set(moveX, 0, 0);
        character.mesh.rotation.y = moveX > 0 ? 0 : Math.PI;
      }
    }
    // Platformer: W/S walk forward/back along Z toward the goal (platform
    // layouts progress in +Z; a Y-climb can never reach a goal 30 m deep).
    if (this.stageDef!.type === 'platformer' && Math.abs(character.knockbackZ) < 0.01) {
      const moveZ = (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0);
      if (moveZ !== 0) {
        character.mesh.position.z += moveZ * stats.moveSpeed * dt;
        const halfZ = (this.stageDef!.size / 2) - 1;
        character.mesh.position.z = Math.max(-halfZ, Math.min(halfZ, character.mesh.position.z));
      }
    }
    // Jump (Space only)
    if (keys.has(' ') && character.grounded && Math.abs(character.knockbackZ) < 0.01) {
      character.velY = JUMP_IMPULSE;
      character.grounded = false;
      this.audio!.play('jump', character.mesh.position);
    }
    // Gravity — worked in FEET space. The mesh root sits footOffset above the
    // feet, so snapping the root to GROUND_Y left every character hovering
    // ~2 m in the air on its first tick.
    character.velY -= GRAVITY * dt;
    const feetY = character.mesh.position.y + character.footOffset;
    let nextFeetY = feetY + character.velY * dt;
    let supportY = GROUND_Y;
    if (this.stageDef!.type === 'platformer') {
      for (const c of this.scene!.children) {
        if (!(c instanceof THREE.Mesh) || c.name !== 'platform') continue;
        const box = new THREE.Box3().setFromObject(c);
        const px = character.mesh.position.x;
        const pz = character.mesh.position.z;
        if (px >= box.min.x - 0.5 && px <= box.max.x + 0.5
          && pz >= box.min.z - 0.5 && pz <= box.max.z + 0.5
          && box.max.y <= feetY + 0.05 && box.max.y > supportY) {
          supportY = box.max.y;
        }
      }
    }
    if (nextFeetY <= supportY && character.velY <= 0) {
      nextFeetY = supportY;
      character.velY = 0;
      character.grounded = true;
    } else {
      character.grounded = false;
    }
    character.mesh.position.y = nextFeetY - character.footOffset;
    // Contact shadow stays on the support surface and shrinks with air height.
    character.shadow.position.y = supportY - character.mesh.position.y + 0.04;
    const airH = Math.max(0, nextFeetY - supportY);
    const shadowScale = 1 / (1 + airH * 0.18);
    character.shadow.scale.set(shadowScale, shadowScale, shadowScale);
    // Timers
    character.attackTimer = Math.max(0, character.attackTimer - dt);
    character.specialTimer = Math.max(0, character.specialTimer - dt);
    character.flashTimer = Math.max(0, character.flashTimer - dt);
    if (character.flashTimer > 0) { character.mesh.traverse((c) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0x440000); } }); }
    else { character.mesh.traverse((c) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0x000000); } }); }
    // Knockback decay
    character.knockbackZ = Math.max(0, character.knockbackZ - dt * 5);
    // Attack (J / mouse1)
    if (character.attackTimer === 0 && (keys.has('j') || input.pointerDown)) {
      this.attemptAttack(ctx, character, false);
    }
    // Special (K only — pointerDown already fired the normal attack above;
    // sharing it fired both attacks on every click)
    if (character.specialTimer === 0 && keys.has('k')) {
      this.attemptAttack(ctx, character, true);
    }
    // iFrames
    if (this.iFramesTimer > 0) { this.iFramesTimer = Math.max(0, this.iFramesTimer - dt); }
  }

  private attemptAttack(ctx: MinigameContext, character: CharacterState, isSpecial: boolean): void {
    const stats = CHARACTER_STATS[character.type];
    character.attackTimer = isSpecial ? stats.specialCooldown : stats.attackCooldown;
    character.specialTimer = isSpecial ? stats.specialCooldown : 0;
    character.animTime = 0;
    const facing = character.facing;
    const start = this.feetPosition(character); start.y += 0.8;
    let hitbox: any;
    let damage = 0;
    if (character.type === 'apollo') {
      if (isSpecial) {
        // Multi-arrow fan toward the FACING side (was hard-coded +X, so a
        // left-facing Apollo shot right and the fan collapsed to one axis)
        const baseDir = facing.x < 0 ? -1 : 1;
        for (let i = -1; i <= 1; i++) {
          const dir = new THREE.Vector3(baseDir, i * 0.18, 0).normalize();
          const mesh = buildProjectile(); mesh.position.copy(start); this.scene!.add(mesh);
          const vel = dir.clone().multiplyScalar(PROJECTILE_SPEED);
          const hb = projectileHitbox(start, dir, 35, character.combatant.id);
          this.projectiles.push({ mesh, velocity: vel, life: PROJECTILE_LIFE, damage: 35, ownerId: character.combatant.id, hitbox: hb });
        }
        damage = 35;
      } else {
        const dir = facing.clone();
        const mesh = buildProjectile(); mesh.position.copy(start); this.scene!.add(mesh);
        const vel = dir.clone().multiplyScalar(PROJECTILE_SPEED);
        const hb = projectileHitbox(start, dir, 35, character.combatant.id);
        this.projectiles.push({ mesh, velocity: vel, life: PROJECTILE_LIFE, damage: 35, ownerId: character.combatant.id, hitbox: hb });
        damage = 35;
      }
    } else {
      // Melee hitbox from the FEET, not the mesh root (root sits footOffset
      // below the feet, so a root-based box floats under the model and
      // overlaps nothing).
      const feet = this.feetPosition(character);
      const off = facing.clone().multiplyScalar(0.9); off.y = 0.8;
      hitbox = makeHitbox(feet, off, new THREE.Vector3(1.4, 1.2, 1.4), isSpecial ? 50 : 30, character.combatant.id);
      damage = isSpecial ? 50 : 30;
      // Hit flash + swing arc
      const pos = character.mesh.position.clone(); pos.y += 1.6; pos.add(facing.clone().multiplyScalar(1.0));
      const flash = buildHitFlash(0xffff00); flash.position.copy(pos); this.scene!.add(flash);
      setTimeout(() => { this.scene?.remove(flash); disposeMesh(flash); }, 200);
      const arc = buildSwingArc(isSpecial ? 0xff8800 : 0xffff00);
      arc.position.copy(character.mesh.position);
      arc.position.y += 1.6;
      arc.position.add(facing.clone().multiplyScalar(0.7));
      arc.rotation.z = facing.x < 0 ? Math.PI + 0.5 : -0.5;
      this.scene!.add(arc);
      setTimeout(() => { this.scene?.remove(arc); disposeMesh(arc); }, 380); // outlives a slow frame at low fps
    }
    // Apply to enemies
    let hit = false;
    for (const enemy of this.enemies) {
      const hb = isSpecial && character.type === 'apollo' ? null : hitbox;
      if (hb && hitboxesOverlap(hb, enemy.hitbox)) {
        if (applyDamage(enemy.combatant, damage, this.gameTime)) { hit = true; enemy.mesh.traverse((c) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0x440000); } }); }
      }
    }
    if (hit) { this.audio!.play('enemy_hit'); }
    // (Attacking does NOT grant invulnerability — that line made the attacker
    // unhittable for the i-frame window after every swing.)
    // Apply stagger to boss when the hit actually reaches it (double damage
    // while staggered). Apollo's projectile damages the boss in flight.
    if (this.bosses.length > 0 && character.type !== 'apollo') {
      const boss = this.bosses[0];
      const bossHitbox = makeHitbox(boss.mesh.position, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(3, 3.5, 3), 0, boss.combatant.id);
      if (hitbox && hitboxesOverlap(hitbox, bossHitbox)) {
        const isStaggered = boss.staggerBar >= boss.maxStagger;
        const dmg = isStaggered ? damage * 2 : damage;
        if (applyDamage(boss.combatant, dmg, this.gameTime)) {
          this.applyBossStagger(isStaggered ? 25 : 15);
          boss.mesh.traverse((c) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0x440000); } });
        }
      }
    }
  }

  private onCharacterDeath(ctx: MinigameContext, character: CharacterState): void {
    character.isAlive = false;
    this.deadCharacters.add(character.type);
    this.hud!.setAliveCharacters(this.characters.filter(c => c.isAlive).map(c => c.type));
    // Remove character mesh but keep health bar visible (grayed out)
    this.scene?.remove(character.mesh);
    character.healthBar.dispose(this.scene!);
    // Play death scream
    this.audio!.play('cheetah_death', character.mesh.position);
    this.audio!.play('scream', character.mesh.position);
    this.shakeTimer = 0.5; this.shakeIntensity = 0.6;

    const alive = this.characters.filter(c => c.isAlive);
    if (alive.length === 0) {
      // All dead → game over
      this.stageState = 'death_screen';
      this.hud!.showDeathScreen();
    } else {
      // Choose next alive character automatically
      this.stageState = 'character_select';
      // Auto-select first alive
      const next = alive[0];
      this.activeIndex = this.characters.indexOf(next);
      this.selectedCharacter = next.type;
    }
  }

  private applyHitboxToEnemies(hitbox: any, damage: number): boolean {
    let hit = false;
    for (const enemy of this.enemies) {
      if (hitboxesOverlap(hitbox, enemy.hitbox)) {
        if (applyDamage(enemy.combatant, damage, this.gameTime)) { hit = true; }
      }
    }
    return hit;
  }

  /** Platforms, props and engine props for the current stage — tracked so the next stage removes them all. */
  /**
   * Characters spawn before the avatar GLB finishes loading and start on the
   * procedural body; when the authored model lands, swap the mesh contents
   * in place (same root, transform, health bar and teardown registration).
   */
  private swapInAuthoredBodies(ctx: MinigameContext): void {
    if (!hasLoadedGltfModel('model_player_avatar')) return;
    for (const c of this.characters) {
      if (c.mesh.userData.authoredBody) continue;
      const fresh = buildCharacter(c.type);
      if (!fresh.userData.authoredBody) continue; // still procedural — try next tick
      registerGroupTeardown(ctx, fresh);
      c.shadow.removeFromParent();
      disposeGroup(c.mesh);
      c.mesh.clear();
      while (fresh.children.length > 0) c.mesh.add(fresh.children[0]);
      c.shadow.position.set(0, 0.04, 0);
      c.mesh.add(c.shadow);
      c.mesh.userData.authoredBody = true;
    }
  }

  private buildStageDressing(ctx: MinigameContext): void {
    if (!this.stageDef) return;
    if (this.stageDef.platforms) {
      for (const [px, py, pz, pw, ph, pd] of this.stageDef.platforms) {
        const plat = buildProp(px, py, pz, pw, ph, pd);
        plat.name = 'platform';
        this.scene!.add(plat);
        this.stageDressing.push(plat);
        registerGroupTeardown(ctx, plat);
      }
    }
    if (this.stageDef.props) {
      for (const [px, py, pz, pw, ph, pd] of this.stageDef.props) {
        const prop = buildProp(px, py, pz, pw, ph, pd);
        prop.name = 'stage_prop';
        this.scene!.add(prop);
        this.stageDressing.push(prop);
        registerGroupTeardown(ctx, prop);
      }
    }
    if (this.stageDef.engineProps) {
      for (const [kind, px, py, pz] of this.stageDef.engineProps) {
        const prop = buildEngineProp(kind);
        prop.position.set(px, py, pz);
        this.scene!.add(prop);
        this.stageDressing.push(prop);
        registerGroupTeardown(ctx, prop);
      }
    }
  }

  private clearStageDressing(): void {
    for (const obj of this.stageDressing) this.scene?.remove(obj);
    this.stageDressing = [];
  }

  /** World position of a character's feet (mesh root sits footOffset above them). */
  private feetPosition(character: CharacterState): THREE.Vector3 {
    const p = character.mesh.position.clone();
    p.y += character.footOffset;
    return p;
  }

  private spawnEnemiesForSection(ctx: MinigameContext): void {
    if (this.stageDef!.type !== 'beat-em-up' || !this.stageDef!.sections) return;
    const sec = this.stageDef!.sections[this.currentSection];
    if (!sec) return;
    for (const [type, count, xOffset] of sec.spawns) {
      for (let i = 0; i < count; i++) {
        this.spawnEnemy(ctx, type, xOffset + (i * 2 - count));
      }
    }
    this.sectionCleared = false;
  }

  private spawnEnemy(ctx: MinigameContext, type: EnemyType, x: number): void {
    const mesh = buildEnemy(type);
    mesh.position.set(x, GROUND_Y, 0);
    this.scene!.add(mesh);
    registerGroupTeardown(ctx, mesh);
    const stats = ENEMY_STATS[type];
    const combatant: any = { id: `enemy_${Date.now()}`, mesh, health: stats.maxHealth, maxHealth: stats.maxHealth, isEnemy: true, invulnerableUntil: 0 };
    const hitbox = enemyMeleeHitbox(combatant, new THREE.Vector3(0,0,1), stats.damage, combatant.id);
    const healthBar = new HealthBar(this.scene, 1.2, 0.14, 2.2, stats.maxHealth, stats.maxHealth);
    healthBar.setTarget(mesh);
    const shadow = buildBlobShadow(0.6);
    shadow.position.y = 0.04;
    mesh.add(shadow);
    registerGroupTeardown(ctx, shadow);
    this.enemies.push({ mesh, combatant, hitbox, healthBar, type, velY: 0, grounded: true, flyOffset: 0, attack: null, telegraph: null, outlineTelegraph: null, facing: new THREE.Vector3(0,0,1), attackCooldown: stats.attackCooldown, shadow });
  }

  /** Boss stages authored a bossTime but nothing ever spawned the boss — stage 3+ were unwinnable. */
  private maybeSpawnBoss(ctx: MinigameContext): void {
    if (!this.stageDef || this.bosses.length > 0) return;
    if (this.stageDef.type !== 'boss' && this.stageDef.type !== 'end-boss') return;
    if (this.stageTime >= (this.stageDef.bossTime ?? 0)) this.spawnBoss(ctx);
  }

  private spawnBoss(ctx: MinigameContext): void {
    const mesh = buildBoss(this.stageDef!.id);
    mesh.position.set(0, GROUND_Y, 0);
    this.scene!.add(mesh);
    registerGroupTeardown(ctx, mesh);
    const combatant: any = { id: 'boss', mesh, health: 500, maxHealth: 500, isEnemy: true, invulnerableUntil: 0 };
    const healthBar = new HealthBar(this.scene, 3, 0.25, 4, 500, 500);
    healthBar.setTarget(mesh);
    const shadow = buildBlobShadow(1.5);
    shadow.position.y = 0.04;
    mesh.add(shadow);
    registerGroupTeardown(ctx, shadow);
    this.bosses.push({ mesh, combatant, healthBar, hitbox: makeHitbox(mesh.position, new THREE.Vector3(0, 1.0, 0), new THREE.Vector3(1.6, 2.0, 1.6), 0, combatant.id), telegraph: { mesh: null, outline: null, radius: 2, active: false, startTime: 0, duration: 0, expires: 0 }, phase: 1, patternTimer: 0, patternIndex: 0, currentPattern: null, facing: new THREE.Vector3(0,0,1), velY: 0, grounded: true, staggerBar: 0, maxStagger: 100, lastPattern: null, shadow });
    this.hud!.setBossUI(this.stageDef!.label, 500, 500, 0, 100);
  }

  private updateEnemies(ctx: MinigameContext, dt: number): void {
    const character = this.characters[this.activeIndex];
    if (!character) return;
    // Spawn waves (boss stages author them; beat-em-up uses sections).
    // Timed against stageTime — gameTime is the whole run, so wave windows
    // at t=1..5 could never fire on any stage after the first.
    this.spawnTimer += dt;
    if (this.stageDef!.waves) {
      for (const wave of this.stageDef!.waves) {
        if (this.stageTime >= wave.time && this.stageTime < wave.time + dt) {
          for (let i = 0; i < wave.count; i++) {
            const x = (this.stageDef!.sections?.[this.currentSection]?.barrierZ ?? 0) + (Math.sin(i) * 4);
            this.spawnEnemy(ctx, wave.type, x);
          }
        }
      }
    }
    // Update enemies
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      if (enemy.combatant.health <= 0) {
        this.scene!.remove(enemy.mesh);
        enemy.healthBar.dispose(this.scene!);
        this.enemies.splice(i, 1);
        this.awardScore(100, enemy.mesh.position);
        continue;
      }
      // Move toward player on X axis only (2D beat-em-up)
      const dirX = character.mesh.position.x - enemy.mesh.position.x;
      const moveDirX = dirX > 0 ? 1 : dirX < 0 ? -1 : 0;
      enemy.mesh.position.x += moveDirX * ENEMY_STATS[enemy.type].moveSpeed * dt;
      enemy.facing.set(moveDirX, 0, 0);
      enemy.mesh.rotation.y = moveDirX > 0 ? 0 : Math.PI;
      // Refresh enemy hitbox to current position/facing (stale hitbox = missed hits)
      enemy.hitbox = enemyMeleeHitbox(enemy.combatant, enemy.facing, ENEMY_STATS[enemy.type].damage, enemy.combatant.id);
      // Enemy attack
      enemy.attackCooldown = Math.max(0, enemy.attackCooldown - dt);
      if (enemy.attackCooldown === 0) {
        enemy.attackCooldown = ENEMY_STATS[enemy.type].attackCooldown;
        const hb = enemyMeleeHitbox(enemy.combatant, enemy.facing, ENEMY_STATS[enemy.type].damage, enemy.combatant.id);
        const charHitbox = makeHitbox(this.feetPosition(character), new THREE.Vector3(0, 0.8, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, character.combatant.id);
        if (hitboxesOverlap(hb, charHitbox)) {
          if (applyDamage(character.combatant, ENEMY_STATS[enemy.type].damage, this.gameTime)) {
            this.iFramesTimer = DEFAULT_INVULNERABILITY_CONFIG.duration;
            character.flashTimer = DEFAULT_INVULNERABILITY_CONFIG.duration;
            character.mesh.traverse((c) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0x440000); } });
            this.shakeTimer = 0.2; this.shakeIntensity = 0.3;
            if (character.combatant.health <= 0) {
              this.onCharacterDeath(ctx, character);
            }
          }
        }
      }
      // Health bar
      enemy.healthBar.setHealth(enemy.combatant.health);
      enemy.healthBar.update(dt);
    }
    // Section cleared check — spawn next section when current section is empty
    if (this.stageDef!.type === 'beat-em-up' && this.enemies.length === 0 && !this.sectionCleared) {
      this.sectionCleared = true;
      this.currentSection++;
      this.spawnEnemiesForSection(ctx);
    }
  }

  private updateProjectiles(ctx: MinigameContext, dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      const next = p.mesh.position.clone().add(p.velocity.clone().multiplyScalar(dt));
      p.mesh.position.copy(next);
      p.hitbox = makeHitbox(next, new THREE.Vector3(0,0,0), new THREE.Vector3(0.35,0.35,0.9), p.damage, p.ownerId);
      for (const enemy of this.enemies) {
        if (hitboxesOverlap(p.hitbox, enemy.hitbox)) {
          applyDamage(enemy.combatant, p.damage, this.gameTime);
        }
      }
      // Player projectiles must reach the boss in flight too (Apollo's only
      // way to hurt it at range).
      if (this.bosses.length > 0 && p.ownerId !== this.bosses[0].combatant.id) {
        const boss = this.bosses[0];
        const bossHitbox = makeHitbox(boss.mesh.position, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(3, 3.5, 3), 0, boss.combatant.id);
        if (hitboxesOverlap(p.hitbox, bossHitbox)) {
          const isStaggered = boss.staggerBar >= boss.maxStagger;
          if (applyDamage(boss.combatant, isStaggered ? p.damage * 2 : p.damage, this.gameTime)) {
            this.applyBossStagger(15);
            this.audio!.play('enemy_hit', boss.mesh.position);
          }
          this.scene!.remove(p.mesh);
          this.projectiles.splice(i, 1);
          continue;
        }
      }
      p.life -= dt;
      // Projectile vs player damage (enemy/boss projectiles)
      const character = this.characters[this.activeIndex];
      if (character && p.ownerId !== character.combatant.id) {
        const charHitbox = makeHitbox(this.feetPosition(character), new THREE.Vector3(0, 0.8, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, character.combatant.id);
        if (hitboxesOverlap(p.hitbox, charHitbox) && this.iFramesTimer <= 0) {
          applyDamage(character.combatant, p.damage, this.gameTime);
          this.iFramesTimer = DEFAULT_INVULNERABILITY_CONFIG.duration;
          character.mesh.traverse((c: any) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0x440000); } });
          this.shakeTimer = 0.2; this.shakeIntensity = 0.3;
          if (character.combatant.health <= 0) { this.onCharacterDeath(ctx, character); }
          this.scene!.remove(p.mesh);
          this.projectiles.splice(i, 1);
          continue;
        }
      }
      if (p.life <= 0 || Math.abs(p.mesh.position.x) > (this.stageDef!.size / 2) + 5) {
        this.scene!.remove(p.mesh);
        this.projectiles.splice(i, 1);
      }
    }
  }

  private updateBosses(ctx: MinigameContext, dt: number): void {
    if (this.bosses.length === 0) return;
    const boss = this.bosses[0];
    const character = this.characters[this.activeIndex];
    if (!character) return;

    // Phase changes at HP thresholds
    const hpRatio = boss.combatant.health / boss.combatant.maxHealth;
    let newPhase = 1;
    if (hpRatio <= 0.2) newPhase = 5;
    else if (hpRatio <= 0.4) newPhase = 4;
    else if (hpRatio <= 0.6) newPhase = 3;
    else if (hpRatio <= 0.8) newPhase = 2;
    if (newPhase !== boss.phase) {
      boss.phase = newPhase;
      boss.staggerBar = 0;
      boss.lastPattern = null;
      boss.currentPattern = null;
      boss.patternTimer = 0;
      // Clear any active telegraph
      if (boss.telegraph.mesh) { this.scene!.remove(boss.telegraph.mesh); disposeMesh(boss.telegraph.mesh); boss.telegraph.mesh = null; boss.telegraph.active = false; }
      // Screen shake on phase change
      this.shakeTimer = 0.4; this.shakeIntensity = 0.5;
      this.audio!.play('boss_hit', boss.mesh.position);
    }

    // Stagger decay
    if (boss.staggerBar > 0) boss.staggerBar = Math.max(0, boss.staggerBar - dt * 10);

    boss.patternTimer += dt;
    const isStaggered = boss.staggerBar >= boss.maxStagger;

    // Pattern selection
    if (!boss.currentPattern || boss.patternTimer >= (boss.telegraph.duration || 0) + 1.5) {
      const patterns = this.stageDef!.bossPatterns ?? [];
      if (patterns.length === 0) return;
      // In enrage (phase 5), pick faster; avoid repeating last pattern
      let nextPattern = patterns[0];
      for (const p of patterns) {
        if (p.pattern !== boss.lastPattern) { nextPattern = p; break; }
      }
      boss.lastPattern = nextPattern.pattern;
      boss.currentPattern = nextPattern.pattern;
      boss.patternTimer = 0;
      boss.telegraph.duration = isStaggered ? 0.4 : 0.8;
      // Show telegraph at player position
      const telegraph = buildTelegraph(character.mesh.position.x, GROUND_Y + 0.05, character.mesh.position.z, boss.phase * 1.5);
      this.scene!.add(telegraph);
      boss.telegraph.mesh = telegraph;
      boss.telegraph.active = true;
      boss.telegraph.startTime = this.gameTime;
      boss.telegraph.expires = this.gameTime + boss.telegraph.duration;
      this.audio!.play('boss_hit', boss.mesh.position);
    }

    // Execute after telegraph
    if (boss.telegraph.active && this.gameTime >= boss.telegraph.expires) {
      boss.telegraph.active = false;
      if (boss.telegraph.mesh) { this.scene!.remove(boss.telegraph.mesh); disposeMesh(boss.telegraph.mesh); boss.telegraph.mesh = null; }
      this.executeBossPattern(ctx, boss, character);
    }

    // Staggered: boss takes double damage for a window (handled in attemptAttack via stagger check)
    if (isStaggered) {
      boss.mesh.traverse((c) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0xffff00); } });
    }

    // Boss health bar
    boss.healthBar.setHealth(boss.combatant.health);
    boss.healthBar.update(dt);
    this.hud!.setBossUI(this.stageDef!.label, boss.combatant.health, boss.combatant.maxHealth, boss.staggerBar, boss.maxStagger);
  }

  private executeBossPattern(ctx: MinigameContext, boss: BossState, character: CharacterState): void {
    const pattern = boss.currentPattern!;
    // Horizontal distance from the player's FEET (root-to-root mixes the
    // character's footOffset into the range check).
    const dist = Math.abs(character.mesh.position.x - boss.mesh.position.x);
    const isStaggered = boss.staggerBar >= boss.maxStagger;

    switch (pattern) {
      case 'walk': {
        // Boss walks toward player
        const dirX = character.mesh.position.x - boss.mesh.position.x;
        const moveDirX = dirX > 0 ? 1 : dirX < 0 ? -1 : 0;
        boss.mesh.position.x += moveDirX * 4 * 0.15;
        boss.facing.set(moveDirX, 0, 0);
        boss.mesh.rotation.y = moveDirX > 0 ? 0 : Math.PI;
        if (dist < 1.5 && this.iFramesTimer <= 0) {
          applyDamage(character.combatant, 20, this.gameTime);
          this.iFramesTimer = DEFAULT_INVULNERABILITY_CONFIG.duration;
          character.flashTimer = DEFAULT_INVULNERABILITY_CONFIG.duration;
          character.mesh.traverse((c) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0x440000); } });
          this.shakeTimer = 0.2; this.shakeIntensity = 0.3;
          if (character.combatant.health <= 0) { this.onCharacterDeath(ctx, character); }
        }
        break;
      }
      case 'jump_slam': {
        // Boss slams ground, shockwave must be jumped over
        const slamZ = character.mesh.position.z;
        const slamX = character.mesh.position.x;
        const shockwaveRange = 6;
        if (Math.abs(character.mesh.position.x - slamX) < shockwaveRange && Math.abs(character.mesh.position.z - slamZ) < shockwaveRange) {
          if (character.grounded && this.iFramesTimer <= 0) {
            applyDamage(character.combatant, 30, this.gameTime);
            this.iFramesTimer = DEFAULT_INVULNERABILITY_CONFIG.duration;
            character.flashTimer = DEFAULT_INVULNERABILITY_CONFIG.duration;
            character.velY = JUMP_IMPULSE * 0.5;
            character.mesh.traverse((c) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0x440000); } });
            if (character.combatant.health <= 0) { this.onCharacterDeath(ctx, character); }
          }
        }
        this.shakeTimer = 0.3; this.shakeIntensity = 0.4;
        break;
      }
      case 'projectile_burst': {
        // Boss fires 3 projectiles in a fan toward the player along X (2D)
        const burstDir = character.mesh.position.x >= boss.mesh.position.x ? 1 : -1;
        for (let i = -1; i <= 1; i++) {
          const dir = new THREE.Vector3(burstDir, i * 0.15, 0).normalize();
          const start = boss.mesh.position.clone(); start.y = 1.5;
          const mesh = buildProjectile(); mesh.position.copy(start); this.scene!.add(mesh);
          const vel = dir.clone().multiplyScalar(12);
          const hb = projectileHitbox(start, dir, 25, boss.combatant.id);
          this.projectiles.push({ mesh, velocity: vel, life: 2.0, damage: 25, ownerId: boss.combatant.id, hitbox: hb });
        }
        this.audio!.play('enemy_hit', boss.mesh.position);
        break;
      }
      case 'shockwave': {
        // Radial shockwave from boss position
        const shockwaveRange = 8;
        if (dist < shockwaveRange && this.iFramesTimer <= 0) {
          applyDamage(character.combatant, 35, this.gameTime);
          this.iFramesTimer = DEFAULT_INVULNERABILITY_CONFIG.duration;
          character.flashTimer = DEFAULT_INVULNERABILITY_CONFIG.duration;
          character.velY = JUMP_IMPULSE * 0.6;
          character.mesh.traverse((c) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0x440000); } });
          if (character.combatant.health <= 0) { this.onCharacterDeath(ctx, character); }
        }
        this.shakeTimer = 0.4; this.shakeIntensity = 0.5;
        break;
      }
      case 'enrage': {
        // Boss enrages: faster attacks, shorter telegraphs
        boss.staggerBar = 0; // Reset stagger on enrage
        this.shakeTimer = 0.6; this.shakeIntensity = 0.7;
        this.audio!.play('boss_hit', boss.mesh.position);
        break;
      }
      default:
        // Unknown pattern - log and treat as walk so unknown input stays observable
        console.warn(`[CheetahmenGame] Unknown boss pattern "${pattern}", falling back to walk`);
        const dirX = character.mesh.position.x - boss.mesh.position.x;
        const moveDirX = dirX > 0 ? 1 : dirX < 0 ? -1 : 0;
        boss.mesh.position.x += moveDirX * 4 * 0.15;
        boss.facing.set(moveDirX, 0, 0);
        boss.mesh.rotation.y = moveDirX > 0 ? 0 : Math.PI;
        break;
    }

    // If staggered, take extra damage and reset stagger after pattern
    if (isStaggered) {
      boss.staggerBar = 0;
      // Staggered bosses are vulnerable - player hits count double (handled in attemptAttack)
    }
  }

  private applyBossStagger(amount: number): void {
    if (this.bosses.length === 0) return;
    const boss = this.bosses[0];
    boss.staggerBar = Math.min(boss.maxStagger, boss.staggerBar + amount);
    if (boss.staggerBar >= boss.maxStagger) {
      this.shakeTimer = 0.3; this.shakeIntensity = 0.3;
    }
  }

  private updateCamera(ctx: MinigameContext, dt: number): void {
    const camera = this.camera;
    const character = this.characters[this.activeIndex];
    if (!camera || !character || !this.stageDef) return;
    const isPlatformer = this.stageDef.type === 'platformer';
    const half = (this.stageDef.size / 2) + 8;
    const targetX = Math.max(-half, Math.min(half, character.mesh.position.x));
    const feetY = character.mesh.position.y + character.footOffset;
    // Platformer camera follows the player in Y and Z; beat-em-up keeps a fixed height.
    const camY = isPlatformer ? Math.max(GROUND_Y + 2, Math.min(this.stageDef.size / 2 + 4, feetY + 2)) : CAM_HEIGHT;
    const camZ = isPlatformer ? character.mesh.position.z + CAM_DISTANCE : CAM_DISTANCE;
    const lookY = isPlatformer ? feetY : feetY + 1.6;
    const lookZ = isPlatformer ? character.mesh.position.z : 0;
    let shakeX = 0, shakeY = 0, shakeZ = 0;
    if (this.shakeTimer > 0) { this.shakeTimer = Math.max(0, this.shakeTimer - dt); const s = this.shakeIntensity * (this.shakeTimer / 0.3); shakeX = (Math.sin(this.gameTime * 10) - 0.5) * s; shakeY = (Math.cos(this.gameTime * 10) - 0.5) * s; shakeZ = (Math.sin(this.gameTime * 15) - 0.5) * s; }
    // Sprites/meshes live in the harness group's LOCAL space (the menu mounts
    // that group at the player position), so the camera pose must go through
    // the same world matrix — raw local coords framed empty world space.
    let eye = new THREE.Vector3(targetX + shakeX, camY + shakeY, camZ + shakeZ);
    let target = new THREE.Vector3(targetX, lookY, lookZ);
    if (this.scene) {
      this.scene.updateWorldMatrix(true, false);
      eye = eye.applyMatrix4(this.scene.matrixWorld);
      target = target.applyMatrix4(this.scene.matrixWorld);
    }
    camera.position.copy(eye);
    camera.up.set(0, 1, 0);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    void ctx;
  }

  private scheduleNextStage(ctx: MinigameContext, delayMs: number): void {
    if (this.stageAdvanceTimer) clearTimeout(this.stageAdvanceTimer);
    this.stageAdvanceTimer = setTimeout(() => {
      this.stageAdvanceTimer = null;
      if (!this.scene) return; // torn down meanwhile — never build into a dead scene
      this.nextStage(ctx);
    }, delayMs);
  }

  private failStage(): void {
    this.stageState = 'failed';
    this.hud?.showMessage('TIME UP');
  }

  private checkStageClear(ctx: MinigameContext): void {
    const character = this.characters[this.activeIndex];
    if (!character) return;
    const feet = this.feetPosition(character);
    if (this.stageDef!.type === 'beat-em-up' && this.stageDef!.goal && this.sectionCleared) {
      if (reachedGoal(feet, new THREE.Vector3(this.stageDef!.goal[0], this.stageDef!.goal[1], this.stageDef!.goal[2]))) {
        this.stageState = 'cleared';
        this.audio!.play('stage_clear');
        this.scheduleNextStage(ctx, 2000);
      }
    } else if (this.stageDef!.type === 'platformer' && this.stageDef!.goal) {
      if (reachedGoal(feet, new THREE.Vector3(this.stageDef!.goal[0], this.stageDef!.goal[1], this.stageDef!.goal[2]))) {
        this.stageState = 'cleared';
        this.audio!.play('stage_clear');
        this.scheduleNextStage(ctx, 2000);
      } else if (this.timeRemaining <= 0) {
        this.failStage();
      }
    } else if ((this.stageDef!.type === 'boss' || this.stageDef!.type === 'end-boss') && this.bosses.length > 0) {
      if (bossDefeated(this.bosses[0].combatant)) {
        this.stageState = 'cleared';
        this.audio!.play('boss_defeated');
        this.scheduleNextStage(ctx, 3000);
      } else if (this.timeRemaining <= 0) {
        this.failStage();
      }
    }
  }

  private nextStage(ctx: MinigameContext): void {
    this.stageIndex++;
    if (this.stageIndex >= 21) {
      ctx.emit('minigame_complete', { id: this.id, score: this.score });
      return;
    }
    const nextId = `stage_${this.stageIndex + 1}`;
    try { this.stageDef = findStageDef(nextId); } catch { ctx.emit('minigame_complete', { id: this.id, score: this.score }); return; }

    // Clean up old stage: remove arena, dressing, enemies, projectiles, boss
    if (this.arena) { this.scene?.remove(this.arena); this.arena = null; }
    this.clearStageDressing();
    for (const p of this.projectiles) { this.scene?.remove(p.mesh); }
    this.projectiles = [];
    for (const e of this.enemies) { this.scene?.remove(e.mesh); e.healthBar.dispose(this.scene!); }
    this.enemies = [];
    for (const b of this.bosses) {
      this.scene?.remove(b.mesh);
      if (b.telegraph.mesh) { this.scene?.remove(b.telegraph.mesh); disposeMesh(b.telegraph.mesh); }
      b.healthBar.dispose(this.scene!);
    }
    this.bosses = [];

    // Rebuild arena for the new stage
    const arena = buildArena(this.stageDef.size, this.stageDef.type);
    this.arena = arena;
    this.scene!.add(arena);
    this.buildStageDressing(ctx);

    // Reset characters to starting positions for the new stage (keep roster/health)
    let x = -10;
    for (const c of this.characters) {
      if (!c.isAlive) { x += 3.4; continue; }
      c.mesh.position.set(x, GROUND_Y - c.footOffset, 0);
      c.velY = 0;
      c.grounded = true;
      c.knockbackZ = 0;
      c.flashTimer = 0;
      c.mesh.rotation.y = 0;
      c.facing.set(1, 0, 0);
      x += 3.4;
    }
    this.stageTime = 0;

    this.hud!.setStage(this.stageDef.label);
    this.hud!.setScore(this.score);
    this.hud!.hideBossUI();
    this.sectionCleared = false;
    this.currentSection = 0;
    this.spawnTimer = 0;
    this.timeRemaining = this.stageDef!.timeLimit ?? 0;
    this.audio!.startMusic(this.trackForStageType(this.stageDef.type));
    this.stageState = 'character_select';

    // Spawn enemies once for beat-em-up stages
    if (this.stageDef.type === 'beat-em-up') {
      this.spawnEnemiesForSection(ctx);
    }
  }

  private updateHud(): void {
    if (!this.hud) return;
    for (const c of this.characters) {
      this.hud.setCharacterHealth(c.type, c.combatant.health, c.combatant.maxHealth);
    }
    this.hud.setScore(this.score);
  }

  private awardScore(points: number, position: THREE.Vector3): void {
    this.score += points;
    this.hud!.setScore(this.score);
    const flash = buildHitFlash(0x00ffff); flash.position.copy(position); flash.position.y = 2; this.scene!.add(flash);
    setTimeout(() => { this.scene?.remove(flash); disposeMesh(flash); }, 300);
  }

  private collidesWithProps(position: THREE.Vector3): boolean {
    const half = (this.stageDef!.size / 2) - 0.5;
    // 2D beat-em-up: only X axis matters.
    if (Math.abs(position.x) > half) return true;
    return false;
  }

  getScore(): number { return this.score; }

  // ─── QA debug surface (same pattern as CheetahmenNesGame) ──────────────────
  debugSkipToStage(stageNumber: number): void {
    if (!this.ctx) throw new Error('[CheetahmenGame] debugSkipToStage before setup');
    // nextStage increments stageIndex then loads stage_{stageIndex+1}.
    this.stageIndex = stageNumber - 2;
    this.nextStage(this.ctx);
  }

  debugTeleport(x: number, z: number): void {
    const c = this.characters[this.activeIndex];
    if (c) c.mesh.position.set(x, c.mesh.position.y, z);
  }

  debugGetState(): {
    stageId: string | null;
    stageState: string;
    activeIndex: number;
    score: number;
    timeRemaining: number;
    player: { x: number; y: number; z: number; grounded: boolean } | null;
    enemiesAlive: number;
    bossesAlive: number;
  } {
    const c = this.characters[this.activeIndex];
    return {
      stageId: this.stageDef?.id ?? null,
      stageState: this.stageState,
      activeIndex: this.activeIndex,
      score: this.score,
      timeRemaining: this.timeRemaining,
      player: c ? { x: c.mesh.position.x, y: c.mesh.position.y, z: c.mesh.position.z, grounded: c.grounded } : null,
      enemiesAlive: this.enemies.length,
      bossesAlive: this.bosses.length,
    };
  }

  teardown(ctx: MinigameContext): void {
    if (typeof window !== 'undefined' && window.__cheetahmenDebug === this) delete window.__cheetahmenDebug;
    this.ctx = null;
    if (this.stageAdvanceTimer) { clearTimeout(this.stageAdvanceTimer); this.stageAdvanceTimer = null; }
    if (this.camera && this._initialCameraPosition && this._initialCameraQuaternion) {
      this.camera.position.copy(this._initialCameraPosition);
      this.camera.quaternion.copy(this._initialCameraQuaternion);
      this.camera.updateMatrixWorld();
    }
    if (this._ambientLight) { this.scene?.remove(this._ambientLight); this._ambientLight = null; }
    if (this._dirLight) { this.scene?.remove(this._dirLight); this._dirLight = null; }
    if (this._hemiLight) { this.scene?.remove(this._hemiLight); this._hemiLight = null; }
    if (this._fillLight) { this.scene?.remove(this._fillLight); this._fillLight = null; }
    this.audio?.dispose();
    disposeCheetahmenAudio();
    this.hud?.dispose();
    this.hud = null;
    this.audio = null;
    for (const p of this.projectiles) { this.scene?.remove(p.mesh); }
    this.projectiles = [];
    for (const e of this.enemies) { this.scene?.remove(e.mesh); e.healthBar.dispose(this.scene!); }
    this.enemies = [];
    for (const b of this.bosses) { this.scene?.remove(b.mesh); b.healthBar.dispose(this.scene!); }
    this.bosses = [];
    for (const c of this.characters) { this.scene?.remove(c.mesh); c.healthBar.dispose(this.scene!); }
    this.characters = [];
    this.clearStageDressing();
    if (this.arena) { this.scene?.remove(this.arena); this.arena = null; }
    if (this.scene) { this.scene = null; }
    this.stageState = 'character_select';
  }
}
