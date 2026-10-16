/**
 * Social / meme mechanics — shared contracts.
 *
 * Consumable social items players can activate for humorous or tactical effect:
 * distress rocket, ego banner, cursed bait, soul-tether, herd rodeo.
 * Each has a cooldown, radius, and effect that applies to nearby players.
 */

export type SocialMechanicId =
  | 'distress_rocket'
  | 'ego_banner'
  | 'cursed_bait'
  | 'soul_tether'
  | 'herd_rodeo';

export type SocialMechanicEffect =
  | 'summon_help'
  | 'taunt_aura'
  | 'attract_mobs'
  | 'bind_players'
  | 'force_follow';

export interface SocialMechanic {
  readonly id: SocialMechanicId;
  readonly name: string;
  readonly description: string;
  readonly cooldownSeconds: number;
  /** Range in metres the effect reaches from the activator. */
  readonly range: number;
  /** Duration in metres/seconds the effect lingers. */
  readonly durationSeconds: number;
  /** Visual effect key for the activation. */
  readonly visualEffect: string;
  /** Audio sting played on activation. */
  readonly audioSting: string;
  /** Effect type applied to targets in range. */
  readonly effect: SocialMechanicEffect;
}

export interface SocialMechanicActivationRequest {
  mechanicId: SocialMechanicId;
  playerId: string;
  x: number;
  z: number;
}

export interface SocialMechanicActivationResult {
  mechanicId: SocialMechanicId;
  playerId: string;
  success: boolean;
  reason?: string;
  cooldownUntil: number;
}

/** The five social mechanics, authored once, read by both sides. */
export const SOCIAL_MECHANICS: readonly SocialMechanic[] = [
  {
    id: 'distress_rocket',
    name: 'Distress Rocket',
    description: 'Fires a flare rocket that summons nearby allies to your position.',
    cooldownSeconds: 60,
    range: 40,
    durationSeconds: 0,
    visualEffect: 'rocket_trail',
    audioSting: 'rocket_launch',
    effect: 'summon_help',
  },
  {
    id: 'ego_banner',
    name: 'Ego Banner',
    description: 'Plants a banner that increases your threat radius and draws aggro.',
    cooldownSeconds: 30,
    range: 12,
    durationSeconds: 15,
    visualEffect: 'banner_plant',
    audioSting: 'fanfare',
    effect: 'taunt_aura',
  },
  {
    id: 'cursed_bait',
    name: 'Cursed Bait',
    description: 'Throws bait that attracts all nearby mobs to a single point.',
    cooldownSeconds: 45,
    range: 25,
    durationSeconds: 10,
    visualEffect: 'bait_throw',
    audioSting: 'bait_splash',
    effect: 'attract_mobs',
  },
  {
    id: 'soul_tether',
    name: 'Soul Tether',
    description: 'Tethers two players together — damage is shared between them.',
    cooldownSeconds: 40,
    range: 15,
    durationSeconds: 20,
    visualEffect: 'tether_line',
    audioSting: 'tether_pull',
    effect: 'bind_players',
  },
  {
    id: 'herd_rodeo',
    name: 'Herd Rodeo',
    description: 'Forces all nearby mobs to follow you in a chaotic procession.',
    cooldownSeconds: 50,
    range: 30,
    durationSeconds: 12,
    visualEffect: 'rodeo_dust',
    audioSting: 'rodeo_horn',
    effect: 'force_follow',
  },
];

export function resolveSocialMechanic(mechanicId: SocialMechanicId): SocialMechanic | null {
  for (const m of SOCIAL_MECHANICS) {
    if (m.id === mechanicId) return m;
  }
  return null;
}

export function isValidSocialMechanicId(id: string): id is SocialMechanicId {
  return SOCIAL_MECHANICS.some((m) => m.id === id);
}
