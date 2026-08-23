export interface Vector3Like {
  x: number;
  y: number;
  z: number;
}

export type DriftDefusalTeam = 'attackers' | 'defenders' | 'neutral';

export interface BombSite {
  id: string;
  name: string;
  position: Vector3Like;
  radius: number;
  epoch: number;
}

export interface DriftRouteWaypoint extends Vector3Like {
  order: number;
}

export interface DriftRoute {
  id: string;
  name: string;
  startSite: string;
  waypoints: DriftRouteWaypoint[];
  durationSec: number;
  epoch: number;
}

export interface SpawnZone {
  id: string;
  name: string;
  team: DriftDefusalTeam;
  position: Vector3Like;
  radius: number;
  epoch: number;
}

export interface MapObjectives {
  bombSites: BombSite[];
  driftRoutes: DriftRoute[];
  spawnZones: SpawnZone[];
  buyZones: SpawnZone[];
}

export interface BuyableItem {
  id: string;
  name: string;
  category: 'primary' | 'secondary' | 'utility' | 'armor';
  cost: number;
  canMultiPurchase: boolean;
}

export interface DriftDefusalEconomyConfig {
  startingBudget: number;
  roundWinReward: number;
  roundLossPenalty: number;
  minimumBalance: number;
  killReward: number;
  maxBudget: number;
}

export const DRIFT_DEFUSAL_ECONOMY_CONFIG: DriftDefusalEconomyConfig = {
  startingBudget: 2400,
  roundWinReward: 3200,
  roundLossPenalty: 800,
  minimumBalance: 1400,
  killReward: 300,
  maxBudget: 16000,
};

export const DRIFT_DEFUSAL_SHOP_ITEMS: Record<string, BuyableItem> = {
  rifle_ar: {
    id: 'rifle_ar',
    name: 'Assault Rifle',
    category: 'primary',
    cost: 2900,
    canMultiPurchase: false,
  },
  rifle_awp: {
    id: 'rifle_awp',
    name: 'AWP Sniper',
    category: 'primary',
    cost: 4750,
    canMultiPurchase: false,
  },
  smg_mp7: {
    id: 'smg_mp7',
    name: 'MP7 SMG',
    category: 'primary',
    cost: 1900,
    canMultiPurchase: false,
  },
  shotgun_mag7: {
    id: 'shotgun_mag7',
    name: 'MAG-7 Shotgun',
    category: 'primary',
    cost: 2050,
    canMultiPurchase: false,
  },
  pistol_standard: {
    id: 'pistol_standard',
    name: 'Standard Pistol',
    category: 'secondary',
    cost: 500,
    canMultiPurchase: false,
  },
  pistol_heavy: {
    id: 'pistol_heavy',
    name: 'Desert Eagle',
    category: 'secondary',
    cost: 700,
    canMultiPurchase: false,
  },
  grenade_frag: {
    id: 'grenade_frag',
    name: 'Frag Grenade',
    category: 'utility',
    cost: 300,
    canMultiPurchase: true,
  },
  grenade_smoke: {
    id: 'grenade_smoke',
    name: 'Smoke Grenade',
    category: 'utility',
    cost: 200,
    canMultiPurchase: true,
  },
  utility_flashbang: {
    id: 'utility_flashbang',
    name: 'Flashbang',
    category: 'utility',
    cost: 200,
    canMultiPurchase: true,
  },
  utility_defuse_kit: {
    id: 'utility_defuse_kit',
    name: 'Defuse Kit',
    category: 'utility',
    cost: 400,
    canMultiPurchase: false,
  },
  armor_light: {
    id: 'armor_light',
    name: 'Light Armor',
    category: 'armor',
    cost: 400,
    canMultiPurchase: false,
  },
  armor_heavy: {
    id: 'armor_heavy',
    name: 'Heavy Armor + Helmet',
    category: 'armor',
    cost: 1000,
    canMultiPurchase: false,
  },
};

export const DRIFT_DEFUSAL_DEFAULT_OBJECTIVES: MapObjectives = {
  bombSites: [
    {
      id: 'site_a',
      name: 'Site A',
      position: { x: 50, y: 0, z: 50 },
      radius: 10,
      epoch: 0,
    },
    {
      id: 'site_b',
      name: 'Site B',
      position: { x: -50, y: 0, z: 50 },
      radius: 10,
      epoch: 0,
    },
  ],
  driftRoutes: [
    {
      id: 'route_a_left',
      name: 'Site A → Left Path',
      startSite: 'site_a',
      waypoints: [
        { x: 50, y: 0, z: 50, order: 0 },
        { x: 30, y: 5, z: 60, order: 1 },
        { x: 10, y: 10, z: 70, order: 2 },
        { x: -10, y: 8, z: 65, order: 3 },
        { x: -30, y: 5, z: 60, order: 4 },
      ],
      durationSec: 30,
      epoch: 0,
    },
    {
      id: 'route_a_right',
      name: 'Site A → Right Path',
      startSite: 'site_a',
      waypoints: [
        { x: 50, y: 0, z: 50, order: 0 },
        { x: 50, y: 5, z: 70, order: 1 },
        { x: 45, y: 10, z: 85, order: 2 },
        { x: 20, y: 8, z: 80, order: 3 },
        { x: 0, y: 5, z: 90, order: 4 },
      ],
      durationSec: 30,
      epoch: 0,
    },
    {
      id: 'route_b_left',
      name: 'Site B → Left Path',
      startSite: 'site_b',
      waypoints: [
        { x: -50, y: 0, z: 50, order: 0 },
        { x: -50, y: 5, z: 70, order: 1 },
        { x: -45, y: 10, z: 85, order: 2 },
        { x: -20, y: 8, z: 80, order: 3 },
        { x: 0, y: 5, z: 90, order: 4 },
      ],
      durationSec: 30,
      epoch: 0,
    },
  ],
  spawnZones: [
    {
      id: 'spawn_attackers',
      name: 'Attacker Spawn',
      team: 'attackers',
      position: { x: 0, y: 0, z: -50 },
      radius: 15,
      epoch: 0,
    },
    {
      id: 'spawn_defenders',
      name: 'Defender Spawn',
      team: 'defenders',
      position: { x: 0, y: 0, z: 0 },
      radius: 15,
      epoch: 0,
    },
  ],
  buyZones: [
    {
      id: 'buy_spawn_attackers',
      name: 'Attacker Buy Zone',
      team: 'attackers',
      position: { x: 0, y: 0, z: -50 },
      radius: 20,
      epoch: 0,
    },
    {
      id: 'buy_spawn_defenders',
      name: 'Defender Buy Zone',
      team: 'defenders',
      position: { x: 0, y: 0, z: 0 },
      radius: 20,
      epoch: 0,
    },
    {
      id: 'buy_center_shop',
      name: 'Central Shop',
      team: 'neutral',
      position: { x: 0, y: 0, z: 25 },
      radius: 18,
      epoch: 0,
    },
  ],
};

export const DRIFT_DEFUSAL_DEBUG_OBJECTIVES: MapObjectives = {
  bombSites: [
    {
      id: 'site_alpha',
      name: 'Site Alpha',
      position: { x: 18, y: 0, z: 10 },
      radius: 7,
      epoch: 1,
    },
    {
      id: 'site_bravo',
      name: 'Site Bravo',
      position: { x: -18, y: 0, z: 10 },
      radius: 7,
      epoch: 1,
    },
  ],
  driftRoutes: [
    {
      id: 'route_alpha_escort',
      name: 'Alpha Escort Corridor',
      startSite: 'site_alpha',
      waypoints: [
        { x: 18, y: 0.6, z: 10, order: 0 },
        { x: 10, y: 1.0, z: 16, order: 1 },
        { x: 2, y: 1.2, z: 20, order: 2 },
        { x: -8, y: 0.9, z: 18, order: 3 },
        { x: -16, y: 0.7, z: 14, order: 4 },
      ],
      durationSec: 26,
      epoch: 1,
    },
    {
      id: 'route_bravo_escort',
      name: 'Bravo Escort Corridor',
      startSite: 'site_bravo',
      waypoints: [
        { x: -18, y: 0.6, z: 10, order: 0 },
        { x: -10, y: 0.9, z: 16, order: 1 },
        { x: -2, y: 1.1, z: 20, order: 2 },
        { x: 8, y: 0.9, z: 18, order: 3 },
        { x: 16, y: 0.7, z: 14, order: 4 },
      ],
      durationSec: 26,
      epoch: 1,
    },
  ],
  spawnZones: [
    {
      id: 'spawn_attackers_debug',
      name: 'Attack Spawn',
      team: 'attackers',
      position: { x: 0, y: 0, z: -16 },
      radius: 6,
      epoch: 1,
    },
    {
      id: 'spawn_defenders_debug',
      name: 'Defend Spawn',
      team: 'defenders',
      position: { x: 0, y: 0, z: 22 },
      radius: 6,
      epoch: 1,
    },
  ],
  buyZones: [
    {
      id: 'buy_attackers_debug',
      name: 'Attack Buy',
      team: 'attackers',
      position: { x: 0, y: 0, z: -16 },
      radius: 9,
      epoch: 1,
    },
    {
      id: 'buy_defenders_debug',
      name: 'Defend Buy',
      team: 'defenders',
      position: { x: 0, y: 0, z: 22 },
      radius: 9,
      epoch: 1,
    },
    {
      id: 'buy_center_debug',
      name: 'Center Shop',
      team: 'neutral',
      position: { x: 0, y: 0, z: 3 },
      radius: 10,
      epoch: 1,
    },
  ],
};
