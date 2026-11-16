import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../types';
import { buildArena, buildCharacter, buildEnemy, buildBoss, buildProjectile, buildProp, buildEngineProp, buildTelegraph, buildHitFlash, registerGroupTeardown, disposeMesh, disposeGroup, CHARACTER_COLORS, CHARACTER_SCALE } from './CheetahmenBuilder';
import { applyDamage, hitboxesOverlap, makeHitbox, meleeHitbox, projectileHitbox, enemyMeleeHitbox, applyKnockback, startEnemyAttack, updateEnemyAttack, reachedGoal, allEnemiesDefeated, bossDefeated } from './CheetahmenCombat';
import { findStageDef, PLAYABLE_CHARACTERS, CHARACTER_STATS, ENEMY_STATS, type StageDef, type EnemyType, type CharacterType } from './CheetahmenStage';
import { getCheetahmenAudio, disposeCheetahmenAudio } from './CheetahmenAudio';
import { CheetahmenHUD } from './CheetahmenHUD';
import { HealthBar } from '../minigameHelpers';
import type { CharacterState, EnemyState, BossState } from './CheetahmenTypes';
import { DEFAULT_INVULNERABILITY_CONFIG } from '@engine/2-systems/gameplay/systems/combat/InvulnerabilityFrames';

const GROUND_Y = 0.6;
const CAM_DISTANCE = 6;
const CAM_HEIGHT = 4;
const GRAVITY = 36;
const JUMP_IMPULSE = 13;
const MOVE_SPEED = 8;
const PROJECTILE_SPEED = 16;
const PROJECTILE_LIFE = 1.2;

export class CheetahmenGame implements Minigame {
  readonly id = minigameId('cheetahmen');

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

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.camera = ctx.camera ?? null;
    if (this.camera) { this._initialCameraPosition = this.camera.position.clone(); this._initialCameraQuaternion = this.camera.quaternion.clone(); }
    this.audio = getCheetahmenAudio();
    this.audio.init();
    this.hud = new CheetahmenHUD();
    this.stageDef = findStageDef('stage_1');
    // Arena
    const arena = buildArena(this.stageDef.size, this.stageDef.type);
    this.arena = arena;
    this.scene!.add(arena);
    registerGroupTeardown(ctx, arena);
    // Lighting — bright arcade look
    const ambient = new THREE.AmbientLight(0xffffff, 0.6);
    ambient.name = 'cheetahmen_ambient';
    this.scene!.add(ambient);
    this._ambientLight = ambient;
    const dir = new THREE.DirectionalLight(0xffffff, 0.8);
    dir.position.set(10, 20, 10);
    dir.name = 'cheetahmen_dir';
    dir.castShadow = true;
    this.scene!.add(dir);
    this._dirLight = dir;
    ctx.registerTeardown(ambient);
    ctx.registerTeardown(dir);
    // Build platforms (platformer stages) and props
    if (this.stageDef.platforms) {
      for (const [px, py, pz, pw, ph, pd] of this.stageDef.platforms) {
        const plat = buildProp(px, py, pz, pw, ph, pd);
        plat.name = 'platform';
        this.scene!.add(plat);
        registerGroupTeardown(ctx, plat);
      }
    }
    if (this.stageDef.props) {
      for (const [px, py, pz, pw, ph, pd] of this.stageDef.props) {
        const prop = buildProp(px, py, pz, pw, ph, pd);
        prop.name = 'stage_prop';
        this.scene!.add(prop);
        registerGroupTeardown(ctx, prop);
      }
    }
    // Characters (2D: stack on X axis, all at Z=0)
    let x = -10;
    for (const type of PLAYABLE_CHARACTERS) {
      const mesh = buildCharacter(type);
      // Character body feet sit at y=0.65*scale; offset root so feet touch ground
      const scale = CHARACTER_SCALE[type];
      mesh.position.set(x, GROUND_Y - 0.65 * scale, 0);
      x += 6 * scale;
      this.scene!.add(mesh);
      registerGroupTeardown(ctx, mesh);
      const stats = CHARACTER_STATS[type];
      const combatant: any = { id: `char_${type}`, mesh, health: stats.maxHealth, maxHealth: stats.maxHealth, isEnemy: false, invulnerableUntil: 0 };
      const healthBar = new HealthBar(this.scene, 1.6, 0.18, 2.4, stats.maxHealth, stats.maxHealth);
      healthBar.setTarget(mesh);
      this.characters.push({ type, mesh, combatant, facing: new THREE.Vector3(1, 0, 0), attackTimer: 0, animTime: 0, velY: 0, grounded: true, healthBar, flashTimer: 0, knockbackZ: 0, isAlive: true, specialTimer: 0 });
    }
    this.activeIndex = 0;
    this.selectedCharacter = this.characters[0].type;
    this.hud.setStage(this.stageDef.label);
    this.hud.setTimer(0);
    this.hud.setScore(0);
    this.hud.setAliveCharacters(PLAYABLE_CHARACTERS);
    this.audio.startMusic(this.trackForStageType(this.stageDef.type));
    this.stageState = 'character_select';
    // Spawn enemies once at stage start (never again on character switch — prevents lag)
    if (this.stageDef.type === 'beat-em-up') {
      this.spawnEnemiesForSection(ctx);
    }
  }

  tick(ctx: MinigameContext, dt: number, input: MinigameInput): void {
    this.gameTime += dt;
    this.audio!.update();
    if (this.hud && this.stageDef!.timeLimit) { this.timeRemaining = Math.max(0, this.timeRemaining - dt); this.hud.setTimer(this.timeRemaining); } else if (this.hud) { this.hud.setTimer(this.gameTime); }
    const keys = input.keys;
    // State machine
    if (this.stageState === 'character_select') {
      if (keys.has('1')) { this.selectCharacter(ctx, 0); }
      else if (keys.has('2')) { this.selectCharacter(ctx, 1); }
      else if (keys.has('3')) { this.selectCharacter(ctx, 2); }
      return;
    }
    if (this.stageState === 'death_screen') {
      if (input.pointerDown || keys.size > 0) { ctx.emit('minigame_complete', { id: this.id, score: this.score }); }
      return;
    }
    if (this.stageState === 'cleared' || this.stageState === 'failed') { return; }
    // Playing
    if (keys.has('O')) { this.hud!.setControlsHint(true); } else { this.hud!.setControlsHint(false); }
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
    switch (type) {
      case 'beat-em-up': return 'stage_beat_em_up';
      case 'platformer': return 'stage_platformer';
      case 'boss': return 'stage_boss';
      case 'end-boss': return 'stage_end_boss';
      default: return 'menu';
    }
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
    // Platformer: W/S climb on Y axis
    if (this.stageDef!.type === 'platformer' && Math.abs(character.knockbackZ) < 0.01) {
      const moveY = (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0);
      if (moveY !== 0) {
        character.mesh.position.y += moveY * stats.moveSpeed * dt * 0.6;
        character.mesh.position.y = Math.max(GROUND_Y, character.mesh.position.y);
      }
    }
    // Jump (Space only)
    if (keys.has(' ') && character.grounded && Math.abs(character.knockbackZ) < 0.01) {
      character.velY = JUMP_IMPULSE;
      character.grounded = false;
      this.audio!.play('jump', character.mesh.position);
    }
    // Gravity
    character.velY -= GRAVITY * dt;
    let nextY = character.mesh.position.y + character.velY * dt;
    if (this.stageDef!.type === 'platformer') {
      // Check standing on any platform
      let onPlatY: number | null = null;
      for (const c of this.scene!.children) {
        if (!(c instanceof THREE.Mesh) || c.name !== 'platform') continue;
        const box = new THREE.Box3().setFromObject(c);
        const charBottomY = character.mesh.position.y - 0.6;
        if (character.mesh.position.x >= box.min.x - 0.5 && character.mesh.position.x <= box.max.x + 0.5
          && charBottomY >= box.min.y - 0.05 && charBottomY <= box.max.y + 0.05) {
          onPlatY = box.max.y + 0.6;
          break;
        }
      }
      if (nextY <= GROUND_Y || onPlatY !== null) {
        nextY = onPlatY ?? GROUND_Y;
        character.velY = 0;
        character.grounded = true;
      }
    } else {
      if (nextY <= GROUND_Y) { nextY = GROUND_Y; character.velY = 0; character.grounded = true; }
    }
    character.mesh.position.y = nextY;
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
    // Special (K / mouse2)
    if (character.specialTimer === 0 && (keys.has('k') || input.pointerDown)) {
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
    const start = character.mesh.position.clone(); start.y = 1.4;
    let hitbox: any;
    let damage = 0;
    if (character.type === 'apollo') {
      if (isSpecial) {
        // Multi-arrow fan (2D: spread on X axis only)
        for (let i = -1; i <= 1; i++) {
          const dir = new THREE.Vector3(i * 0.5 + 1, 0, 0).normalize();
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
      hitbox = meleeHitbox(character.combatant, facing, isSpecial ? 50 : 30, character.combatant.id);
      damage = isSpecial ? 50 : 30;
      // Hit flash
      const pos = character.mesh.position.clone(); pos.y = 1.4; pos.add(facing.clone().multiplyScalar(1.0));
      const flash = buildHitFlash(0xffff00); flash.position.copy(pos); this.scene!.add(flash);
      setTimeout(() => { this.scene?.remove(flash); disposeMesh(flash); }, 200);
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
    character.combatant.invulnerableUntil = this.gameTime + DEFAULT_INVULNERABILITY_CONFIG.duration;
    // Apply stagger to boss when hit (double damage while staggered)
    if (this.bosses.length > 0) {
      const boss = this.bosses[0];
      const isStaggered = boss.staggerBar >= boss.maxStagger;
      const dmg = isStaggered ? damage * 2 : damage;
      applyDamage(boss.combatant, dmg, this.gameTime);
      this.applyBossStagger(isStaggered ? 25 : 15);
      boss.mesh.traverse((c) => { if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshLambertMaterial) { c.material.emissive.setHex(0x440000); } });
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
    this.enemies.push({ mesh, combatant, hitbox, healthBar, type, velY: 0, grounded: true, flyOffset: 0, attack: null, telegraph: null, outlineTelegraph: null, facing: new THREE.Vector3(0,0,1), attackCooldown: stats.attackCooldown });
  }

  private spawnBoss(ctx: MinigameContext): void {
    const mesh = buildBoss(this.stageDef!.id);
    mesh.position.set(0, GROUND_Y, 0);
    this.scene!.add(mesh);
    registerGroupTeardown(ctx, mesh);
    const combatant: any = { id: 'boss', mesh, health: 500, maxHealth: 500, isEnemy: true, invulnerableUntil: 0 };
    const healthBar = new HealthBar(this.scene, 3, 0.25, 4, 500, 500);
    healthBar.setTarget(mesh);
    this.bosses.push({ mesh, combatant, healthBar, hitbox: makeHitbox(mesh.position, new THREE.Vector3(0, 1.0, 0), new THREE.Vector3(1.6, 2.0, 1.6), 0, combatant.id), telegraph: { mesh: null, outline: null, radius: 2, active: false, startTime: 0, duration: 0, expires: 0 }, phase: 1, patternTimer: 0, patternIndex: 0, currentPattern: null, facing: new THREE.Vector3(0,0,1), velY: 0, grounded: true, staggerBar: 0, maxStagger: 100, lastPattern: null });
    this.hud!.setBossUI(this.stageDef!.label, 500, 500, 0, 100);
  }

  private updateEnemies(ctx: MinigameContext, dt: number): void {
    const character = this.characters[this.activeIndex];
    if (!character) return;
    // Spawn waves
    this.spawnTimer += dt;
    if (this.stageDef!.type === 'beat-em-up' && this.stageDef!.waves) {
      for (const wave of this.stageDef!.waves) {
        if (this.gameTime >= wave.time && this.gameTime < wave.time + dt) {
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
        const charHitbox = makeHitbox(character.mesh.position, new THREE.Vector3(0, 0.8, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, character.combatant.id);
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
      p.life -= dt;
      // Projectile vs player damage (enemy/boss projectiles)
      const character = this.characters[this.activeIndex];
      if (character && p.ownerId !== character.combatant.id) {
        const charHitbox = makeHitbox(character.mesh.position, new THREE.Vector3(0, 0.8, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, character.combatant.id);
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
    const dist = character.mesh.position.distanceTo(boss.mesh.position);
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
        // Boss fires 3 projectiles in a fan along X axis (2D)
        for (let i = -1; i <= 1; i++) {
          const dir = new THREE.Vector3(i * 0.6 + 1, 0, 0).normalize();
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
    const camera = this.camera!;
    const character = this.characters[this.activeIndex];
    if (!camera || !character) return;
    const half = (this.stageDef!.size / 2) + 8;
    const targetX = Math.max(-half, Math.min(half, character.mesh.position.x));
    // Platformer camera follows Y; beat-em-up camera keeps fixed Y.
    let targetY: number;
    if (this.stageDef!.type === 'platformer') {
      targetY = Math.max(GROUND_Y, Math.min(this.stageDef!.size / 2, character.mesh.position.y + 2));
    } else {
      targetY = CAM_HEIGHT;
    }
    let shakeX = 0, shakeY = 0, shakeZ = 0;
    if (this.shakeTimer > 0) { this.shakeTimer = Math.max(0, this.shakeTimer - dt); const s = this.shakeIntensity * (this.shakeTimer / 0.3); shakeX = (Math.sin(this.gameTime * 10) - 0.5) * s; shakeY = (Math.cos(this.gameTime * 10) - 0.5) * s; shakeZ = (Math.sin(this.gameTime * 15) - 0.5) * s; }
    camera.position.set(targetX + shakeX, targetY + shakeY, CAM_DISTANCE + shakeZ);
    camera.up.set(0, 1, 0);
    camera.lookAt(targetX, this.stageDef!.type === 'platformer' ? character.mesh.position.y : GROUND_Y + 0.5, 0);
    camera.updateMatrixWorld();
  }

  private checkStageClear(ctx: MinigameContext): void {
    const character = this.characters[this.activeIndex];
    if (!character) return;
    if (this.stageDef!.type === 'beat-em-up' && this.stageDef!.goal && this.sectionCleared) {
      if (reachedGoal(character.mesh.position, new THREE.Vector3(this.stageDef!.goal[0], this.stageDef!.goal[1], this.stageDef!.goal[2]))) {
        this.stageState = 'cleared';
        this.audio!.play('stage_clear');
        setTimeout(() => { this.nextStage(ctx); }, 2000);
      }
    } else if (this.stageDef!.type === 'platformer' && this.stageDef!.goal) {
      if (reachedGoal(character.mesh.position, new THREE.Vector3(this.stageDef!.goal[0], this.stageDef!.goal[1], this.stageDef!.goal[2]))) {
        this.stageState = 'cleared';
        this.audio!.play('stage_clear');
        setTimeout(() => { this.nextStage(ctx); }, 2000);
      } else if (this.timeRemaining <= 0) {
        this.stageState = 'failed';
      }
    } else if ((this.stageDef!.type === 'boss' || this.stageDef!.type === 'end-boss') && this.bosses.length > 0) {
      if (bossDefeated(this.bosses[0].combatant)) {
        this.stageState = 'cleared';
        this.audio!.play('boss_defeated');
        setTimeout(() => { this.nextStage(ctx); }, 3000);
      } else if (this.timeRemaining <= 0) {
        this.stageState = 'failed';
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

    // Clean up old stage: remove arena, enemies, projectiles from scene
    if (this.arena) { this.scene?.remove(this.arena); this.arena = null; }
    for (const p of this.projectiles) { this.scene?.remove(p.mesh); }
    this.projectiles = [];
    for (const e of this.enemies) { this.scene?.remove(e.mesh); e.healthBar.dispose(this.scene!); }
    this.enemies = [];

    // Rebuild arena for the new stage
    const arena = buildArena(this.stageDef.size, this.stageDef.type);
    this.arena = arena;
    this.scene!.add(arena);
    // Build platforms (platformer stages) and props
    if (this.stageDef.platforms) {
      for (const [px, py, pz, pw, ph, pd] of this.stageDef.platforms) {
        const plat = buildProp(px, py, pz, pw, ph, pd);
        plat.name = 'platform';
        this.scene!.add(plat);
        registerGroupTeardown(ctx, plat);
      }
    }
    if (this.stageDef.props) {
      for (const [px, py, pz, pw, ph, pd] of this.stageDef.props) {
        const prop = buildProp(px, py, pz, pw, ph, pd);
        prop.name = 'stage_prop';
        this.scene!.add(prop);
        registerGroupTeardown(ctx, prop);
      }
    }

    // Reset characters to starting positions for the new stage (keep roster/health)
    let x = -10;
    for (const c of this.characters) {
      c.mesh.position.set(x, GROUND_Y, 0);
      c.velY = 0;
      c.grounded = true;
      c.knockbackZ = 0;
      c.flashTimer = 0;
      c.mesh.rotation.y = 0;
      c.facing.set(1, 0, 0);
      x += 6;
    }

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
    const character = this.characters[this.activeIndex];
    if (!character || !this.hud) return;
    this.hud.setCharacterHealth(character.type, character.combatant.health, character.combatant.maxHealth);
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

  teardown(ctx: MinigameContext): void {
    if (this.camera && this._initialCameraPosition && this._initialCameraQuaternion) {
      this.camera.position.copy(this._initialCameraPosition);
      this.camera.quaternion.copy(this._initialCameraQuaternion);
      this.camera.updateMatrixWorld();
    }
    if (this._ambientLight) { this.scene?.remove(this._ambientLight); this._ambientLight = null; }
    if (this._dirLight) { this.scene?.remove(this._dirLight); this._dirLight = null; }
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
    if (this.arena) { this.scene?.remove(this.arena); this.arena = null; }
    if (this.scene) { this.scene = null; }
    this.stageState = 'character_select';
  }
}
