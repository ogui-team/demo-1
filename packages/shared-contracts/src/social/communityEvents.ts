/**
 * Community event script DSL + 5 one-click templates (E14).
 *
 * Declarative only: no eval/new Function. The server validates caps and bounds
 * before execution and runs the steps as a deterministic state machine. Polls
 * hold 2-4 candidates and start the winner automatically.
 */

export type EventScope = 'overworld' | 'all_non_raid' | 'opt_in_only';

export type CommunityEventStep =
  | { type: 'announce'; title: string; subtitle?: string; bannerStyle?: 'info' | 'gold' | 'danger' | 'purple' }
  | { type: 'set_environment'; timeOfDayHours?: number; weather?: string; fogPreset?: string; durationSeconds?: number }
  | { type: 'teleport_players'; targetPos: [number, number, number]; spreadRadiusM: number; mode: 'immediate_overworld' | 'opt_in_portal'; saveReturnAnchor: boolean }
  | { type: 'set_world_modifier'; lootMultiplier?: number; xpMultiplier?: number; gravityScale?: number; pvpEnabled?: boolean; infiniteStamina?: boolean; durationSeconds: number }
  | { type: 'spawn_wave'; enemyArchetype: string; count: number; centerPos: [number, number, number]; radiusM: number; hpScale?: number; label?: string }
  | { type: 'spawn_boss'; bossArchetype: string; name: string; pos: [number, number, number]; hpScale: number; guaranteedLootTier?: string }
  | { type: 'wait'; seconds: number }
  | { type: 'wait_cleared'; timeoutSeconds: number }
  | { type: 'grant_rewards'; gold?: number; itemPoolId?: string; title?: string; postToChronicle: boolean }
  | { type: 'restore_world'; returnTeleportedPlayers: boolean };

export interface CommunityEventScript {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly scope: EventScope;
  readonly maxDurationSeconds: number;
  readonly steps: readonly CommunityEventStep[];
}

export interface CommunityPollState {
  readonly pollId: string;
  readonly candidates: readonly CommunityEventScript[]; // 2-4
  readonly votes: ReadonlyMap<string, number>; // accountId -> candidateIndex
  readonly startsOnTie: boolean;
}

export interface ScheduledCommunityEvent {
  readonly id: string;
  readonly scriptId: string;
  readonly cron?: string;
  readonly intervalSeconds?: number;
  readonly atHour?: number; // exact server hour
}

export const MAX_EVENT_MOBS = 60;
export const MAX_STEPS = 50;

export const AURELIA_EVENT_TEMPLATES: readonly CommunityEventScript[] = [
  {
    id: 'evt_bloodmoon_siege',
    name: 'Blutmond-Belagerung vor Aurelia Haven',
    scope: 'overworld',
    maxDurationSeconds: 600,
    steps: [
      { type: 'announce', title: 'DER BLUTMOND STEIGT AUF!', subtitle: 'Alle Helden vors Stadttor!', bannerStyle: 'danger' },
      { type: 'set_environment', timeOfDayHours: 23.5, weather: 'storm', fogPreset: 'bloodmoon', durationSeconds: 480 },
      { type: 'wait', seconds: 15 },
      { type: 'spawn_wave', enemyArchetype: 'undead_skirmisher', count: 20, centerPos: [0, 0, 145], radiusM: 28, hpScale: 1.3, label: 'Blutmond-Vorhut' },
      { type: 'wait_cleared', timeoutSeconds: 180 },
      { type: 'spawn_boss', bossArchetype: 'golem_boss', name: 'Kriegsfürst des Blutmondes', pos: [0, 0, 165], hpScale: 3.5, guaranteedLootTier: 'unique' },
      { type: 'wait_cleared', timeoutSeconds: 240 },
      { type: 'grant_rewards', gold: 350, itemPoolId: 'bloodmoon_cache', title: 'Blutmond-Verteidiger', postToChronicle: true },
      { type: 'restore_world', returnTeleportedPlayers: false },
    ],
  },
  {
    id: 'evt_glider_olympia',
    name: 'Gleiter-Olympia vom Iron Ridge',
    scope: 'opt_in_only',
    maxDurationSeconds: 300,
    steps: [
      { type: 'announce', title: 'GLEITER-OLYMPIA!', subtitle: '[J] beitreten – Abflug in 20s!', bannerStyle: 'gold' },
      { type: 'teleport_players', targetPos: [-1450, 128, 1200], spreadRadiusM: 12, mode: 'opt_in_portal', saveReturnAnchor: true },
      { type: 'set_world_modifier', infiniteStamina: true, durationSeconds: 240 },
      { type: 'announce', title: 'AUF DIE PLÄTZE... FLIEGT!', subtitle: 'Segelt zum Aurelia-See-Steg!', bannerStyle: 'info' },
      { type: 'wait', seconds: 180 },
      { type: 'grant_rewards', gold: 250, postToChronicle: true },
      { type: 'restore_world', returnTeleportedPlayers: true },
    ],
  },
  {
    id: 'evt_lake_goblin_rush',
    name: 'Schatzgoblin-Sturm am Spiegel-See',
    scope: 'overworld',
    maxDurationSeconds: 240,
    steps: [
      { type: 'announce', title: 'GOLDRAUSCH AM AURELIA-SEE!', subtitle: '18 Schatzgoblins! 2x Loot!', bannerStyle: 'gold' },
      { type: 'set_world_modifier', lootMultiplier: 2.0, durationSeconds: 210 },
      { type: 'spawn_wave', enemyArchetype: 'treasure_goblin', count: 18, centerPos: [-140, 0, 220], radiusM: 65, hpScale: 1.0, label: 'Fliehender Schatzgoblin' },
      { type: 'wait', seconds: 190 },
      { type: 'restore_world', returnTeleportedPlayers: false },
    ],
  },
  {
    id: 'evt_moon_arena_chaos',
    name: 'Low-Gravity Chaos-Arena',
    scope: 'opt_in_only',
    maxDurationSeconds: 360,
    steps: [
      { type: 'announce', title: 'CHAOS-ARENA OFFEN!', subtitle: '[J] für Mond-Gravitation im Aschekrater!', bannerStyle: 'purple' },
      { type: 'teleport_players', targetPos: [0, 10, -2200], spreadRadiusM: 25, mode: 'opt_in_portal', saveReturnAnchor: true },
      { type: 'set_world_modifier', gravityScale: 0.45, xpMultiplier: 2.0, pvpEnabled: true, durationSeconds: 300 },
      { type: 'wait', seconds: 300 },
      { type: 'grant_rewards', gold: 300, postToChronicle: true },
      { type: 'restore_world', returnTeleportedPlayers: true },
    ],
  },
  {
    id: 'evt_tavern_festival',
    name: 'Abendliches Tavernen-Festival',
    scope: 'overworld',
    maxDurationSeconds: 600,
    steps: [
      { type: 'announce', title: 'TAVERNEN-FESTIVAL IN AURELIA HAVEN!', subtitle: 'Doppeltes XP & Abendstimmung!', bannerStyle: 'gold' },
      { type: 'set_environment', timeOfDayHours: 19.5, weather: 'clear', durationSeconds: 600 },
      { type: 'set_world_modifier', xpMultiplier: 2.0, lootMultiplier: 1.25, durationSeconds: 600 },
      { type: 'wait', seconds: 600 },
      { type: 'restore_world', returnTeleportedPlayers: false },
    ],
  },
];
