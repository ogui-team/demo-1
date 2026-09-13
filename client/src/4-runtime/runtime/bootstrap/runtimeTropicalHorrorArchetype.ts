import type { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { KernelMovementIntegration } from './KernelMovementIntegration';
import {
  cloneTropicalHorrorArchetypeAppearance,
  getTropicalHorrorArchetype,
  listTropicalHorrorArchetypes,
  mergeSpawnLoadoutWithArchetype,
  persistTropicalHorrorArchetypeSelection,
  resolveTropicalHorrorArchetypeId,
  resolveTropicalHorrorArchetypeSelection,
  type TropicalHorrorArchetypeId,
} from '../../../2-systems/ArchetypeDefinitions';
import { SCHEMA_PATHS } from '@engine/4-runtime/runtime/foundation/state/hydrateStateManager';

export interface TropicalHorrorArchetypeManager {
  getSelectedArchetypeId(): TropicalHorrorArchetypeId;
  applyLocalArchetypeSelection(rawArchetypeId: unknown): TropicalHorrorArchetypeId;
  applyArchetypePresentation(rawArchetypeId: unknown, options?: { announce?: boolean }): ReturnType<typeof getTropicalHorrorArchetype>;
  installWindowSelectors(): void;
}

export function resolveInitialTropicalHorrorArchetype(
  stateManager: StateManager,
  storage: Storage | null,
  rawArchetypeId: unknown,
): TropicalHorrorArchetypeId {
  const archetypeId = resolveTropicalHorrorArchetypeId(rawArchetypeId)
    ?? resolveTropicalHorrorArchetypeId(stateManager.getRaw(SCHEMA_PATHS.PLAYER_LOCAL_ARCHETYPE))
    ?? resolveTropicalHorrorArchetypeSelection(typeof window !== 'undefined' ? window.location.search : '', storage);

  persistTropicalHorrorArchetypeSelection(storage, archetypeId);
  stateManager.set(SCHEMA_PATHS.LOBBY_LOCAL_PLAYER_ARCHETYPE, archetypeId);
  stateManager.set(SCHEMA_PATHS.PLAYER_LOCAL_ARCHETYPE, archetypeId);
  stateManager.set(SCHEMA_PATHS.PLAYERS_LOCAL_ARCHETYPE, archetypeId);
  stateManager.set(SCHEMA_PATHS.LOBBY_LOCAL_PLAYER_APPEARANCE, cloneTropicalHorrorArchetypeAppearance(archetypeId));
  stateManager.set(SCHEMA_PATHS.PLAYER_LOCAL_APPEARANCE, cloneTropicalHorrorArchetypeAppearance(archetypeId));
  return archetypeId;
}

export function createTropicalHorrorArchetypeManager(options: {
  stateManager: StateManager;
  storage: Storage | null;
  gameHUD: HUDSystem;
  kernelMovementIntegration: KernelMovementIntegration;
}): TropicalHorrorArchetypeManager {
  const { stateManager, storage, gameHUD, kernelMovementIntegration } = options;

  let selectedArchetypeId = resolveInitialTropicalHorrorArchetype(
    stateManager,
    storage,
    resolveTropicalHorrorArchetypeSelection(typeof window !== 'undefined' ? window.location.search : '', storage),
  );

  const applyLocalArchetypeSelection = (rawArchetypeId: unknown): TropicalHorrorArchetypeId => {
    const archetypeId = resolveInitialTropicalHorrorArchetype(stateManager, storage, rawArchetypeId);
    selectedArchetypeId = archetypeId;
    return archetypeId;
  };

  const applyArchetypePresentation = (rawArchetypeId: unknown, options: { announce?: boolean } = {}) => {
    const archetypeId = applyLocalArchetypeSelection(rawArchetypeId);
    const archetype = getTropicalHorrorArchetype(archetypeId);
    gameHUD.setArchetypePresentation(archetype);
    kernelMovementIntegration.getDamageNumberUISystem().setTheme(archetype.damageTheme);
    if (options.announce) {
      gameHUD.showNotification(`${archetype.displayName.toUpperCase()}  ·  ${archetype.title.toUpperCase()}`, 4);
    }
    return archetype;
  };

  const installWindowSelectors = (): void => {
    (window as any).__tropicalHorrorArchetypes = listTropicalHorrorArchetypes().map((archetype) => ({
      id: archetype.id,
      displayName: archetype.displayName,
      title: archetype.title,
      subtitle: archetype.subtitle,
      weaponIds: [...archetype.spawn.weapons],
    }));
    (window as any).__selectTropicalHorrorArchetype = (rawArchetypeId: unknown) => {
      const archetype = applyArchetypePresentation(rawArchetypeId, { announce: true });
      return archetype;
    };
  };

  return {
    getSelectedArchetypeId: () => selectedArchetypeId,
    applyLocalArchetypeSelection,
    applyArchetypePresentation,
    installWindowSelectors,
  };
}
