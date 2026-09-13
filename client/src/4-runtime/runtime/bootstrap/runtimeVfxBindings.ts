import { gameBus } from '@engine/1-kernel/core/public-api';
import type { AudioSystem } from '../../../2-systems/gameplay/systems/audio/AudioSystem';
import type { VFXSystem } from '../../../2-systems/gameplay/systems/rendering/VFXSystem';

export function wireAbilityVfxBindings(
  vfxSystem: VFXSystem,
  audioSystem: AudioSystem,
): () => void {
  const onProjectileSpawned = (payload: { abilityId?: string; position?: { x: number; y: number; z: number } }) => {
    if (payload.abilityId !== 'ability_fireball' || !payload.position) {
      return;
    }
    vfxSystem.playPreset('spawnBurst', payload.position);
  };

  const onProjectileImpact = (payload: { abilityId?: string; position?: { x: number; y: number; z: number } }) => {
    if (payload.abilityId !== 'ability_fireball' || !payload.position) {
      return;
    }
    vfxSystem.playPreset('fireballImpactBurst', payload.position);
    audioSystem.playOneShotAt('fireball_impact', payload.position, {
      category: 'weapon',
      volume: 0.18,
      maxDist: 28,
      toneHz: 220,
      toneDurationMs: 220,
      waveform: 'sawtooth',
    });
  };

  gameBus.on('ABILITY_PROJECTILE_SPAWNED', onProjectileSpawned);
  gameBus.on('ABILITY_PROJECTILE_IMPACT', onProjectileImpact);

  return () => {
    gameBus.off('ABILITY_PROJECTILE_SPAWNED', onProjectileSpawned);
    gameBus.off('ABILITY_PROJECTILE_IMPACT', onProjectileImpact);
  };
}
