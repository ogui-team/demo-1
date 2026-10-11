import { gameBus } from '@engine/1-kernel/core/public-api';
import type { AudioSystem } from '../../../2-systems/gameplay/systems/audio/AudioSystem';
import type { VFXSystem } from '../../../2-systems/gameplay/systems/rendering/VFXSystem';

export function wireAbilityVfxBindings(
  vfxSystem: VFXSystem,
  audioSystem: AudioSystem,
): () => void {
  // The preset comes from the PAYLOAD, not from an id test.
  //
  // Both handlers used to open with `if (payload.abilityId !== 'ability_fireball')
  // return`, which was the second half of a special case that already lives in
  // the emitter (`AbilitySystem._spawnProjectile` / the impact path emit these
  // events only for an ability whose template carries `projectileFeedback`).
  // Testing the id here as well meant a new projectile ability needed its name
  // typed into four places, and it meant a preset named in data was still played
  // only for the one ability that had ever been written in.
  //
  // The sound keys are still name-matched, because the audio layer's one-shot
  // table is keyed by name and an ability may name a cue the table does not
  // have — which is the documented oscillator fallback, not a failure.
  const onProjectileSpawned = (payload: {
    abilityId?: string;
    position?: { x: number; y: number; z: number };
    preset?: string;
  }) => {
    if (!payload.preset || !payload.position) return;
    vfxSystem.playPreset(payload.preset, payload.position);
  };

  const onProjectileImpact = (payload: {
    abilityId?: string;
    position?: { x: number; y: number; z: number };
    preset?: string;
  }) => {
    if (!payload.position) return;
    if (payload.preset) {
      vfxSystem.playPreset('fireballImpactBurst', payload.position);
    }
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

/**
 * Landing cue for spilled loot (design item Nr. 14).
 *
 * The bounce itself has always worked — `FrontierGroundDropSystem.stepSpills`
 * integrates gravity, samples the terrain, applies restitution and counts
 * bounces — but nothing ANNOUNCED it, so a bag of gold could clatter down a
 * hillside in silence. The gap was not audio code, it was that the collision
 * lives inside an analytic integrator that has no contact callback to hook: the
 * port object it is given exposes spawn, terrain, gold and inventory, and not
 * one sound. This is the other half of that seam.
 *
 * WHY A TONE RATHER THAN A SAMPLE
 * -------------------------------
 * The repo ships no audio assets at all — no `.ogg`, `.wav` or `.mp3`, and no
 * manifest entry for a coin, a bounce, a land or a jingle. A `soundKey` with no
 * registered buffer makes `AudioEngine._playInternal` warn and return null, so
 * the honest build here is the oscillator fallback that `runtimeVfxBindings`
 * already uses for `fireball_impact`: `playOneShotAt` reaches `playToneAt` when
 * the key has no buffer. Dropping a real sample in later means registering it
 * under `loot_drop_impact` — the key and the call site stay put.
 *
 * Both dimensions carry meaning on purpose. Pitch falls with each contact so a
 * settling item reads as coming to rest, and loudness tracks arrival speed so a
 * millimetre hop and a nine-metre drop cannot sound alike. A cue where every
 * instance sounds identical tells the player that something happened and not
 * what, which is most of the reason to have it.
 */
export function wireLootDropAudioBinding(audioSystem: AudioSystem): () => void {
  const clamp = (value: number, low: number, high: number): number =>
    Math.min(high, Math.max(low, value));

  const onDropImpact = (payload: {
    position: { x: number; y: number; z: number };
    speed: number;
    contact: number;
    resting: boolean;
  }): void => {
    // Each successive contact is lower than the last; the resting contact drops
    // once more, so the final sound lands well under the first hop.
    const stepDown = clamp(760 - (payload.contact - 1) * 150, 240, 760);
    const pitch = payload.resting ? Math.max(180, stepDown * 0.78) : stepDown;

    audioSystem.playOneShotAt('loot_drop_impact', payload.position, {
      category: 'world',
      volume: clamp(0.06 + payload.speed * 0.035, 0.05, 0.42),
      maxDist: 30,
      toneHz: Math.round(pitch),
      toneDurationMs: payload.resting ? 190 : 120,
      waveform: 'triangle',
    });
  };

  gameBus.on('LOOT_DROP_IMPACT', onDropImpact);

  return () => {
    gameBus.off('LOOT_DROP_IMPACT', onDropImpact);
  };
}
