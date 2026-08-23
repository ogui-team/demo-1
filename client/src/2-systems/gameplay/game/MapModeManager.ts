export type GameModeMapCategory = 'horde' | 'drift_defusal' | 'freeplay' | 'rts';

export interface MapModeDefinition {
  mode: GameModeMapCategory;
  publicId: string;
  internalId: string;
  label: string;
  description: string;
}

const MAP_MODE_DEFINITIONS: ReadonlyArray<MapModeDefinition> = [
  {
    mode: 'horde',
    publicId: 'ZM_horde_default',
    internalId: 'horde_arena',
    label: 'Horde Arena',
    description: 'Default Horde arena for chamber combat and endless waves.',
  },
  {
    mode: 'drift_defusal',
    publicId: 'DD_default',
    internalId: 'map_default',
    label: 'Drift Defusal Default',
    description: 'Flat test map optimized for Drift Defusal gameplay.',
  },
  {
    mode: 'drift_defusal',
    publicId: 'DD_forest_arena',
    internalId: 'forest_arena',
    label: 'Drift Defusal Forest',
    description: 'Forest arena adapted for Drift Defusal rounds.',
  },
  {
    mode: 'freeplay',
    publicId: 'FP_default',
    internalId: 'map_default',
    label: 'Freeplay Default',
    description: 'Default sandbox map for freeplay exploration.',
  },
  {
    mode: 'freeplay',
    publicId: 'FP_forest_arena',
    internalId: 'forest_arena',
    label: 'Freeplay Forest',
    description: 'Forest sandbox map for freeplay.',
  },
  {
    mode: 'rts',
    publicId: 'VS_rts_test_arena',
    internalId: 'rts_test_arena',
    label: 'RTS Test Arena',
    description: 'RTS test arena with squad-level layout.',
  },
];

function findDefinitionByPublicId(publicId: string): MapModeDefinition | undefined {
  return MAP_MODE_DEFINITIONS.find((entry) => entry.publicId === publicId);
}

function findDefinitionByInternalId(internalId: string): MapModeDefinition | undefined {
  return MAP_MODE_DEFINITIONS.find((entry) => entry.internalId === internalId);
}

export const MapModeManager = {
  listAllPublicMapIds(): string[] {
    return MAP_MODE_DEFINITIONS.map((entry) => entry.publicId);
  },

  listMapsForMode(mode: GameModeMapCategory): MapModeDefinition[] {
    return MAP_MODE_DEFINITIONS.filter((entry) => entry.mode === mode);
  },

  getDefaultMapPublicId(mode: GameModeMapCategory): string {
    const entry = this.listMapsForMode(mode)[0];
    return entry?.publicId ?? 'default';
  },

  getDefaultMapInternalId(mode: GameModeMapCategory): string {
    const entry = this.listMapsForMode(mode)[0];
    return entry?.internalId ?? 'map_default';
  },

  resolveInternalMapId(rawMapId: string): string {
    if (!rawMapId || rawMapId === 'default') {
      return 'map_default';
    }

    const managed = findDefinitionByPublicId(rawMapId);
    if (managed) {
      return managed.internalId;
    }

    return rawMapId;
  },

  resolveLaunchMapId(
    mode: GameModeMapCategory,
    requestedMapId: string | undefined,
    defaultInternalMapId: string,
  ): string {
    if (!requestedMapId || requestedMapId === 'default') {
      return defaultInternalMapId;
    }

    const managed = findDefinitionByPublicId(requestedMapId);
    if (managed && managed.mode === mode) {
      return managed.internalId;
    }

    const directInternalMatch = findDefinitionByInternalId(requestedMapId);
    if (directInternalMatch && directInternalMatch.mode === mode) {
      return requestedMapId;
    }

    return defaultInternalMapId;
  },

  getLabelForMapId(mapId: string): string {
    const managed = findDefinitionByPublicId(mapId) ?? findDefinitionByInternalId(mapId);
    return managed?.label ?? mapId;
  },
};
