import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { ScriptedLevelSystem } from '@engine/2-systems/gameplay/game/ScriptedLevelSystem';
import { buildMatchLevelHelper } from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorHelpers';
import type { BuildMatchLevelContext } from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorHelpers';

const mocks = vi.hoisted(() => ({
  listMaps: vi.fn(),
  loadMap: vi.fn(),
  setActiveMapCollisionLayout: vi.fn(),
  buildAureliaFrontier: vi.fn(),
  buildForestArena: vi.fn(),
  buildFlatTestMap: vi.fn(),
  buildRTSTestMap: vi.fn(),
}));

// `buildMatchLevelHelper` imports * as Engine and calls Engine.listMaps /
// Engine.loadMap for the saved-map fall-through branch. Pin those two,
// spread the rest of the real module so every other export stays defined.
vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  listMaps: mocks.listMaps,
  loadMap: mocks.loadMap,
}));

function makeGroup(name: string): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  return group;
}

function makeContext(overrides: Partial<BuildMatchLevelContext> = {}): BuildMatchLevelContext {
  // The stubs are `vi.fn()`s, not the concrete builder signatures; the narrow
  // context crosses the boundary through `unknown` rather than the test
  // re-declaring every builder type.
  return {
    scriptedLevelSystem: { getLevel: vi.fn(() => undefined) } as unknown as ScriptedLevelSystem,
    setActiveMapCollisionLayout: mocks.setActiveMapCollisionLayout,
    buildAureliaFrontier: mocks.buildAureliaFrontier,
    buildForestArena: mocks.buildForestArena,
    buildFlatTestMap: mocks.buildFlatTestMap,
    buildRTSTestMap: mocks.buildRTSTestMap,
    ...overrides,
  } as unknown as BuildMatchLevelContext;
}

describe('buildMatchLevelHelper — loadMap pipeline and fall-through', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it('routes forest_arena to the forest builder and sets the collision layout', () => {
    mocks.buildForestArena.mockReturnValue(makeGroup('forest'));
    const result = buildMatchLevelHelper(makeContext(), 'session-1', 'forest_arena');

    expect(mocks.setActiveMapCollisionLayout).toHaveBeenCalledOnce();
    expect(mocks.setActiveMapCollisionLayout).toHaveBeenCalledWith('forest_arena', 'session-1');
    expect(mocks.buildForestArena).toHaveBeenCalledOnce();
    expect(mocks.buildForestArena).toHaveBeenCalledWith('session-1');
    expect(result.name).toBe('forest');
  });

  it('routes map_default to the flat test builder and sets the collision layout', () => {
    mocks.buildFlatTestMap.mockReturnValue(makeGroup('flat'));
    const result = buildMatchLevelHelper(makeContext(), 'session-1', 'map_default');

    expect(mocks.setActiveMapCollisionLayout).toHaveBeenCalledOnce();
    expect(mocks.setActiveMapCollisionLayout).toHaveBeenCalledWith('map_default', 'session-1');
    expect(mocks.buildFlatTestMap).toHaveBeenCalledOnce();
    expect(mocks.buildFlatTestMap).toHaveBeenCalledWith('session-1');
    expect(result.name).toBe('flat');
  });

  it('routes rts_test_arena to the RTS builder and sets the collision layout', () => {
    mocks.buildRTSTestMap.mockReturnValue(makeGroup('rts'));
    const result = buildMatchLevelHelper(makeContext(), 'session-1', 'rts_test_arena');

    expect(mocks.setActiveMapCollisionLayout).toHaveBeenCalledOnce();
    expect(mocks.setActiveMapCollisionLayout).toHaveBeenCalledWith('rts_test_arena', 'session-1');
    expect(mocks.buildRTSTestMap).toHaveBeenCalledOnce();
    expect(mocks.buildRTSTestMap).toHaveBeenCalledWith('session-1');
    expect(result.name).toBe('rts');
  });

  it('routes a saved map through Engine.loadMap and returns a group on success', () => {
    mocks.listMaps.mockReturnValue(['saved_level']);
    mocks.loadMap.mockReturnValue({ success: true, entitiesCreated: 3, settingsApplied: 2 });
    const result = buildMatchLevelHelper(makeContext(), 'session-1', 'saved_level');

    expect(mocks.setActiveMapCollisionLayout).toHaveBeenCalledOnce();
    expect(mocks.setActiveMapCollisionLayout).toHaveBeenCalledWith('saved_level', 'session-1');
    expect(mocks.loadMap).toHaveBeenCalledOnce();
    expect(mocks.loadMap).toHaveBeenCalledWith('saved_level');
    expect(result.name).toBe('saved_map_session-1_saved_level');
  });

  it('falls through to the flat test map when Engine.loadMap reports failure', () => {
    mocks.listMaps.mockReturnValue(['broken_level']);
    mocks.loadMap.mockReturnValue({ success: false, entitiesCreated: 0, settingsApplied: 0 });
    mocks.buildFlatTestMap.mockReturnValue(makeGroup('flat'));
    const result = buildMatchLevelHelper(makeContext(), 'session-1', 'broken_level');

    expect(mocks.loadMap).toHaveBeenCalledOnce();
    expect(mocks.loadMap).toHaveBeenCalledWith('broken_level');
    expect(mocks.buildFlatTestMap).toHaveBeenCalledOnce();
    expect(result.name).toBe('flat');
  });

  it('falls through to the flat test map for an unknown map', () => {
    mocks.listMaps.mockReturnValue([]);
    mocks.buildFlatTestMap.mockReturnValue(makeGroup('flat'));
    const result = buildMatchLevelHelper(makeContext(), 'session-1', 'no_such_map');

    expect(mocks.listMaps).toHaveBeenCalledOnce();
    expect(mocks.loadMap).not.toHaveBeenCalled();
    expect(mocks.buildFlatTestMap).toHaveBeenCalledOnce();
    expect(result.name).toBe('flat');
  });

  it('does not call loadMap for built-in maps even when they also appear in listMaps', () => {
    mocks.listMaps.mockReturnValue(['forest_arena']);
    mocks.buildForestArena.mockReturnValue(makeGroup('forest'));
    const result = buildMatchLevelHelper(makeContext(), 'session-1', 'forest_arena');

    expect(mocks.buildForestArena).toHaveBeenCalledOnce();
    expect(mocks.loadMap).not.toHaveBeenCalled();
    expect(result.name).toBe('forest');
  });

  it('builds a scripted level when the scripted level system knows the map', () => {
    const scripted = makeGroup('scripted');
    const ctx = makeContext({
      scriptedLevelSystem: {
        getLevel: vi.fn(() => ({ id: 'scripted_map' })),
        buildLevel: vi.fn(() => scripted),
      } as unknown as ScriptedLevelSystem,
    });
    const result = buildMatchLevelHelper(ctx, 'session-1', 'scripted_map');

    expect(ctx.scriptedLevelSystem!.getLevel).toHaveBeenCalledWith('scripted_map');
    expect(ctx.scriptedLevelSystem!.buildLevel).toHaveBeenCalledWith('scripted_map');
    expect(mocks.setActiveMapCollisionLayout).toHaveBeenCalledWith('scripted:scripted_map', 'session-1');
    expect(result).toBe(scripted);
  });
});
