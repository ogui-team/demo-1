#!/usr/bin/env node
// export-id-rosters.mjs — ID-Rosters aus der ENGINE-QUELLE für die AI-Studio-Apps.
//
// Die Context-Packs der Forge-Apps enthalten eingebettete ID-Rosters (NPC-,
// Wegpunkt-, Quest-, Family-, Resource- und Item-IDs). Ein eingebetteter Roster
// ist eine ZWEITE QUELLE — und wird stale, sobald sich die Tabelle ändert.
// Diese Datei ist der Refresh: sie liest die echten Dateien, schreibt
// docs/AI_STUDIO_ROSTERS.md, und der Block wird bei Bedarf in die App gepastet.
//
//   node scripts/export-id-rosters.mjs            # nach stdout
//   node scripts/export-id-rosters.mjs --write    # nach docs/AI_STUDIO_ROSTERS.md
//
// RegEx-Extraktion auf Literal-Dateien — absichtlich laut: stimmt die Quelle
// nicht mehr (anderes Format), fällt der Count auf 0 und der Lauf FAILT, statt
// einen leeren Roster als Wahrheit auszuliefern.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WRITE = process.argv.includes('--write');
const TAG = '[rosters]';

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const lines = (rel, pattern) => [...read(rel).matchAll(pattern)].map((m) => m[m.length - 1]);

function section(title, source, ids) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    throw new Error(`${TAG} EMPTY roster "${title}" — Quelle ${source} stimmt nicht mehr (Pattern/Formatchange). Kein leerer Roster wird ausgeliefert.`);
  }
  const body = unique.map((id) => `'${id}'`).join(', ');
  return `### ${title} (${unique.length} ids · Quelle: \`${source}\`)\n\n\`\`\`js\n[${body}]\n\`\`\`\n`;
}

// --- Quest-IDs (Duplicate-Check in App 2) ---
const questsSrc = 'packages/shared-contracts/src/gameplay/frontier-quests.ts';
const questIds = lines(questsSrc, /^\s+id: '([^']+)'/gm);

// --- NPC-IDs ---
const npcSrc = 'packages/shared-contracts/src/world/aurelia-npcs.ts';
const npcIds = lines(npcSrc, /^\s+id: '([^']+)'/gm);

// --- Wegpunkt-IDs ---
const wpSrc = 'packages/shared-contracts/src/gameplay/frontier-waypoints.ts';
const waypointIds = lines(wpSrc, /^\s+id: '([^']+)'/gm);

// --- Gegner-Families (die beiden Vokabulare aus frontier-quests.ts) ---
function arrayBody(src, name) {
  const m = read(src).match(new RegExp(`${name}[^=]*=\\s*\\[([^\\]]*)\\]`, 's'));
  if (!m) throw new Error(`${TAG} Array ${name} nicht gefunden in ${src} — Roster-Quelle geändert?`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}
const clientFamilies = arrayBody(questsSrc, 'FRONTIER_CLIENT_ENEMY_FAMILIES');
const serverFamilies = arrayBody(questsSrc, 'FRONTIER_SERVER_ENEMY_FAMILIES');

// --- Resource-IDs ---
const constantsSrc = 'packages/shared-contracts/src/gameplay/constants.ts';
const resourceIds = lines(constantsSrc, /export const \w+_RESOURCE_ID = '([^']+)'/g);

// --- Item-IDs (zwei Kataloge) ---
const itemCatalogSrc = 'server/src/data/itemCatalog.ts';
const catalogIds = lines(itemCatalogSrc, /^\s*id: '([^']+)'/gm);
const frontierItemsSrc = 'packages/shared-contracts/src/gameplay/frontier-items.ts';
const frontierItemIds = lines(frontierItemsSrc, /^\s+id: '([^']+)'/gm);

const snapshot = new Date().toISOString().slice(0, 10);

const out = [
  `# AI-Studio Roster-Snapshot (${snapshot})`,
  '',
  'Erzeugt von `npm run rosters` (`scripts/export-id-rosters.mjs`).',
  'Ein-Neu-Einbetten in die Forge-Apps, wenn sich die Quellen ändern — die',
  'Apps dürfen diese Listen NICHT selbst pflegen (zweite Wahrheit).',
  '',
  section('Quest-IDs (Duplicate-Check — Engine verweigert Duplikate bei registerAll)', questsSrc, questIds),
  section('NPC-IDs (Visit/Giver-Ziele)', npcSrc, npcIds),
  section('Wegpunkt-IDs', wpSrc, waypointIds),
  section('Gegner-Families · CLIENT-Vokabular (Zonen-Roster)', questsSrc, clientFamilies),
  section('Gegner-Families · SERVER-Vokabular (Pack-Archetypen)', questsSrc, serverFamilies),
  section('Resource-IDs (bekannt kreditiert)', constantsSrc, resourceIds),
  section('Item-IDs · Hauptkatalog', itemCatalogSrc, catalogIds),
  section('Item-IDs · Frontier-Pool', frontierItemsSrc, frontierItemIds),
  '',
  '> Hinweis App 2: `enemyFamily: null` ist das Dritte, erlaubte Vokabular —',
  '> "zählt alles". Unbekannte Family → Engine warnt und zählt ebenfalls alles',
  '> (`resolveQuestEnemyFamily`), Unbekannte Resource → zählt NIEMALS (nichts',
  '> kreditiert sie) — die zwei Fälle haben entgegengesetzte Schwere.',
].join('\n');

if (WRITE) {
  const target = path.join(ROOT, 'docs', 'AI_STUDIO_ROSTERS.md');
  fs.writeFileSync(target, out, 'utf8');
  console.log(`${TAG} geschrieben: docs/AI_STUDIO_ROSTERS.md`);
  console.log(`${TAG} quests:${questIds.length} npcs:${npcIds.length} waypoints:${waypointIds.length} families:${clientFamilies.length}+${serverFamilies.length} resources:${resourceIds.length} items:${catalogIds.length}+${frontierItemIds.length}`);
} else {
  process.stdout.write(out);
}
