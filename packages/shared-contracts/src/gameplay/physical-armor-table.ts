/** Per-class physical armour table — AP-1/AP-6. One profile per frontier archetype. */
import type { PhysicalArmorProfile } from './physical-armor';
import { FRONTIER_ARCHETYPE_IDS } from './frontier-archetypes';

function arm(
  percent: [number, number, number],
  flat: [number, number, number] = [0, 0, 0],
): PhysicalArmorProfile {
  return {
    flat: { blunt: flat[0], pierce: flat[1], slash: flat[2] },
    percent: { blunt: percent[0], pierce: percent[1], slash: percent[2] },
  };
}

export const FRONTIER_PHYSICAL_ARMOR: Record<string, PhysicalArmorProfile> = {
  vanguard: arm([0.4, 0.35, 0.2], [0.5, 0.5, 0.5]),
  ranger: arm([0.1, 0.2, 0.1], [0.25, 0.25, 0.25]),
  arcanist: arm([0.05, 0.1, 0.1], [0.25, 0.25, 0.25]),
  graveborn: arm([0.03, 0.12, 0.11], [0.25, 0.25, 0.25]),
};

export function getFrontierPhysicalArmor(id: string | null | undefined): PhysicalArmorProfile {
  return (id ? FRONTIER_PHYSICAL_ARMOR[id] : undefined) ?? arm([0, 0, 0], [0, 0, 0]);
}

export { FRONTIER_ARCHETYPE_IDS };
