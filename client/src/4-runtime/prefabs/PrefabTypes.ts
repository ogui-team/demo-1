export interface PrefabId {
  id: string;
}

export interface PrefabData {
  mesh?: string;
  material?: string;
  components?: Record<string, any>;
  metadata?: {
    category?: string;
    spawnRate?: number;
    difficulty?: string;
  };
}

// Specific types for custom prefabs
export interface RockLargeData extends PrefabData {
  collider: {
    shape: 'box';
    size: { width: number; height: number; depth: number; };
    isStatic: boolean;
  };
  tags: string[];
}

export interface TypicalHorrorData extends PrefabData {
  shader?: string;
  pickup?: {
    enabled: boolean;
    interactionRange: number;
  };
}