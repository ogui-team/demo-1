/**
 * Aurelia Frontier prefabs — Sunwell meadow spawn camp and small settlement set dressing.
 *
 * Editor-placable via `BUILTIN_PREFABS`, so the editor can place them beside the
 * Aurelia world builder's authored structures without a second data source.
 */

import type { PrefabDefinition } from '@engine/2-systems/gameplay/systems/spawning/PrefabSystem';

/** Canvas camp tent for the Sunwell meadow spawn. */
export const SUNWELL_TENT: PrefabDefinition = {
  name: 'Sunwell Camp Tent',
  entityType: 'Prefab_Structure',
  color: 0xe9c460,
  networked: false,
  collider: { shape: 'box', size: { width: 2.2, height: 1.6, depth: 2.2 }, isStatic: true },
  compositeMesh: [
    { type: 'box', color: '#3e2723', scale: [3.0, 0.12, 3.0], position: [0, 0.06, 0] },
    { type: 'cylinder', color: '#5d4037', scale: [0.07, 0.07, 2.6], position: [0, 1.35, 0] },
    { type: 'box', color: '#4e342e', scale: [2.6, 1.15, 2.6], position: [0, 1.18, 0] },
    { type: 'box', color: '#3e2723', scale: [0.62, 0.55, 0.22], position: [0, 0.72, 1.32] },
  ],
  tags: ['tent', 'shelter', 'structure', 'camp'],
  metadata: {
    editorMetadata: {
      category: 'Structures_Set',
      displayName: 'Sunwell Camp Tent',
      description: 'Canvas camp tent for the Sunwell meadow spawn camp.',
      tags: ['tent', 'shelter', 'structure', 'camp'],
    },
  },
};

/** Small campfire with a point light. Editor-placable for camps and spawns. */
export const SUNWELL_CAMPFIRE: PrefabDefinition = {
  name: 'Sunwell Campfire',
  entityType: 'Prefab_Prop',
  color: 0xffa230,
  networked: false,
  collider: { shape: 'box', size: { width: 1.0, height: 0.5, depth: 1.0 }, isStatic: true },
  compositeMesh: [
    { type: 'box', color: '#3e2723', scale: [0.45, 0.14, 0.45], position: [-0.55, 0.12, -0.55] },
    { type: 'box', color: '#3e2723', scale: [0.45, 0.14, 0.45], position: [0.55, 0.12, -0.55] },
    { type: 'box', color: '#3e2723', scale: [0.45, 0.14, 0.45], position: [-0.55, 0.12, 0.55] },
    { type: 'box', color: '#3e2723', scale: [0.45, 0.14, 0.45], position: [0.55, 0.12, 0.55] },
    { type: 'box', color: '#5d4037', scale: [0.14, 0.14, 0.9], position: [-0.42, 0.26, 0] },
    { type: 'box', color: '#5d4037', scale: [0.14, 0.14, 0.9], position: [0.42, 0.26, 0] },
    { type: 'box', color: '#5d4037', scale: [0.9, 0.14, 0.14], position: [0, 0.26, -0.42] },
    { type: 'box', color: '#5d4037', scale: [0.9, 0.14, 0.14], position: [0, 0.26, 0.42] },
    { type: 'sphere', color: '#ffcc66', scale: [0.28, 0.28, 0.28], position: [0, 0.42, 0], animation: 'float' },
  ],
  components: [
    {
      name: 'light',
      data: {
        type: 'point',
        color: 0xffa230,
        intensity: 2.4,
        distance: 12,
        decay: 2,
        castShadow: true,
        shadowBias: -0.0005,
        shadowRadius: 2,
      },
    },
  ],
  tags: ['campfire', 'fire', 'light', 'fixture', 'camp'],
  metadata: {
    editorMetadata: {
      category: 'FX',
      displayName: 'Sunwell Campfire',
      description: 'Campfire with a point light. Editor-placable for camps and spawns.',
      tags: ['campfire', 'fire', 'light', 'camp'],
    },
  },
};

/** Single wooden fence post — chain several to guide the player along roads. */
export const SUNWELL_FENCE_POST: PrefabDefinition = {
  name: 'Sunwell Fence Post',
  entityType: 'Prefab_Prop',
  color: 0x6c462a,
  networked: false,
  collider: { shape: 'box', size: { width: 0.24, height: 1.4, depth: 0.24 }, isStatic: true },
  compositeMesh: [
    { type: 'box', color: '#5d4037', scale: [0.24, 1.4, 0.24], position: [0, 0.7, 0] },
    { type: 'box', color: '#4e342e', scale: [0.34, 0.16, 0.34], position: [0, 0.08, 0] },
    { type: 'box', color: '#4e342e', scale: [0.34, 0.16, 0.34], position: [0, 1.48, 0] },
  ],
  tags: ['fence', 'post', 'structure', 'barrier'],
  metadata: {
    editorMetadata: {
      category: 'Structures_Set',
      displayName: 'Sunwell Fence Post',
      description: 'Wooden fence post. Place several to line roads and camps.',
      tags: ['fence', 'post', 'structure', 'barrier'],
    },
  },
};

/** Short fence segment between posts. */
export const SUNWELL_FENCE_SEGMENT: PrefabDefinition = {
  name: 'Sunwell Fence Segment',
  entityType: 'Prefab_Prop',
  color: 0x6c462a,
  networked: false,
  collider: { shape: 'box', size: { width: 2.4, height: 1.0, depth: 0.2 }, isStatic: true },
  compositeMesh: [
    { type: 'box', color: '#5d4037', scale: [2.4, 0.9, 0.2], position: [0, 0.5, 0] },
    { type: 'box', color: '#4e342e', scale: [2.6, 0.22, 0.22], position: [0, 0.95, 0] },
  ],
  tags: ['fence', 'segment', 'structure', 'barrier'],
  metadata: {
    editorMetadata: {
      category: 'Structures_Set',
      displayName: 'Sunwell Fence Segment',
      description: 'Short fence segment between posts.',
      tags: ['fence', 'segment', 'structure', 'barrier'],
    },
  },
};

/** Standing lantern post with a warm point light. */
export const SUNWELL_LANTERN_POST: PrefabDefinition = {
  name: 'Sunwell Lantern Post',
  entityType: 'Prefab_Prop',
  color: 0x8a6a32,
  networked: false,
  collider: { shape: 'box', size: { width: 0.3, height: 2.2, depth: 0.3 }, isStatic: true },
  compositeMesh: [
    { type: 'box', color: '#5d4037', scale: [0.3, 2.0, 0.3], position: [0, 1.0, 0] },
    { type: 'cylinder', color: '#4e342e', scale: [0.42, 0.5, 0.42], position: [0, 2.02, 0] },
    { type: 'box', color: '#795548', scale: [0.5, 0.5, 0.5], position: [0, 2.02, 0] },
    { type: 'sphere', color: '#ffcc66', scale: [0.26, 0.26, 0.26], position: [0, 2.02, 0], animation: 'float' },
  ],
  components: [
    {
      name: 'light',
      data: {
        type: 'point',
        color: 0xffcc66,
        intensity: 1.8,
        distance: 10,
        decay: 2,
        castShadow: true,
        shadowBias: -0.0005,
        shadowRadius: 2,
      },
    },
  ],
  tags: ['lantern', 'light', 'fixture', 'post', 'camp'],
  metadata: {
    editorMetadata: {
      category: 'FX',
      displayName: 'Sunwell Lantern Post',
      description: 'Standing lantern post with a warm point light.',
      tags: ['lantern', 'light', 'fixture', 'camp'],
    },
  },
};

/** Supply crate stack — visual dressing for markets and camps. */
export const SUNWELL_CRATE_STACK: PrefabDefinition = {
  name: 'Sunwell Crate Stack',
  entityType: 'Prefab_Prop',
  color: 0x6c462a,
  networked: false,
  collider: { shape: 'box', size: { width: 1.2, height: 1.6, depth: 1.2 }, isStatic: true },
  compositeMesh: [
    { type: 'box', color: '#5d4037', scale: [1.2, 0.8, 1.2], position: [0, 0.4, 0] },
    { type: 'box', color: '#4e342e', scale: [1.0, 0.8, 1.0], position: [0, 1.2, 0] },
    { type: 'box', color: '#3e2723', scale: [0.8, 0.8, 0.8], position: [0, 1.95, 0] },
  ],
  tags: ['crate', 'supply', 'prop', 'camp'],
  metadata: {
    editorMetadata: {
      category: 'Props',
      displayName: 'Sunwell Crate Stack',
      description: 'Supply crate stack for market stalls and camps.',
      tags: ['crate', 'supply', 'prop', 'camp'],
    },
  },
};

/** Wooden barrel. */
export const SUNWELL_BARREL: PrefabDefinition = {
  name: 'Sunwell Barrel',
  entityType: 'Prefab_Prop',
  color: 0x5d4037,
  networked: false,
  collider: { shape: 'box', size: { width: 0.9, height: 1.0, depth: 0.9 }, isStatic: true },
  compositeMesh: [
    { type: 'cylinder', color: '#5d4037', scale: [0.45, 1.0, 0.45], position: [0, 0.5, 0] },
    { type: 'box', color: '#4e342e', scale: [0.55, 0.14, 0.55], position: [0, 0.07, 0] },
    { type: 'box', color: '#4e342e', scale: [0.55, 0.14, 0.55], position: [0, 0.93, 0] },
    { type: 'box', color: '#795548', scale: [0.3, 0.2, 0.3], position: [0, 0.45, 0] },
  ],
  tags: ['barrel', 'prop', 'camp'],
  metadata: {
    editorMetadata: {
      category: 'Props',
      displayName: 'Sunwell Barrel',
      description: 'Wooden barrel for camps and markets.',
      tags: ['barrel', 'prop', 'camp'],
    },
  },
};

/** Wooden cage — small animal/captive cage for MMORPG set dressing. */
export const SUNWELL_CAGE: PrefabDefinition = {
  name: 'Sunwell Cage',
  entityType: 'Prefab_Prop',
  color: 0x6c462a,
  networked: false,
  collider: { shape: 'box', size: { width: 1.6, height: 2.0, depth: 1.6 }, isStatic: true },
  compositeMesh: [
    { type: 'box', color: '#5d4037', scale: [1.6, 0.14, 1.6], position: [0, 0.07, 0] },
    { type: 'box', color: '#5d4037', scale: [1.6, 0.14, 1.6], position: [0, 1.93, 0] },
    { type: 'box', color: '#5d4037', scale: [0.14, 1.8, 1.6], position: [-0.73, 1.0, 0] },
    { type: 'box', color: '#5d4037', scale: [0.14, 1.8, 1.6], position: [0.73, 1.0, 0] },
    { type: 'box', color: '#5d4037', scale: [1.6, 1.8, 0.14], position: [0, 1.0, -0.73] },
    { type: 'box', color: '#5d4037', scale: [1.6, 1.8, 0.14], position: [0, 1.0, 0.73] },
  ],
  tags: ['cage', 'prop', 'camp', 'barrier'],
  metadata: {
    editorMetadata: {
      category: 'Props',
      displayName: 'Sunwell Cage',
      description: 'Wooden cage for MMORPG camp set dressing.',
      tags: ['cage', 'prop', 'camp', 'barrier'],
    },
  },
};

/** Small wooden well. */
export const SUNWELL_WELL: PrefabDefinition = {
  name: 'Sunwell Well',
  entityType: 'Prefab_Prop',
  color: 0x6c462a,
  networked: false,
  collider: { shape: 'box', size: { width: 1.4, height: 1.6, depth: 1.4 }, isStatic: true },
  compositeMesh: [
    { type: 'cylinder', color: '#5d4037', scale: [0.7, 0.14, 0.7], position: [0, 0.07, 0] },
    { type: 'box', color: '#4e342e', scale: [1.4, 1.4, 1.4], position: [0, 0.7, 0] },
    { type: 'cylinder', color: '#5d4037', scale: [0.35, 1.4, 0.35], position: [0, 1.4, 0] },
    { type: 'box', color: '#3e2723', scale: [0.5, 0.3, 0.5], position: [0, 2.05, 0] },
    { type: 'box', color: '#795548', scale: [0.6, 0.12, 0.6], position: [0, 2.2, 0] },
  ],
  tags: ['well', 'prop', 'camp', 'structure'],
  metadata: {
    editorMetadata: {
      category: 'Props',
      displayName: 'Sunwell Well',
      description: 'Small wooden well for camps and villages.',
      tags: ['well', 'prop', 'camp', 'structure'],
    },
  },
};

/** Signpost with a blank wooden sign board. */
export const SUNWELL_SIGNPOST: PrefabDefinition = {
  name: 'Sunwell Signpost',
  entityType: 'Prefab_Prop',
  color: 0x6c462a,
  networked: false,
  collider: { shape: 'box', size: { width: 0.3, height: 2.2, depth: 0.3 }, isStatic: true },
  compositeMesh: [
    { type: 'box', color: '#5d4037', scale: [0.3, 2.0, 0.3], position: [0, 1.0, 0] },
    { type: 'box', color: '#4e342e', scale: [1.4, 0.34, 0.14], position: [0, 2.02, 0] },
    { type: 'box', color: '#4e342e', scale: [0.28, 0.28, 0.28], position: [0, 2.19, 0] },
  ],
  tags: ['signpost', 'sign', 'structure', 'camp'],
  metadata: {
    editorMetadata: {
      category: 'Structures_Set',
      displayName: 'Sunwell Signpost',
      description: 'Signpost with a blank wooden sign board.',
      tags: ['signpost', 'sign', 'structure', 'camp'],
    },
  },
};

/** Brazier with fire on a short stand. */
export const SUNWELL_BRAZIER: PrefabDefinition = {
  name: 'Sunwell Brazier',
  entityType: 'Prefab_Prop',
  color: 0x6c462a,
  networked: false,
  collider: { shape: 'box', size: { width: 0.8, height: 1.0, depth: 0.8 }, isStatic: true },
  compositeMesh: [
    { type: 'box', color: '#5d4037', scale: [0.8, 0.2, 0.8], position: [0, 0.1, 0] },
    { type: 'cylinder', color: '#4e342e', scale: [0.35, 0.7, 0.35], position: [0, 0.45, 0] },
    { type: 'box', color: '#3e2723', scale: [0.55, 0.55, 0.55], position: [0, 0.85, 0] },
    { type: 'sphere', color: '#ff6600', scale: [0.24, 0.24, 0.24], position: [0, 0.85, 0], animation: 'float' },
  ],
  components: [
    {
      name: 'light',
      data: {
        type: 'point',
        color: 0xffaa44,
        intensity: 1.6,
        distance: 9,
        decay: 2,
        castShadow: true,
        shadowBias: -0.0005,
        shadowRadius: 2,
      },
    },
  ],
  tags: ['brazier', 'fire', 'light', 'fixture', 'camp'],
  metadata: {
    editorMetadata: {
      category: 'FX',
      displayName: 'Sunwell Brazier',
      description: 'Brazier with fire on a short stand.',
      tags: ['brazier', 'fire', 'light', 'camp'],
    },
  },
};

/** One small tent + campfire pair — drop-in Sunwell spawn camp. */
export const SUNWELL_CAMP_PAIR: PrefabDefinition = {
  name: 'Sunwell Camp Pair',
  entityType: 'Prefab_Structure',
  color: 0xe9c460,
  networked: false,
  collider: { shape: 'box', size: { width: 3.6, height: 1.6, depth: 3.6 }, isStatic: true },
  children: [
    {
      name: 'tent',
      entityType: 'Prefab_Structure',
      color: 0xe9c460,
      networked: false,
      offset: { x: -0.9, y: 0, z: -0.9 },
      collider: { shape: 'box', size: { width: 2.2, height: 1.6, depth: 2.2 }, isStatic: true },
      compositeMesh: [
        { type: 'box', color: '#3e2723', scale: [3.0, 0.12, 3.0], position: [0, 0.06, 0] },
        { type: 'cylinder', color: '#5d4037', scale: [0.07, 0.07, 2.6], position: [0, 1.35, 0] },
        { type: 'box', color: '#4e342e', scale: [2.6, 1.15, 2.6], position: [0, 1.18, 0] },
        { type: 'box', color: '#3e2723', scale: [0.62, 0.55, 0.22], position: [0, 0.72, 1.32] },
      ],
      tags: ['tent', 'shelter', 'structure', 'camp'],
      metadata: {
        editorMetadata: {
          category: 'Structures_Set',
          displayName: 'Sunwell Camp Tent',
          tags: ['tent', 'shelter', 'structure', 'camp'],
        },
      },
    },
    {
      name: 'campfire',
      entityType: 'Prefab_Prop',
      color: 0xffa230,
      networked: false,
      offset: { x: 1.0, y: 0, z: 0.6 },
      collider: { shape: 'box', size: { width: 1.0, height: 0.5, depth: 1.0 }, isStatic: true },
      compositeMesh: [
        { type: 'box', color: '#3e2723', scale: [0.45, 0.14, 0.45], position: [-0.55, 0.12, -0.55] },
        { type: 'box', color: '#3e2723', scale: [0.45, 0.14, 0.45], position: [0.55, 0.12, -0.55] },
        { type: 'box', color: '#3e2723', scale: [0.45, 0.14, 0.45], position: [-0.55, 0.12, 0.55] },
        { type: 'box', color: '#3e2723', scale: [0.45, 0.14, 0.45], position: [0.55, 0.12, 0.55] },
        { type: 'box', color: '#5d4037', scale: [0.14, 0.14, 0.9], position: [-0.42, 0.26, 0] },
        { type: 'box', color: '#5d4037', scale: [0.14, 0.14, 0.9], position: [0.42, 0.26, 0] },
        { type: 'box', color: '#5d4037', scale: [0.9, 0.14, 0.14], position: [0, 0.26, -0.42] },
        { type: 'box', color: '#5d4037', scale: [0.9, 0.14, 0.14], position: [0, 0.26, 0.42] },
        { type: 'sphere', color: '#ffcc66', scale: [0.28, 0.28, 0.28], position: [0, 0.42, 0], animation: 'float' },
      ],
      components: [
        {
          name: 'light',
          data: {
            type: 'point',
            color: 0xffa230,
            intensity: 2.4,
            distance: 12,
            decay: 2,
            castShadow: true,
            shadowBias: -0.0005,
            shadowRadius: 2,
          },
        },
      ],
      tags: ['campfire', 'fire', 'light', 'camp'],
      metadata: {
        editorMetadata: {
          category: 'FX',
          displayName: 'Sunwell Campfire',
          tags: ['campfire', 'fire', 'light', 'camp'],
        },
      },
    },
  ],
  tags: ['camp', 'tent', 'campfire', 'structure'],
  metadata: {
    editorMetadata: {
      category: 'Structures_Set',
      displayName: 'Sunwell Camp Pair',
      description: 'One small tent plus a campfire — drop-in spawn camp.',
      tags: ['camp', 'tent', 'campfire', 'structure'],
    },
  },
};

export const AURELIA_FRONTIER_PREFABS = {
  sunwell_tent: SUNWELL_TENT,
  sunwell_campfire: SUNWELL_CAMPFIRE,
  sunwell_fence_post: SUNWELL_FENCE_POST,
  sunwell_fence_segment: SUNWELL_FENCE_SEGMENT,
  sunwell_lantern_post: SUNWELL_LANTERN_POST,
  sunwell_crate_stack: SUNWELL_CRATE_STACK,
  sunwell_barrel: SUNWELL_BARREL,
  sunwell_cage: SUNWELL_CAGE,
  sunwell_well: SUNWELL_WELL,
  sunwell_signpost: SUNWELL_SIGNPOST,
  sunwell_brazier: SUNWELL_BRAZIER,
  sunwell_camp_pair: SUNWELL_CAMP_PAIR,
} as const;

export type AureliaFrontierPrefabName = keyof typeof AURELIA_FRONTIER_PREFABS;
