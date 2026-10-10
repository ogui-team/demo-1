import { it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { FRONTIER_ELITE_DROP_TABLE_IDS } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierLootContract';

it('dead', () => {
  const src = readFileSync('client/src/2-systems/gameplay/systems/inventory/InventorySystem.ts', 'utf8');
  const defined = new Set([...src.matchAll(/defineItem\('([^']+)'/g)].map((m) => m[1]));
  const dead = FRONTIER_ELITE_DROP_TABLE_IDS.filter((id) => !defined.has(id));
  const mine = ['shortswordDawn','jadeDagger','bastardSword','runicAxe','cenoteScythe','sunDiscGlaive','jungleCrossbow','quetzalBow','fireStaff','soulLanternMace','warHammer','halberdEclipse'];
  const mineDead = dead.filter((id) => mine.includes(id.replace('weapon_', '')));
  const out: string[] = [];
  out.push('table entries : ' + FRONTIER_ELITE_DROP_TABLE_IDS.length);
  out.push('defined items : ' + defined.size);
  out.push('dead ids (' + dead.length + '):');
  for (const d of dead) out.push('   ' + d);
  out.push('of mine, dead  : ' + (mineDead.length ? mineDead.join(', ') : 'none'));
  appendFileSync('dead.txt', out.join('\n') + '\n');
});
