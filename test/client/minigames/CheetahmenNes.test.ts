// @vitest-environment happy-dom
//
// Focused regression tests for the NES Cheetahmen recreation. The catalogue
// suite already proves the 53rd entry boots, ticks and tears down; these tests
// pin the rules that were silently wrong in the first implementation: the
// walk-in Level 9 entrances, the return path, the Level 10 dead end, boss/goal
// gating, the retro stage label, the SFX registration and the repeated-setup
// camera save.

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { installAudioContextStub } from './audioContextStub';
import { ALL_ACTION_52_GAMES } from '@engine/games/minigames/ALL_ACTION_52_GAMES';
import {
  minigameId,
  type MinigameContext,
} from '@engine/games/minigames/types';
import {
  CheetahmenNesGame,
  stageLabelFor,
} from '@engine/games/minigames/cheetahmen-nes/CheetahmenNesGame';
import { buildCheetahmenNesAtlas } from '@engine/games/minigames/cheetahmen-nes/CheetahmenNesBuilder';
import {
  NES_FRAME_IDS,
  type NesIntent,
  type NesPlayerState,
} from '@engine/games/minigames/cheetahmen-nes/CheetahmenNesTypes';
import {
  LEVEL_9_ONE_UP_X,
  NES_LEVEL_9,
  NES_STAGES,
} from '@engine/games/minigames/cheetahmen-nes/CheetahmenNesStages';
import {
  applyPlayerDamage,
  canDamageEnemy,
  createBoss,
  createEnemy,
} from '@engine/games/minigames/cheetahmen-nes/CheetahmenNesCombat';
import {
  createPlayer,
  stepPlayer,
} from '@engine/games/minigames/cheetahmen-nes/CheetahmenNesPlayer';
import { CheetahmenNesAudio } from '@engine/games/minigames/cheetahmen-nes/CheetahmenNesAudio';
import { AudioEngine } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';

installAudioContextStub();

function intent(overrides: Partial<NesIntent> = {}): NesIntent {
  return {
    left: false,
    right: false,
    up: false,
    down: false,
    jump: false,
    attack: false,
    start: false,
    ...overrides,
  };
}

interface TestContext {
  readonly scene: THREE.Group;
  readonly camera: THREE.PerspectiveCamera;
  readonly teardowns: unknown[];
  readonly events: Array<{ event: string; payload: unknown }>;
  readonly ctx: MinigameContext;
}

function makeContext(
  camera: THREE.PerspectiveCamera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 200),
): TestContext {
  const scene = new THREE.Group();
  const teardowns: unknown[] = [];
  const events: Array<{ event: string; payload: unknown }> = [];
  const ctx: MinigameContext = {
    id: minigameId('cheetahmen_nes'),
    scene,
    camera,
    registerTeardown(target) {
      teardowns.push(target);
      return () => {};
    },
    addEventListener: (() => () => {}) as MinigameContext['addEventListener'],
    emit(event, payload) {
      events.push({ event, payload });
    },
  };
  return { scene, camera, teardowns, events, ctx };
}

function setupGame(camera?: THREE.PerspectiveCamera): {
  game: CheetahmenNesGame;
  ctx: MinigameContext;
} {
  const context = makeContext(camera);
  const game = new CheetahmenNesGame();
  game.setup(context.ctx);
  return { game, ctx: context.ctx };
}

function tick(game: CheetahmenNesGame, ctx: MinigameContext, keys: readonly string[] = []): void {
  game.tick(ctx, 1 / 60, { keys: new Set(keys), pointerDown: false });
}

describe('CheetahmenNes atlas', () => {
  it('packs every declared frame with nearest filtering', () => {
    const atlas = buildCheetahmenNesAtlas();
    expect(atlas.frames.size).toBe(NES_FRAME_IDS.length);
    for (const id of NES_FRAME_IDS) {
      expect(atlas.frames.has(id), id).toBe(true);
    }
    expect(atlas.texture.magFilter).toBe(THREE.NearestFilter);
    expect(atlas.texture.minFilter).toBe(THREE.NearestFilter);
    expect(atlas.texture.generateMipmaps).toBe(false);
    atlas.dispose();
  });
});

describe('CheetahmenNes catalogue', () => {
  it('declares the NES recreation as a flagship entry', () => {
    const entry = ALL_ACTION_52_GAMES.find((game) => game.id === 'cheetahmen_nes');
    expect(entry, 'cheetahmen_nes is missing from the catalogue').toBeTruthy();
    expect(entry!.label).toBe('The Cheetahmen (NES)');
    expect(entry!.create().id).toBe('cheetahmen_nes');
  });
});

describe('CheetahmenNes rules', () => {
  it('uses the shared boss and enemy health tables', () => {
    expect(createBoss('hyena', 10, 0).health).toBe(5);
    expect(createBoss('rhino', 10, 0).health).toBe(8);
    expect(createBoss('scavenger', 10, 0).health).toBe(18);
    expect(createEnemy(1, 'satan', 5, 0, 0).health).toBe(3);
  });

  it('kills on the fourth hit and ignores i-frames for boss contact', () => {
    const stage = NES_STAGES[0];
    const player = createPlayer('aries', stage, 'authentic');
    for (let hit = 0; hit < 3; hit += 1) {
      player.invulnerabilityTimer = 0;
      player.hurtTimer = 0;
      expect(applyPlayerDamage(player, 1, 'authentic')).toBe('hit');
    }
    expect(player.health).toBe(1);
    player.invulnerabilityTimer = 0;
    player.hurtTimer = 0;
    expect(applyPlayerDamage(player, 1, 'authentic')).toBe('dead');
    expect(player.health).toBe(0);

    const bossContact = createPlayer('aries', stage, 'authentic');
    bossContact.invulnerabilityTimer = 1;
    expect(applyPlayerDamage(bossContact, 99, 'authentic', true)).toBe('dead');
  });

  it('blocks frontal hits on the shield enemy', () => {
    const stage = NES_STAGES[0];
    const shield = createEnemy(1, 'shield', 5, 0, 0);
    shield.facing = 1;
    const player = createPlayer('aries', stage, 'authentic');
    player.x = 6;
    expect(canDamageEnemy(shield, player)).toBe(false);
    player.x = 4;
    expect(canDamageEnemy(shield, player)).toBe(true);
  });
});

describe('CheetahmenNes secrets', () => {
  it('walks into the stage 1 waterfall and stage 3 hideout', () => {
    const stage1 = NES_STAGES[0];
    const p1 = createPlayer('aries', stage1, 'authentic');
    p1.x = 46;
    p1.y = stage1.groundY;
    p1.grounded = true;
    expect(stepPlayer(p1, stage1, intent(), 'authentic', 1 / 60).secret?.kind).toBe('waterfall');

    const stage3 = NES_STAGES[2];
    const p3 = createPlayer('hercules', stage3, 'authentic');
    p3.x = 70;
    p3.y = stage3.groundY;
    p3.grounded = true;
    expect(stepPlayer(p3, stage3, intent(), 'authentic', 1 / 60).secret?.kind).toBe('hideout');
  });

  it('finds the stage 5 pit secret only while falling', () => {
    const stage5 = NES_STAGES[4];
    const p = createPlayer('apollo', stage5, 'authentic');
    p.x = 66;
    p.y = stage5.groundY - 3;
    p.vy = -1;
    p.grounded = false;
    const events = stepPlayer(p, stage5, intent(), 'authentic', 1 / 60);
    expect(events.secret?.kind).toBe('pit');
  });
});

describe('CheetahmenNes progression', () => {
  it('enters Level 9 from stage 1, collects the 1-Up, and returns to stage 2', () => {
    const { game, ctx } = setupGame();
    game.debugSkipToStage(0);
    game.debugTeleport(46);
    tick(game, ctx);
    expect(game.debugGetState().stageId).toBe('level_9_bonus');

    game.debugSkipCutscene();
    const lives = game.debugGetState().lives;
    game.debugTeleport(LEVEL_9_ONE_UP_X);
    tick(game, ctx);
    expect(game.debugGetState().lives).toBe(lives + 1);

    game.debugTeleport(NES_LEVEL_9.goalX + 1);
    tick(game, ctx);
    for (let i = 0; i < 200; i += 1) tick(game, ctx);
    expect(game.debugGetState().stageId).toBe('stage_2_ice_palace');
    game.teardown(ctx);
  });

  it('enters Level 9 from stage 3 and skips to stage 4', () => {
    const { game, ctx } = setupGame();
    game.debugSkipToStage(2);
    game.debugTeleport(70);
    tick(game, ctx);
    expect(game.debugGetState().stageId).toBe('level_9_bonus');

    game.debugSkipCutscene();
    game.debugTeleport(NES_LEVEL_9.goalX + 1);
    tick(game, ctx);
    for (let i = 0; i < 200; i += 1) tick(game, ctx);
    expect(game.debugGetState().stageId).toBe('stage_4_sewer');
    game.teardown(ctx);
  });

  it('turns stage 5 into the Level 10 dead end and never completes the run', () => {
    const { game, ctx } = setupGame();
    game.debugSkipToStage(4);
    const player = (game as unknown as { player: NesPlayerState }).player;
    player.x = 66;
    player.y = -3;
    player.vy = -1;
    player.grounded = false;
    tick(game, ctx);
    expect(game.debugGetState().stageId).toBe('level_9_bonus');

    game.debugSkipCutscene();
    game.debugTeleport(NES_LEVEL_9.goalX + 1);
    tick(game, ctx);
    for (let i = 0; i < 200; i += 1) tick(game, ctx);
    expect(game.debugGetState().stageId).toBe('level_10_glitch');

    game.debugKillBoss();
    for (let i = 0; i < 200; i += 1) tick(game, ctx);
    expect(game.debugGetState().stageId).toBe('level_10_glitch');
    expect(game.debugGetState().completed).toBe(false);
    game.teardown(ctx);
  });

  it('does not let the player run past a live boss to the goal', () => {
    const { game, ctx } = setupGame();
    game.debugSkipToStage(1);
    game.debugTeleport(NES_STAGES[1].bossTriggerX!);
    tick(game, ctx);
    expect(game.debugGetState().phase).toBe('boss');
    expect(game.debugGetState().boss?.type).toBe('hyena');

    game.debugTeleport(NES_STAGES[1].goalX);
    tick(game, ctx);
    expect(game.debugGetState().phase).toBe('boss');

    game.debugKillBoss();
    expect(game.debugGetState().phase).toBe('stageClear');
    game.teardown(ctx);
  });
});

describe('CheetahmenNes labels', () => {
  it('keeps stage 1 and double-increments after it in retro mode', () => {
    const stage1 = NES_STAGES[0];
    const stage2 = NES_STAGES[1];
    expect(stageLabelFor(stage1, 'retro')).toBe(stage1.label);
    expect(stageLabelFor(stage2, 'retro')).toContain('STAGE 3');
    expect(stageLabelFor(stage2, 'authentic')).toBe(stage2.label);
    expect(stageLabelFor(stage2, 'assist')).toBe(stage2.label);
  });
});

describe('CheetahmenNes audio', () => {
  it('registers every baked SFX buffer and ducks the music', () => {
    const register = vi.spyOn(AudioEngine.prototype, 'registerBuffer');
    const audio = new CheetahmenNesAudio();
    audio.init();
    expect(register).toHaveBeenCalledTimes(8);
    expect(audio.isAvailable()).toBe(true);
    audio.startMusic();
    expect(audio.getMusicVoiceCount()).toBe(1);
    audio.playSfx('jump');
    expect(audio.getSfxCount()).toBe(1);
    expect(audio.isDucking()).toBe(true);
    audio.dispose();
    register.mockRestore();
  });
});

describe('CheetahmenNes functional wiring', () => {
  it('starts the music in setup', () => {
    const { game, ctx } = setupGame();
    expect((game as unknown as { audio: CheetahmenNesAudio }).audio.getMusicVoiceCount()).toBe(1);
    game.teardown(ctx);
  });

  it('exits the Level 9 cutscene on Enter (PRESS START is listened to)', () => {
    const { game, ctx } = setupGame();
    game.debugSkipToStage(0);
    game.debugTeleport(46);
    tick(game, ctx);
    expect(game.debugGetState().phase).toBe('cutscene');
    tick(game, ctx, ['Enter']);
    expect(game.debugGetState().phase).toBe('playing');
    game.teardown(ctx);
  });

  it('damages the player on enemy contact and respawns on death', () => {
    const { game, ctx } = setupGame();
    const g = game as unknown as {
      player: NesPlayerState;
      enemies: Array<{ x: number }>;
    };
    g.player.x = g.enemies[0].x;
    tick(game, ctx);
    expect(g.player.health).toBeLessThan(g.player.maxHealth);

    const lives = game.debugGetState().lives;
    g.player.health = 1;
    g.player.invulnerabilityTimer = 0;
    g.player.x = g.enemies[0].x;
    tick(game, ctx);
    expect(game.debugGetState().lives).toBe(lives - 1);
    expect(g.player.health).toBe(g.player.maxHealth); // respawned at stage start
    expect(g.player.x).toBe(NES_STAGES[0].startX);
    game.teardown(ctx);
  });

  it('mouse click attacks (pointerDown is an attack input)', () => {
    const { game, ctx } = setupGame();
    const g = game as unknown as {
      player: NesPlayerState & { attackTimer: number };
      enemies: Array<{ x: number; health: number }>;
    };
    // Behind the shield enemy (its frontal hits are blocked by design).
    g.player.x = g.enemies[0].x + 1;
    g.player.facing = -1;
    g.player.attackTimer = 0;
    const before = g.enemies[0].health;
    game.tick(ctx, 1 / 60, { keys: new Set<string>(), pointerDown: true });
    expect(g.enemies[0].health).toBeLessThan(before);
    game.teardown(ctx);
  });

  it('the boss takes damage from the normal attack', () => {
    const { game, ctx } = setupGame();
    game.debugSkipToStage(1);
    game.debugTeleport(NES_STAGES[1].bossTriggerX!);
    tick(game, ctx);
    expect(game.debugGetState().boss?.type).toBe('hyena');
    const g = game as unknown as {
      player: NesPlayerState & { attackTimer: number };
      boss: { x: number; health: number } | null;
    };
    const boss = g.boss!;
    const before = boss.health;
    g.player.x = boss.x - 1;
    g.player.facing = 1;
    g.player.attackTimer = 0;
    tick(game, ctx, ['j']);
    expect(g.boss!.health).toBeLessThan(before);
    game.teardown(ctx);
  });
});

describe('CheetahmenNes lifecycle', () => {
  it('restores the menu camera even when setup is called twice without teardown', () => {
    const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 200);
    camera.position.set(1, 2, 3);
    camera.lookAt(0, 1, 0);
    const { ctx } = makeContext(camera);
    const game = new CheetahmenNesGame();

    game.setup(ctx);
    expect(camera.fov).toBe(30);
    game.setup(ctx);
    expect(camera.fov).toBe(30);
    game.teardown(ctx);

    expect(camera.fov).toBe(52);
    expect(camera.position.x).toBeCloseTo(1);
    expect(camera.position.y).toBeCloseTo(2);
    expect(camera.position.z).toBeCloseTo(3);
  });

  it('resets simulation time when a new run starts', () => {
    const { game, ctx } = setupGame();
    tick(game, ctx);
    expect((game as unknown as { simTime: number }).simTime).toBeGreaterThan(0);
    game.debugSkipCutscene();
    expect((game as unknown as { simTime: number }).simTime).toBe(0);
    game.teardown(ctx);
  });
});