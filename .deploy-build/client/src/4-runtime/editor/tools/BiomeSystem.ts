import { editorError, editorInfo, editorLog, editorWarn } from '../EditorLogger';
/**
 * Biome System
 * Manages different room biomes with associated assets and visual properties
 * 
 * Each biome defines:
 * - Color scheme for walls and floors
 * - Material textures/patterns
 * - Ambient lighting
 * - Prefab assets (decorations, props)
 * 
 * Usage:
 * ```
 * const biomeSystem = new BiomeSystem();
 * biomeSystem.assignBiomeToRoom(floorEntityId, 'forest');
 * const assets = biomeSystem.getAssetsForBiome('forest');
 * ```
 */

export type BiomeType = 'default' | 'forest' | 'cave' | 'ruins' | 'temple' | 'void';

export interface BiomeDefinition {
  name: BiomeType;
  label: string;
  floorColor: number;
  wallColor: number;
  ambientColor: number;
  ambientIntensity: number;
  fogColor?: number;
  fogDistance?: number;
  assetPrefabs: string[];
  ambientSound?: string;
  description: string;
}

export interface RoomBiomeAssignment {
  roomId: string;
  biome: BiomeType;
  assignedAt: number;
}

const BIOME_DEFINITIONS: Record<BiomeType, BiomeDefinition> = {
  default: {
    name: 'default',
    label: 'Default',
    floorColor: 0x6b7a6b,
    wallColor: 0x8fac8f,
    ambientColor: 0xffffff,
    ambientIntensity: 0.8,
    assetPrefabs: ['crate_supply', 'barrel_rust', 'rock_rubble_pile'],
    description: 'Neutral stone environment',
  },
  forest: {
    name: 'forest',
    label: 'Forest',
    floorColor: 0x4a5d2f,
    wallColor: 0x6b8c4d,
    ambientColor: 0xc4e87c,
    ambientIntensity: 1.0,
    fogColor: 0x8fb88f,
    fogDistance: 100,
    assetPrefabs: ['tree_pine', 'tree_dead', 'vegetation_grass_cluster', 'vegetation_mushroom_cluster'],
    ambientSound: 'forest_ambient',
    description: 'Lush forest with natural vegetation',
  },
  cave: {
    name: 'cave',
    label: 'Cave',
    floorColor: 0x3a3a3a,
    wallColor: 0x4d4d4d,
    ambientColor: 0x6b8f8f,
    ambientIntensity: 0.5,
    fogColor: 0x2a2a2a,
    fogDistance: 50,
    assetPrefabs: ['rock_large', 'rock_rubble_pile', 'vegetation_mushroom_cluster', 'pillar_industrial_beam'],
    ambientSound: 'cave_drip',
    description: 'Dark underground cavern',
  },
  ruins: {
    name: 'ruins',
    label: 'Ruins',
    floorColor: 0x8b7355,
    wallColor: 0xa0826d,
    ambientColor: 0xffe6cc,
    ambientIntensity: 0.9,
    assetPrefabs: ['pillar_gothic', 'castle_arch', 'rock_rubble_pile', 'rock_large'],
    ambientSound: 'wind_ruins',
    description: 'Abandoned architectural remains and spolia from collapsed giants',
  },
  temple: {
    name: 'temple',
    label: 'Temple',
    floorColor: 0x9d8f6b,
    wallColor: 0xb8a589,
    ambientColor: 0xffd9a8,
    ambientIntensity: 1.1,
    assetPrefabs: ['pillar_gothic', 'castle_floor_tile', 'castle_arch', 'hanging_light'],
    ambientSound: 'temple_echo',
    description: 'Sacred ceremonial space',
  },
  void: {
    name: 'void',
    label: 'Void',
    floorColor: 0x0a0a1a,
    wallColor: 0x1a1a3a,
    ambientColor: 0x6b4dff,
    ambientIntensity: 0.6,
    fogColor: 0x0a0a0a,
    fogDistance: 30,
    assetPrefabs: ['pillar_industrial_beam', 'castle_window', 'rock_large', 'dungeon_corner'],
    ambientSound: 'void_hum',
    description: 'Otherworldly void dimension',
  },
};

export class BiomeSystem {
  private roomBiomeMap: Map<string, RoomBiomeAssignment> = new Map();
  /**
   * A shallow copy of the module table, made per instance.
   *
   * This was assigned `BIOME_DEFINITIONS` directly — a reference, not a copy.
   * `updateBiomeDefinition` then replaced an entry on that object, which is the
   * module-level constant: so editing a biome in one `BiomeSystem` instance
   * changed it for every other instance, and for anything that imported the
   * table later. Nothing resets it either, so the mutation outlived the session
   * that caused it.
   *
   * Spread-copying the table is enough, because every entry is replaced whole
   * below rather than mutated field by field.
   */
  private biomeDefs: Record<BiomeType, BiomeDefinition> = { ...BIOME_DEFINITIONS };

  /**
   * Get all available biomes
   */
  getAvailableBiomes(): BiomeDefinition[] {
    return Object.values(this.biomeDefs);
  }

  /**
   * Get a specific biome definition
   */
  getBiomeDefinition(biome: BiomeType): BiomeDefinition | null {
    return this.biomeDefs[biome] || null;
  }

  /**
   * Assign a biome to a room (identified by floor entity ID)
   */
  assignBiomeToRoom(roomId: string, biome: BiomeType): void {
    if (!this.biomeDefs[biome]) {
      editorWarn('[BiomeSystem] Unknown biome type', { biome, available: Object.keys(this.biomeDefs) });
      return;
    }

    this.roomBiomeMap.set(roomId, {
      roomId,
      biome,
      assignedAt: Date.now(),
    });

    editorLog('[BiomeSystem] Room assigned to biome', {
      roomId,
      biome,
      label: this.biomeDefs[biome].label,
    });
  }

  /**
   * Get the biome assigned to a room
   */
  getRoomBiome(roomId: string): BiomeType | null {
    const assignment = this.roomBiomeMap.get(roomId);
    return assignment ? assignment.biome : null;
  }

  /**
   * Get all asset prefabs for a biome
   */
  getAssetsForBiome(biome: BiomeType): string[] {
    const def = this.biomeDefs[biome];
    return def ? [...def.assetPrefabs] : [];
  }

  /**
   * Get color theme for a biome (floor and wall colors)
   */
  getColorTheme(biome: BiomeType): {
    floorColor: number;
    wallColor: number;
    ambientColor: number;
    ambientIntensity: number;
  } | null {
    const def = this.biomeDefs[biome];
    if (!def) return null;

    return {
      floorColor: def.floorColor,
      wallColor: def.wallColor,
      ambientColor: def.ambientColor,
      ambientIntensity: def.ambientIntensity,
    };
  }

  /**
   * Get atmospheric properties (fog, lighting) for a biome
   */
  getAtmosphere(biome: BiomeType): {
    fogColor?: number;
    fogDistance?: number;
    ambientSound?: string;
  } | null {
    const def = this.biomeDefs[biome];
    if (!def) return null;

    return {
      fogColor: def.fogColor,
      fogDistance: def.fogDistance,
      ambientSound: def.ambientSound,
    };
  }

  /**
   * List all rooms and their assigned biomes
   */
  getAllRoomAssignments(): RoomBiomeAssignment[] {
    return Array.from(this.roomBiomeMap.values());
  }

  /**
   * Clear all room assignments (typically on map reset)
   */
  clearAllAssignments(): void {
    this.roomBiomeMap.clear();
  }

  /**
   * Export biome assignments for saving
   */
  exportAssignments(): Record<string, BiomeType> {
    const exported: Record<string, BiomeType> = {};
    for (const [roomId, assignment] of this.roomBiomeMap.entries()) {
      exported[roomId] = assignment.biome;
    }
    return exported;
  }

  /**
   * Import biome assignments from saved data
   */
  importAssignments(data: Record<string, string>): void {
    for (const [roomId, biomeStr] of Object.entries(data)) {
      const biome = biomeStr as BiomeType;
      if (this.biomeDefs[biome]) {
        this.assignBiomeToRoom(roomId, biome);
      }
    }
  }

  /**
   * Update a biome definition (for customization)
   */
  updateBiomeDefinition(biome: BiomeType, updates: Partial<BiomeDefinition>): void {
    if (!this.biomeDefs[biome]) {
      editorWarn('[BiomeSystem] Cannot update unknown biome', { biome });
      return;
    }

    this.biomeDefs[biome] = {
      ...this.biomeDefs[biome],
      ...updates,
    };

    editorLog('[BiomeSystem] Biome definition updated', { biome, updates });
  }
}
