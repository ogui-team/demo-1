/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesPlayer.ts
 * Player movement, gravity and secret-entrance detection. Pure logic, no THREE.
 */

import {
  NES_GRAVITY,
  NES_HP,
  NES_JUMP_IMPULSE,
  NES_MOVE_SPEED,
  type NesCharacterId,
  type NesIntent,
  type NesMode,
  type NesPlayerState,
  type NesSecretKind,
  type NesStageDef,
} from './CheetahmenNesTypes';

export interface NesStepResult {
  secret?: { kind: NesSecretKind };
}

/** Create the player at the stage start, full health for the mode. */
export function createPlayer(
  character: NesCharacterId,
  stage: NesStageDef,
  mode: NesMode,
): NesPlayerState {
  const maxHealth = mode === 'assist' ? NES_HP + 2 : NES_HP;
  return {
    character,
    x: stage.startX,
    y: stage.groundY,
    vy: 0,
    facing: 1,
    grounded: true,
    health: maxHealth,
    maxHealth,
    invulnerabilityTimer: 0,
    hurtTimer: 0,
    attackTimer: 0,
    animTime: 0,
  };
}

/**
 * Advance the player one fixed step and report any secret entrance entered.
 *
 * Secrets: waterfalls and hideouts trigger while walking (grounded) through
 * their X span; the pit triggers only while falling through its X span.
 */
export function stepPlayer(
  player: NesPlayerState,
  stage: NesStageDef,
  intent: NesIntent,
  _mode: NesMode,
  dt: number,
): NesStepResult {
  // Capture the entry state: the pit secret is a *falling* trigger, and the
  // ground clamp below would otherwise flip `grounded` back to true first.
  const wasGrounded = player.grounded;
  const wasFalling = !player.grounded && player.vy < 0;

  const move = (intent.right ? 1 : 0) - (intent.left ? 1 : 0);
  if (move !== 0) {
    player.x += move * NES_MOVE_SPEED * dt;
    player.facing = move > 0 ? 1 : -1;
    player.animTime += dt;
  }

  if (intent.jump && player.grounded) {
    player.vy = NES_JUMP_IMPULSE;
    player.grounded = false;
  }

  player.vy -= NES_GRAVITY * dt;
  player.y += player.vy * dt;
  if (player.y <= stage.groundY) {
    player.y = stage.groundY;
    player.vy = 0;
    player.grounded = true;
  }

  player.invulnerabilityTimer = Math.max(0, player.invulnerabilityTimer - dt);
  player.hurtTimer = Math.max(0, player.hurtTimer - dt);
  player.attackTimer = Math.max(0, player.attackTimer - dt);

  const secrets = stage.secrets;
  if (secrets) {
    for (const secret of secrets) {
      const withinX = player.x >= secret.x && player.x <= secret.x + secret.width;
      if (!withinX) continue;
      if (secret.kind === 'pit') {
        if (wasFalling) return { secret: { kind: 'pit' } };
      } else if (wasGrounded) {
        return { secret: { kind: secret.kind } };
      }
    }
  }

  return {};
}