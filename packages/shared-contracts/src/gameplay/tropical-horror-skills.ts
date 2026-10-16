/**
 * 70s Tropical Horror skills — shared contracts.
 *
 * Seven skills, each with a distinct visual/audio signature and gameplay effect.
 * Skill definitions live here so both client (preview/activation) and server
 * (validation/cooldown) read the same data.
 */

export type TropicalHorrorSkillId =
  | 'it_follows'
  | 'crash_zoom'
  | 'hallucinogenic_spore'
  | 'cursed_coconut'
  | 'voodoo_radio'
  | 'ragdoll_slip'
  | 'mirrored_dimension';

export type SkillVisualEffect = 'sepia' | 'contrast' | 'letterbox' | 'mirror' | 'vhs_glitch' | 'film_grain' | 'none';

export type SkillAudioSting = 'synth_sting' | 'vhs_glitch' | 'numbers_station' | 'coconut_thud' | 'none';

export interface TropicalHorrorSkill {
  readonly id: TropicalHorrorSkillId;
  readonly name: string;
  readonly description: string;
  readonly cooldownSeconds: number;
  readonly durationSeconds: number;
  readonly range: number;
  /** Visual effect applied while active (one per skill). */
  readonly visualEffect: SkillVisualEffect;
  /** Audio sting played on activation. */
  readonly audioSting: SkillAudioSting;
}

export interface SkillActivationRequest {
  skillId: TropicalHorrorSkillId;
  playerId: string;
  targetX?: number;
  targetZ?: number;
}

export interface SkillActivationResult {
  skillId: TropicalHorrorSkillId;
  playerId: string;
  success: boolean;
  reason?: string;
  cooldownUntil: number;
}

/** The seven skills, authored once, read by both sides. */
export const TROPICAL_HORROR_SKILLS: readonly TropicalHorrorSkill[] = [
  {
    id: 'it_follows',
    name: 'It Follows',
    description: 'Summons a relentless pursuer that tracks the target across the map.',
    cooldownSeconds: 45,
    durationSeconds: 0,
    range: 40,
    visualEffect: 'sepia',
    audioSting: 'synth_sting',
  },
  {
    id: 'crash_zoom',
    name: 'Crash-Zoom',
    description: 'Rapidly closes distance to a target with a dramatic zoom.',
    cooldownSeconds: 15,
    durationSeconds: 2,
    range: 25,
    visualEffect: 'contrast',
    audioSting: 'synth_sting',
  },
  {
    id: 'hallucinogenic_spore',
    name: 'Hallucinogenic Voodoo Spore',
    description: 'Releases spores that cause targets to see false enemies.',
    cooldownSeconds: 30,
    durationSeconds: 12,
    range: 20,
    visualEffect: 'letterbox',
    audioSting: 'vhs_glitch',
  },
  {
    id: 'cursed_coconut',
    name: 'Cursed Coconut',
    description: 'Throws a coconut that explodes on impact, dealing area damage.',
    cooldownSeconds: 20,
    durationSeconds: 0,
    range: 30,
    visualEffect: 'vhs_glitch',
    audioSting: 'coconut_thud',
  },
  {
    id: 'voodoo_radio',
    name: 'Voodoo Radio',
    description: 'Broadcasts eerie voices that draw nearby mobs to a location.',
    cooldownSeconds: 40,
    durationSeconds: 15,
    range: 35,
    visualEffect: 'film_grain',
    audioSting: 'numbers_station',
  },
  {
    id: 'ragdoll_slip',
    name: 'Ragdoll-Slip',
    description: 'Causes the target to lose footing and slide uncontrollably.',
    cooldownSeconds: 25,
    durationSeconds: 3,
    range: 15,
    visualEffect: 'mirror',
    audioSting: 'vhs_glitch',
  },
  {
    id: 'mirrored_dimension',
    name: 'Mirrored Dimension',
    description: 'Flips the world horizontally for a disorienting few seconds.',
    cooldownSeconds: 60,
    durationSeconds: 8,
    range: 0,
    visualEffect: 'mirror',
    audioSting: 'synth_sting',
  },
];

export function resolveSkill(skillId: TropicalHorrorSkillId): TropicalHorrorSkill | null {
  for (const skill of TROPICAL_HORROR_SKILLS) {
    if (skill.id === skillId) return skill;
  }
  return null;
}

export function isValidSkillId(id: string): id is TropicalHorrorSkillId {
  return TROPICAL_HORROR_SKILLS.some((s) => s.id === id);
}
