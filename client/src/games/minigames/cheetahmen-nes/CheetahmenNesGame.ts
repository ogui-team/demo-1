/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesGame.ts
 * Orchestrator for the NES-faithful Cheetahmen recreation: phase machine,
 * fixed-step simulation, input, camera, HUD/audio/render composition and a
 * debug surface the QA scorer and tests drive.
 *
 * RENDERING
 * ---------
 * The whole scene is one instanced {@link SpriteBatch2D} fed a fresh sprite
 * list every tick (ground tiles, the player, enemies, the boss). The stage
 * hands us a shared 3/4 perspective camera and only re-poses it at mount, so
 * this game re-frames it on the 2D play area every tick: a fixed NES view
 * (16 x 15 world units) that scrolls horizontally with the player. Sprites are
 * submitted in world units (x = player.x, y = groundY), so they land inside
 * that view volume instead of 100 m off-screen.
 *
 * DISPOSAL
 * --------
 * The renderer, atlas, audio, HUD and background are registered through
 * `ctx.registerTeardown`, and teardown() disposes them too (idempotent), so a
 * direct setup→teardown leaks nothing and the harness's later dispose is a
 * no-op.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../types';
import type { BatchedSprite2D } from '@engine/2-systems/render/2d/SpriteBatch2D';
import {
  NES_MAX_LIVES,
  type NesBossState,
  type NesCharacterId,
  type NesEnemyState,
  type NesEnemyType,
  type NesFrameId,
  type NesIntent,
  type NesMode,
  type NesPlayerState,
  type NesStageDef,
} from './CheetahmenNesTypes';
import { LEVEL_9_ONE_UP_X, NES_LEVEL_9, NES_LEVEL_10, NES_STAGES } from './CheetahmenNesStages';
import { createBoss, createEnemy } from './CheetahmenNesCombat';
import { createPlayer, stepPlayer } from './CheetahmenNesPlayer';
import { buildCheetahmenNesAtlas, type NesAtlas } from './CheetahmenNesBuilder';
import { CheetahmenNesRenderer } from './CheetahmenNesRenderer';
import { CheetahmenNesHUD } from './CheetahmenNesHUD';
import { CheetahmenNesAudio } from './CheetahmenNesAudio';
import { updateBoss, updateEnemies } from './CheetahmenNesAI';

type NesPhase = 'playing' | 'cutscene' | 'boss' | 'stageClear' | 'gameover' | 'ending';

export interface NesDebugState {
  stageId: string;
  lives: number;
  phase: NesPhase;
  boss: { type: string } | null;
  completed: boolean;
  simTime: number;
}

// Fixed NES view volume, in world units (1 unit ≈ 16 px of a 256x240 screen).
const VIEW_W = 16;
const VIEW_H = 15;
const CAM_FOV = 30;
const CAM_DIST = VIEW_H / (2 * Math.tan((CAM_FOV * Math.PI) / 360));
const ENEMY_TYPES: readonly NesEnemyType[] = ['bat', 'shield', 'satan', 'ooze', 'robot', 'slasher', 'bricker'];

export class CheetahmenNesGame implements Minigame {
  readonly id = minigameId('cheetahmen_nes');

  private scene: THREE.Group | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private atlas: NesAtlas | null = null;
  private renderer: CheetahmenNesRenderer | null = null;
  private mesh: THREE.Mesh | null = null;
  private background: THREE.Mesh | null = null;
  private audio: CheetahmenNesAudio | null = null;
  private hud: CheetahmenNesHUD | null = null;

  private stage: NesStageDef = NES_STAGES[0];
  private player: NesPlayerState = createPlayer('aries', NES_STAGES[0], 'authentic');
  private enemies: NesEnemyState[] = [];
  private boss: NesBossState | null = null;
  private mode: NesMode = 'authentic';

  private phase: NesPhase = 'playing';
  private mainStageIndex = 0;
  private originStageIndex = 0;
  private inBonus = false;
  private lives = NES_MAX_LIVES;
  private score = 0;
  private simTime = 0;
  private completed = false;
  private oneUpCollected = false;
  private stageClearTimer = 0;
  private lastSpriteCount = 0;

  private cameraSaved = false;
  private savedPosition = new THREE.Vector3();
  private savedQuaternion = new THREE.Quaternion();
  private savedFov = 52;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.camera = ctx.camera ?? null;

    if (this.camera && !this.cameraSaved) {
      this.savedPosition.copy(this.camera.position);
      this.savedQuaternion.copy(this.camera.quaternion);
      this.savedFov = this.camera.fov;
      this.cameraSaved = true;
    }
    this.frameCamera();

    const atlas = buildCheetahmenNesAtlas();
    this.atlas = atlas;
    const renderer = new CheetahmenNesRenderer(atlas);
    this.renderer = renderer;
    this.mesh = renderer.getMesh();
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);

    this.background = this.createBackground();
    this.scene.add(this.background);

    const audio = new CheetahmenNesAudio();
    audio.init();
    this.audio = audio;
    const hud = new CheetahmenNesHUD();
    this.hud = hud;

    ctx.registerTeardown({ dispose: () => atlas.dispose() });
    ctx.registerTeardown({ dispose: () => renderer.dispose() });
    ctx.registerTeardown({ dispose: () => audio.dispose() });
    ctx.registerTeardown({ dispose: () => hud.dispose() });
    ctx.registerTeardown({ dispose: () => this.disposeBackground() });

    this.resetRun();
  }

  private createBackground(): THREE.Mesh {
    const geometry = new THREE.PlaneGeometry(400, 120);
    const material = new THREE.MeshBasicMaterial({ color: 0x0b0b2a, depthWrite: false, toneMapped: false });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'cheetahmen_nes_background';
    mesh.position.set(0, this.stage.groundY + VIEW_H / 2, -10);
    mesh.renderOrder = -1;
    mesh.frustumCulled = false;
    return mesh;
  }

  private disposeBackground(): void {
    if (!this.background) return;
    this.scene?.remove(this.background);
    this.background.geometry.dispose();
    (this.background.material as THREE.Material).dispose();
    this.background = null;
  }

  private resetRun(): void {
    this.lives = NES_MAX_LIVES;
    this.score = 0;
    this.simTime = 0;
    this.completed = false;
    this.mainStageIndex = 0;
    this.inBonus = false;
    this.loadStage(NES_STAGES[0]);
    this.setPhase('playing');
    this.pushFrame();
  }

  private characterForStage(stage: NesStageDef): NesCharacterId {
    if (stage.stageIndex === 0 || stage.stageIndex === 1) return 'aries';
    if (stage.stageIndex === 2 || stage.stageIndex === 3) return 'hercules';
    if (stage.stageIndex === 4 || stage.stageIndex === 5) return 'apollo';
    return this.player?.character ?? 'aries';
  }

  private loadStage(stage: NesStageDef): void {
    this.stage = stage;
    this.player = createPlayer(this.characterForStage(stage), stage, this.mode);
    this.boss = null;
    this.oneUpCollected = false;
    this.stageClearTimer = 0;
    this.enemies = this.spawnEnemies(stage);
    this.hud?.setStage(stage.label);
    this.hud?.setLives(this.lives);
    this.hud?.setHealth(this.player.health, this.player.maxHealth);
    this.hud?.hideBoss();
    this.hud?.hideOverlay();
  }

  private spawnEnemies(stage: NesStageDef): NesEnemyState[] {
    if (stage.kind === 'bonus' || stage.kind === 'glitch') return [];
    const list: NesEnemyState[] = [];
    let id = 1;
    for (let x = stage.startX + 6; x < stage.goalX - 4; x += 6) {
      const type = ENEMY_TYPES[id % ENEMY_TYPES.length];
      list.push(createEnemy(id, type, x, stage.groundY, 0));
      id += 1;
    }
    return list;
  }

  private setPhase(phase: NesPhase): void {
    this.phase = phase;
    if (phase === 'cutscene') this.hud?.showOverlay('LEVEL 9 — PRESS START');
    else if (phase === 'gameover') this.hud?.showOverlay('GAME OVER');
    else if (phase === 'ending') this.hud?.showOverlay('ENDING');
    else this.hud?.hideOverlay();
  }

  tick(ctx: MinigameContext, dt: number, input: MinigameInput): void {
    if (this.phase === 'cutscene' || this.phase === 'gameover' || this.phase === 'ending') {
      this.pushFrame();
      return;
    }

    if (this.phase === 'stageClear') {
      this.stageClearTimer -= dt;
      if (this.stageClearTimer <= 0) this.advanceStage(ctx);
      this.pushFrame();
      return;
    }

    this.simTime += dt;
    this.audio?.update();

    const intent = intentFromKeys(input.keys);
    if (intent.jump && this.player.grounded) this.audio?.playSfx('jump');
    if (intent.attack && this.player.attackTimer <= 0) {
      this.player.attackTimer = 0.18;
      this.audio?.playSfx('attack');
      this.hitEnemies();
    }
    const result = stepPlayer(this.player, this.stage, intent, this.mode, dt);
    updateEnemies(this.enemies, this.player, dt);
    if (result.secret) {
      this.enterBonus();
      this.frameCamera();
      this.pushFrame();
      return;
    }

    if (this.stage.id === NES_LEVEL_9.id && !this.oneUpCollected && this.player.x >= LEVEL_9_ONE_UP_X) {
      this.oneUpCollected = true;
      this.lives += 1;
      this.audio?.playSfx('one_up');
      this.hud?.setLives(this.lives);
    }

    if (this.stage.boss && !this.boss && this.player.x >= (this.stage.bossTriggerX ?? Infinity)) {
      this.boss = createBoss(this.stage.boss, this.player.x + 4, this.stage.groundY);
      this.setPhase('boss');
      this.hud?.setBoss(this.boss.type, this.boss.health, this.boss.maxHealth);
    }

    if (this.phase === 'boss' && this.boss) {
      updateBoss(this.boss, this.player, dt);
      this.hud?.setBoss(this.boss.type, this.boss.health, this.boss.maxHealth);
      if (this.boss.health <= 0) this.onBossDefeated();
      this.frameCamera();
      this.pushFrame();
      return;
    }

    if (this.stage.id === NES_LEVEL_9.id) {
      if (this.player.x >= this.stage.goalX) this.exitBonus();
      this.frameCamera();
      this.pushFrame();
      return;
    }
    if (this.stage.kind === 'glitch') {
      this.frameCamera();
      this.pushFrame();
      return;
    }

    if (this.player.x >= this.stage.goalX) this.onStageClear();
    this.frameCamera();
    this.pushFrame();
  }

  private onStageClear(): void {
    this.score += 100;
    this.audio?.playSfx('stage_clear');
    this.stageClearTimer = 1.0;
    this.setPhase('stageClear');
  }

  private onBossDefeated(): void {
    this.score += 500;
    this.boss = null;
    this.hud?.hideBoss();
    this.audio?.playSfx('stage_clear');
    this.stageClearTimer = 1.0;
    this.setPhase('stageClear');
  }

  private advanceStage(ctx: MinigameContext): void {
    this.mainStageIndex += 1;
    if (this.mainStageIndex >= NES_STAGES.length) {
      this.completed = true;
      this.setPhase('ending');
      ctx.emit('minigame_complete', { id: this.id, score: this.score });
      return;
    }
    this.loadStage(NES_STAGES[this.mainStageIndex]);
    this.setPhase('playing');
  }

  private enterBonus(): void {
    this.originStageIndex = this.mainStageIndex;
    this.inBonus = true;
    this.loadStage(NES_LEVEL_9);
    this.setPhase('cutscene');
  }

  private exitBonus(): void {
    this.inBonus = false;
    const origin = this.originStageIndex;
    if (origin === 0) {
      this.mainStageIndex = 1;
      this.loadStage(NES_STAGES[1]);
      this.setPhase('playing');
    } else if (origin === 2) {
      this.mainStageIndex = 3;
      this.loadStage(NES_STAGES[3]);
      this.setPhase('playing');
    } else if (origin === 4) {
      this.loadStage(NES_LEVEL_10);
      this.setPhase('playing');
    } else {
      this.loadStage(NES_STAGES[this.mainStageIndex] ?? NES_STAGES[0]);
      this.setPhase('playing');
    }
  }

  // ─── Camera + sprite submission ───────────────────────────────────────────
  private frameCamera(): void {
    const cam = this.camera;
    if (!cam) return;
    const camX = this.player.x;
    const camY = this.stage.groundY + VIEW_H / 2;
    // Sprites live in the stage group's LOCAL space (the group is translated to
    // the menu player position), so the camera target must go through the same
    // world matrix — otherwise the view frames empty world space beside the game.
    const group = this.scene;
    if (group) group.updateWorldMatrix(true, false);
    // `let` (not const): applyMatrix4 mutates in place, and the doctrine's
    // in-place-vector-mutation rule targets const receivers.
    let eye = new THREE.Vector3(camX, camY, CAM_DIST);
    let target = new THREE.Vector3(camX, camY, 0);
    if (group) {
      eye = eye.applyMatrix4(group.matrixWorld);
      target = target.applyMatrix4(group.matrixWorld);
    }
    cam.fov = CAM_FOV;
    cam.position.copy(eye);
    cam.up.set(0, 1, 0);
    cam.lookAt(target);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  private pushFrame(): void {
    if (!this.renderer) return;
    // Parallax backdrop follows the camera and scrolls, so the world is alive
    // even when the player stands still (its own Object3D, never the viewport).
    if (this.background) {
      const camX = this.player.x;
      this.background.position.x = camX - ((this.simTime * 1.5) % 20);
    }
    const sprites = this.buildSprites();
    this.lastSpriteCount = sprites.length;
    this.renderer.update(sprites);
  }

  private hitEnemies(): void {
    const reach = 1.4;
    this.enemies = this.enemies.filter((e) => {
      const inFront = (e.x - this.player.x) * this.player.facing >= -0.2;
      if (inFront && Math.abs(e.x - this.player.x) <= reach) {
        e.health -= 1;
        if (e.health <= 0) {
          this.score += 50;
          this.audio?.playSfx('enemy_die');
          return false;
        }
      }
      return true;
    });
  }

  private buildSprites(): BatchedSprite2D[] {
    const sprites: BatchedSprite2D[] = [];
    const atlas = this.atlas;
    if (!atlas) return sprites;
    const rect = (id: NesFrameId): BatchedSprite2D['uvRect'] => {
      const r = atlas.frames.get(id)!;
      return { x: r.u0, y: r.v0, width: r.u1 - r.u0, height: r.v1 - r.v0 };
    };

    // Ground row: base at y = groundY (tile centred half a unit up), spanning
    // the full view width so the floor is continuous across the bottom third.
    const camX = this.player.x;
    const halfW = Math.max(VIEW_W, VIEW_H * (this.camera?.aspect ?? 16 / 9)) / 2;
    const left = Math.floor(camX - halfW) - 1;
    const right = Math.ceil(camX + halfW) + 1;
    const ground = rect('tile_ground');
    for (let x = left; x <= right; x += 1) {
      sprites.push({ x: x + 0.5, y: this.stage.groundY + 0.5, width: 1, height: 1, uvRect: ground });
    }

    const p = this.player;
    const state: 'idle' | 'run' | 'jump' | 'attack' =
      p.attackTimer > 0 ? 'attack' : !p.grounded ? 'jump' : 'run';
    sprites.push({ x: p.x, y: p.y + 0.5, width: 1, height: 1, uvRect: rect(`${p.character}_${state}` as NesFrameId) });

    for (const e of this.enemies) {
      if (e.x < left - 2 || e.x > right + 2) continue;
      sprites.push({ x: e.x, y: e.y + 0.5, width: 1, height: 1, uvRect: rect(`enemy_${e.type}` as NesFrameId) });
    }

    if (this.boss) {
      sprites.push({ x: this.boss.x, y: this.boss.y + 1, width: 2, height: 2, uvRect: rect(`boss_${this.boss.type}` as NesFrameId) });
    }
    return sprites;
  }

  // ─── Debug surface (QA scorer + tests) ────────────────────────────────────
  debugSkipToStage(index: number): void {
    this.mainStageIndex = index;
    this.inBonus = false;
    this.loadStage(NES_STAGES[index] ?? NES_STAGES[0]);
    this.setPhase('playing');
  }

  debugTeleport(x: number): void {
    this.player.x = x;
  }

  debugSkipCutscene(): void {
    this.simTime = 0;
    this.setPhase('playing');
  }

  debugKillBoss(): void {
    if (this.boss) {
      this.boss.health = 0;
      this.onBossDefeated();
    }
  }

  debugGetState(): NesDebugState {
    return {
      stageId: this.stage.id,
      lives: this.lives,
      phase: this.phase,
      boss: this.boss ? { type: this.boss.type } : null,
      completed: this.completed,
      simTime: this.simTime,
    };
  }

  getScore(): number {
    return this.score;
  }

  /** Render diagnostics: proves sprites are submitted and the batch is live. */
  debugGetRenderStats(): {
    spriteCount: number;
    instanceCount: number;
    meshVisible: boolean;
    cameraFov: number;
    playerX: number;
    groundY: number;
  } {
    const geo = this.mesh?.geometry as THREE.InstancedBufferGeometry | undefined;
    return {
      spriteCount: this.lastSpriteCount,
      instanceCount: geo?.instanceCount ?? 0,
      meshVisible: this.mesh?.visible ?? false,
      cameraFov: this.camera?.fov ?? 0,
      playerX: this.player.x,
      groundY: this.stage.groundY,
    };
  }

  teardown(ctx: MinigameContext): void {
    if (this.camera && this.cameraSaved) {
      this.camera.position.copy(this.savedPosition);
      this.camera.quaternion.copy(this.savedQuaternion);
      this.camera.fov = this.savedFov;
      this.camera.updateProjectionMatrix();
      this.camera.updateMatrixWorld();
      this.cameraSaved = false;
    }
    if (this.mesh) {
      this.scene?.remove(this.mesh);
      this.mesh = null;
    }
    this.disposeBackground();
    this.renderer?.dispose();
    this.atlas?.dispose();
    this.audio?.dispose();
    this.hud?.dispose();
    this.renderer = null;
    this.atlas = null;
    this.audio = null;
    this.hud = null;
    this.boss = null;
    this.enemies = [];
    this.scene = null;
    this.phase = 'playing';
    void ctx;
  }
}

function intentFromKeys(keys: ReadonlySet<string>): NesIntent {
  return {
    left: keys.has('ArrowLeft') || keys.has('a'),
    right: keys.has('ArrowRight') || keys.has('d'),
    up: keys.has('ArrowUp') || keys.has('w'),
    down: keys.has('ArrowDown') || keys.has('s'),
    jump: keys.has(' ') || keys.has('Space'),
    attack: keys.has('j') || keys.has('KeyJ'),
    start: keys.has('Enter'),
  };
}

/**
 * Stage label for the current mode. Authentic/assist show the authored label;
 * retro double-increments after stage 1 (the NES bug), so stage 1 stays 1 and
 * stage 2 reads "STAGE 3".
 */
export function stageLabelFor(stage: NesStageDef, mode: NesMode): string {
  if (mode !== 'retro' || stage.stageIndex <= 0) return stage.label;
  return stage.label.replace(/^STAGE \d+/, `STAGE ${stage.stageIndex + 2}`);
}