import type { EditorSpawnEntry } from './EditorMenu';
import type { Entity } from '@engine/1-kernel/core/public-api';

export interface EditorMenuSpawnDefinitionsContext {
  spawnPrimitive: (type: string, position: { x: number; y: number; z: number }) => Entity | null;
  spawnItemPickup: (
    itemId: string,
    label: string,
    position: { x: number; y: number; z: number },
    renderData: { meshType: string; color: number; geometry: Record<string, unknown> },
  ) => Entity | null;
  spawnDust2Template: (position: { x: number; y: number; z: number }) => Entity | null;
  buildPrimitiveSpawnRequest: (type: string, position: { x: number; y: number; z: number }) => {
    entityType: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    renderData: {
      meshType: string;
      color: number;
      geometry: Record<string, unknown>;
    };
  } | null;
}

export function initializeBuiltinSpawnEntries(context: EditorMenuSpawnDefinitionsContext): EditorSpawnEntry[] {
  return [
    { id: 'cube', label: 'Cube', category: 'Primitives', glyph: '□', accentColor: '#d68f5b', description: 'Simple blockout cube for collision and scale checks.', spawn: (position) => context.spawnPrimitive('cube', position), buildSpawnRequest: (position) => context.buildPrimitiveSpawnRequest('cube', position) },
    { id: 'sphere', label: 'Sphere', category: 'Primitives', glyph: '◉', accentColor: '#6d9cff', description: 'Round debug marker for focal points and pickups.', spawn: (position) => context.spawnPrimitive('sphere', position), buildSpawnRequest: (position) => context.buildPrimitiveSpawnRequest('sphere', position) },
    { id: 'plane', label: 'Plane', category: 'Surfaces', glyph: '▱', accentColor: '#7bcf8c', description: 'Flat surface for floor, decal, and collision experiments.', spawn: (position) => context.spawnPrimitive('plane', position), buildSpawnRequest: (position) => context.buildPrimitiveSpawnRequest('plane', position) },
    { id: 'arch', label: 'Arch', category: 'Structures', glyph: '∩', accentColor: '#b08fdf', description: 'Arched opening for paths, portals and decorative structures.', spawn: (position) => context.spawnPrimitive('arch', position), buildSpawnRequest: (position) => context.buildPrimitiveSpawnRequest('arch', position) },
    { id: 'dust2_template', label: 'Dust2 Shell', category: 'Templates', glyph: '∴', accentColor: '#d6b56c', description: 'Spawn a Dust2-inspired level shell with bombsite walls, mid connector, and walkways.', spawn: (position) => context.spawnDust2Template(position) },
    { id: 'capsule', label: 'Capsule', category: 'Primitives', glyph: '⬭', accentColor: '#ff8a76', description: 'Character-sized volume for traversal and hitbox testing.', spawn: (position) => context.spawnPrimitive('capsule', position), buildSpawnRequest: (position) => context.buildPrimitiveSpawnRequest('capsule', position) },
    { id: 'script-gate', label: 'Script Gate', category: 'Logic', glyph: '◇', accentColor: '#e5d169', description: 'Invisible trigger volume for scripted interactions.', spawn: (position) => context.spawnPrimitive('script-gate', position), buildSpawnRequest: (position) => context.buildPrimitiveSpawnRequest('script-gate', position) },
    { id: 'debug_fireball', label: 'Fireball Tome', category: 'Tomes', glyph: '🔥', accentColor: '#ff8f33', description: 'Spawn a pickup that grants the Fireball ability.', spawn: (position) => context.spawnItemPickup('debug_fireball', 'Fireball Tome', position, { meshType: 'box', color: 0xff8f33, geometry: { width: 1.4, height: 0.6, depth: 0.4 } }) },
    { id: 'weapon_assault_rifle', label: 'Assault Rifle', category: 'Weapons', glyph: '⟹', accentColor: '#4c87c3', description: 'Spawn an assault rifle pickup.', spawn: (position) => context.spawnItemPickup('weapon_assault_rifle', 'Assault Rifle', position, { meshType: 'box', color: 0x4c87c3, geometry: { width: 1.8, height: 0.4, depth: 0.5 } }) },
    { id: 'weapon_sniper_rifle', label: 'Sniper Rifle', category: 'Weapons', glyph: '⌖', accentColor: '#2f4e6d', description: 'Spawn a sniper rifle pickup.', spawn: (position) => context.spawnItemPickup('weapon_sniper_rifle', 'Sniper Rifle', position, { meshType: 'box', color: 0x2f4e6d, geometry: { width: 2.0, height: 0.35, depth: 0.35 } }) },
    { id: 'weapon_incinerator_gauntlet', label: 'Incinerator Gauntlet', category: 'Weapons', glyph: '✹', accentColor: '#d94f22', description: 'Spawn a fire gauntlet pickup.', spawn: (position) => context.spawnItemPickup('weapon_incinerator_gauntlet', 'Incinerator Gauntlet', position, { meshType: 'box', color: 0xd94f22, geometry: { width: 1.2, height: 0.8, depth: 0.5 } }) },
    { id: 'tome_necromancy', label: 'Necromancy Tome', category: 'Tomes', glyph: '☠', accentColor: '#6e3b7e', description: 'Spawn a necromancy tome pickup.', spawn: (position) => context.spawnItemPickup('tome_necromancy', 'Necromancy Tome', position, { meshType: 'box', color: 0x6e3b7e, geometry: { width: 1.2, height: 0.5, depth: 0.4 } }) },
    { id: 'offhand_arcane', label: 'Arcane Focus', category: 'Tomes', glyph: '✦', accentColor: '#4f75d4', description: 'Spawn an arcane focus pickup.', spawn: (position) => context.spawnItemPickup('offhand_arcane', 'Arcane Focus', position, { meshType: 'box', color: 0x4f75d4, geometry: { width: 1.0, height: 0.4, depth: 0.4 } }) },
    { id: 'tome_ice_lance', label: 'Ice Lance Tome', category: 'Tomes', glyph: '❄', accentColor: '#73d4ff', description: 'Spawn an ice lance tome pickup.', spawn: (position) => context.spawnItemPickup('tome_ice_lance', 'Ice Lance Tome', position, { meshType: 'box', color: 0x73d4ff, geometry: { width: 1.2, height: 0.5, depth: 0.4 } }) },
    { id: 'tome_fire_imp', label: 'Infernal Grimoire', category: 'Tomes', glyph: '☄', accentColor: '#ff5e5e', description: 'Spawn a fire imp tome pickup.', spawn: (position) => context.spawnItemPickup('tome_fire_imp', 'Infernal Grimoire', position, { meshType: 'box', color: 0xff5e5e, geometry: { width: 1.2, height: 0.5, depth: 0.4 } }) },
    { id: 'tome_ice_golem', label: 'Frostbound Grimoire', category: 'Tomes', glyph: '⛄', accentColor: '#91d8ff', description: 'Spawn an ice golem tome pickup.', spawn: (position) => context.spawnItemPickup('tome_ice_golem', 'Frostbound Grimoire', position, { meshType: 'box', color: 0x91d8ff, geometry: { width: 1.2, height: 0.5, depth: 0.4 } }) },
    { id: 'tome_arcane_advanced', label: 'Grand Arcane Tome', category: 'Tomes', glyph: '✺', accentColor: '#c8c8ff', description: 'Spawn a grand arcane tome pickup.', spawn: (position) => context.spawnItemPickup('tome_arcane_advanced', 'Grand Arcane Tome', position, { meshType: 'box', color: 0xc8c8ff, geometry: { width: 1.3, height: 0.5, depth: 0.4 } }) },
    { id: 'tome_poison', label: 'Tome of Plagues', category: 'Tomes', glyph: '☣', accentColor: '#4f8f2f', description: 'Spawn a poison tome pickup.', spawn: (position) => context.spawnItemPickup('tome_poison', 'Tome of Plagues', position, { meshType: 'box', color: 0x4f8f2f, geometry: { width: 1.3, height: 0.5, depth: 0.4 } }) },
    { id: 'tome_holy', label: 'Holy Scripture', category: 'Tomes', glyph: '✙', accentColor: '#f2e68c', description: 'Spawn a holy tome pickup.', spawn: (position) => context.spawnItemPickup('tome_holy', 'Holy Scripture', position, { meshType: 'box', color: 0xf2e68c, geometry: { width: 1.3, height: 0.5, depth: 0.4 } }) },
    { id: 'tome_storm_loop', label: 'Storm Loop Sigil', category: 'Tomes', glyph: '⟳', accentColor: '#9fd4ff', description: 'Spawn a storm loop sigil pickup.', spawn: (position) => context.spawnItemPickup('tome_storm_loop', 'Storm Loop Sigil', position, { meshType: 'box', color: 0x9fd4ff, geometry: { width: 1.1, height: 0.5, depth: 0.4 } }) },
    { id: 'ring_dash', label: 'Ring of Momentum', category: 'Accessories', glyph: '◯', accentColor: '#92edf7', description: 'Spawn a dash ring pickup.', spawn: (position) => context.spawnItemPickup('ring_dash', 'Ring of Momentum', position, { meshType: 'box', color: 0x92edf7, geometry: { width: 1.0, height: 0.3, depth: 1.0 } }) },
    { id: 'ring_summoner', label: "Necromancer's Seal", category: 'Accessories', glyph: '✪', accentColor: '#7c5ccf', description: 'Spawn a summon ring pickup.', spawn: (position) => context.spawnItemPickup('ring_summoner', "Necromancer's Seal", position, { meshType: 'box', color: 0x7c5ccf, geometry: { width: 1.0, height: 0.3, depth: 1.0 } }) },
    { id: 'prism_guardian', label: 'Guardian Prism', category: 'Accessories', glyph: '◇', accentColor: '#8aa2f5', description: 'Spawn a guardian prism pickup.', spawn: (position) => context.spawnItemPickup('prism_guardian', 'Guardian Prism', position, { meshType: 'box', color: 0x8aa2f5, geometry: { width: 1.0, height: 1.0, depth: 1.0 } }) },
  ];
}
