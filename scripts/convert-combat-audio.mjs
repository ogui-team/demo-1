#!/usr/bin/env node
// convert-combat-audio.mjs — Audio-Drop-Ordner -> Engine-Manifest.
//
// Liest `client/src/assets/audio-drop/`, prüft Benennung und Dateityp, kopiert
// die OGGs nach `client/src/assets/audio/` und generiert
// `client/src/assets/audio/combat-sounds.ts` im Format von `engine-beats.ts`.
//
//   node scripts/convert-combat-audio.mjs          # importieren + Manifest schreiben
//   node scripts/convert-combat-audio.mjs --dry    # nur prüfen, nichts schreiben
//
// Design-Entscheidungen (gehören zum Skript, nicht zum Zufall):
//   - WAVs im Drop-Ordner sind FEHLER, keine stille Konvertierung: die
//     Normalisierung/der Export passiert bewusst in FL Studio
//     (docs/AUDIO_SAMPLE_CHECKLIST.md §7). Unbekannte Eingabe bleibt
//     observierbar, statt in einen Fallback zu verschwinden.
//   - Eine Datei = ein Manifest-Schlüssel (Dateiname ohne Endung). Varianten
//     (_a/_b) werden zusätzlich gruppiert, aber nie automatisch gemischt —
//     Auswahl ist Sache des Aufrufers, damit niemand still Zufall einführt.
//   - Es wird NICHTS am Audio getan: kopieren, listen, berichten.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DROP_DIR = path.join(ROOT, 'client', 'src', 'assets', 'audio-drop');
const AUDIO_DIR = path.join(ROOT, 'client', 'src', 'assets', 'audio');
const OUT_FILE = path.join(AUDIO_DIR, 'combat-sounds.ts');

const DRY = process.argv.includes('--dry');
const TAG = '[audio:import]';

// ---------------------------------------------------------------------------
// Slot-Liste aus docs/AUDIO_SAMPLE_CHECKLIST.md — der Converter kennt den
// Plan, die Checkliste ist die Quelle. Unbekannte Schlüssel werden gewarnt
// (nicht blockiert): neue Slots sind erlaubt, aber sie dürfen nicht
// vorbeiziehen wie ein erfolgreich importierter Plan-Slot.
// ---------------------------------------------------------------------------
const P0_SLOTS = [
  'step_grass', 'step_stone',
  'sword_swing', 'sword_hit_flesh', 'arrow_release', 'lightning_cast',
  'explosion', 'enemy_growl', 'enemy_attack', 'enemy_death',
  'ui_pickup', 'ui_damage_taken',
];

const KNOWN_SLOTS = [
  // footstep
  'step_grass', 'step_stone', 'step_wood', 'step_water', 'step_dirt',
  'step_metal', 'jump_land', 'jump_effort',
  // weapon & combat
  'sword_swing', 'sword_hit_flesh', 'sword_hit_metal', 'sword_draw',
  'arrow_release', 'arrow_impact', 'bow_draw', 'lightning_cast',
  'lightning_impact', 'staff_cast', 'magic_charge', 'explosion',
  'knife_slash', 'reload_step', 'gun_cock', 'dry_fire',
  'hit_flesh_generic', 'critical_hit', 'block_perfect',
  // enemy
  'enemy_growl', 'enemy_attack', 'enemy_death', 'enemy_hurt',
  'undead_groan', 'insect_chitter', 'boss_roar', 'spider_screech',
  // ui
  'ui_confirm', 'ui_cancel', 'ui_error', 'ui_pickup', 'ui_equip',
  'ui_levelup', 'ui_quest_complete', 'ui_menu_move', 'ui_damage_taken',
  'ui_low_health',
  // ambient
  'amb_wind_loop', 'amb_forest_loop', 'amb_cave_loop', 'amb_temple_loop',
  'amb_fire_loop', 'amb_rain_loop',
];

const KNOWN = new Set(KNOWN_SLOTS);
const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const VARIANT_SUFFIX = /_(?:[a-z]|\d{1,2})$/;
const MAX_BYTES = 300 * 1024; // >300 KB für One-Shots ist fast sicher ein Export-Fehler

const errors = [];
const warnings = [];
const ok = [];

function stripVariant(name) {
  return SNAKE.test(name) && VARIANT_SUFFIX.test(name)
    ? name.replace(VARIANT_SUFFIX, '')
    : name;
}

function baseNameOf(file) {
  return file.replace(/\.[^.]+$/, '');
}

function importOgg(file) {
  const full = path.join(DROP_DIR, file);
  const key = baseNameOf(file);

  // --- Typzugehörigkeit: bewusst laut, weil stiller Import der Fehlersatz ---
  const ext = path.extname(file).toLowerCase();
  if (ext === '.wav') {
    errors.push(`${file}: WAV im Drop-Ordner — bitte in FL Studio nach §7 der Checkliste als OGG exportieren (nicht umbenennen).`);
    return null;
  }
  if (ext !== '.ogg') {
    errors.push(`${file}: Endung "${ext}" wird nicht unterstützt — nur .ogg.`);
    return null;
  }

  // --- Benennung: der Dateiname IST der Engine-Schlüssel ---
  if (!SNAKE.test(key)) {
    errors.push(`${file}: "${key}" ist kein snake_case-Schlüssel (a-z, 0-9, _). Der Dateiname wird später zu audio.playAt('${key}', ...).`);
    return null;
  }

  // --- Magic bytes: umbenannte WAVs sind der Klassiker ---
  const buf = fs.readFileSync(full);
  if (buf.length < 4 || buf.toString('latin1', 0, 4) !== 'OggS') {
    errors.push(`${file}: Datei beginnt nicht mit "OggS" — das ist keine echte OGG (vermutlich umbenannte WAV/MP3).`);
    return null;
  }
  if (buf.length > MAX_BYTES) {
    warnings.push(`${file}: ${(buf.length / 1024).toFixed(0)} KB ist groß für einen One-Shot (Limit ${MAX_BYTES / 1024} KB) — Dauer/Bitrate prüfen.`);
  }

  const base = stripVariant(key);
  if (!KNOWN.has(base)) {
    warnings.push(`${file}: Slot "${base}" steht nicht in docs/AUDIO_SAMPLE_CHECKLIST.md — bewusst neu? Dann Checkliste ergänzen.`);
  }

  ok.push({ file, key, base, bytes: buf.length });
  return { file, key, base, bytes: buf.length };
}

function buildManifest(entries) {
  const keys = [...entries].sort((a, b) => a.key.localeCompare(b.key));
  const bases = new Map();
  for (const e of keys) {
    if (!bases.has(e.base)) bases.set(e.base, []);
    bases.get(e.base).push(e.key);
  }
  const multi = [...bases.entries()]
    .filter(([, list]) => list.length > 1)
    .sort((a, b) => a[0].localeCompare(b[0]));

  const soundKeys = keys
    .map((e) => `  ${e.key}: '${e.key}',`)
    .join('\n');

  const preload = keys
    .map((e) => `  [SOUND_KEYS.${e.key}]: '/assets/audio/${e.file}',`)
    .join('\n');

  const variants = multi.length === 0
    ? '// keine Varianten-Gruppen (je eine Datei pro Basis-Slot)'
    : multi
        .map(([base, list]) => `  ${base}: [${list.map((k) => `'${k}'`).join(', ')}],`)
        .join('\n');

  return `/**
 * combat-sounds.ts — KAMPF- & WELT-SAMPLES (generiert, NICHT handediten).
 *
 * Erzeugt von scripts/convert-combat-audio.mjs aus client/src/assets/audio-drop/.
 * Struktur folgt engine-beats.ts: SOUND_KEYS + PRELOAD_MANIFEST.
 * Quelle der Slot-Namen: docs/AUDIO_SAMPLE_CHECKLIST.md.
 *
 * Usage:
 *   const combat = new CombatSounds(audioEngine);
 *   await combat.preload();
 *   combat.play('sword_swing_a', pos, { category: 'weapon', volume: 0.9 });
 *   combat.playVariant('sword_swing', pos, { category: 'weapon' }, salt);
 *
 * playVariant wählt DETERMINISTISCH über den salt (entity/sequence), nie
 * Math.random() — Replays müssen bit-identisch bleiben (AGENTS.md §5).
 * Ein fehlender Sound wird von AudioEngine als null gemeldet; die
 * prozeduralen Fallbacks in GameAudioManager bleiben unberührt.
 *
 * Kategorie-Zuordnung (Aufrufstelle entscheidet, wie überall):
 *   step_* -> 'footstep' | *_loop -> 'ambient' | enemy_* -> 'enemy'
 *   ui_* -> 'ui' | alles andere -> 'weapon'
 */
import { AudioEngine, SoundOptions } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';

/** Welche Schlüssel existieren — der Dateiname nach dem Import. */
export const SOUND_KEYS = {
${soundKeys}
} as const;

export type CombatSoundKey = keyof typeof SOUND_KEYS;

/** Schlüssel -> URL. Die OGGs liegen in client/src/assets/audio/ und werden vom Build mitkopiert. */
const PRELOAD_MANIFEST: Record<string, string> = {
${preload}
};

/** Basis-Slot -> Varianten. Angelegt von _a/_b/_c-Suffixen. */
export const VARIANTS: Readonly<Record<string, readonly string[]>> = {
${variants}
};

export interface CombatPosition {
  x: number;
  y: number;
  z: number;
}

export class CombatSounds {
  private readonly audio: AudioEngine;

  constructor(audio: AudioEngine) {
    this.audio = audio;
  }

  preload(): Promise<void> {
    return this.audio.preload(PRELOAD_MANIFEST);
  }

  play(key: CombatSoundKey, position: CombatPosition, opts: SoundOptions = {}): ReturnType<AudioEngine['playAt']> {
    return this.audio.playAt(key, position, opts);
  }

  /**
   * Deterministische Variante eines Basis-Slots (sword_swing -> _a/_b/_c).
   * salt = entity-Hash oder Sequenznummer, wie AudioEngine.pitchJitter.
   */
  playVariant(
    base: string,
    position: CombatPosition,
    opts: SoundOptions = {},
    salt = 0,
  ): ReturnType<AudioEngine['playAt']> {
    const list = VARIANTS[base] as readonly string[] | undefined;
    if (!list || list.length === 0) {
      return this.audio.playAt(base, position, opts);
    }
    const idx = Math.abs(Math.imul(salt | 0, 2654435761)) % list.length;
    return this.audio.playAt(list[idx], position, opts);
  }
}
`;
}

function main() {
  if (!fs.existsSync(DROP_DIR)) {
    console.error(`${TAG} Drop-Ordner fehlt: ${path.relative(ROOT, DROP_DIR)}`);
    console.error(`${TAG} Ordner anlegen, OGGs nach §8 der Checkliste benennen, erneut ausführen.`);
    process.exit(1);
  }

  const files = fs.readdirSync(DROP_DIR).filter((f) => !f.startsWith('.'));
  const audioFiles = files.filter((f) => /\.(ogg|wav|mp3|flac|aif|aiff)$/i.test(f));
  const ignored = files.filter((f) => !audioFiles.includes(f));

  if (audioFiles.length === 0) {
    console.error(`${TAG} keine Audiodateien in ${path.relative(ROOT, DROP_DIR)} — siehe docs/AUDIO_SAMPLE_CHECKLIST.md §8.`);
    process.exit(1);
  }

  const entries = [];
  for (const f of audioFiles.sort()) {
    const e = importOgg(f);
    if (e) entries.push(e);
  }

  // --- Bericht ---
  const importedKeys = new Set(entries.map((e) => e.key));
  const basesPresent = new Set(entries.map((e) => e.base));
  const missingP0 = P0_SLOTS.filter((s) => !basesPresent.has(s));
  const missingAll = KNOWN_SLOTS.filter((s) => !basesPresent.has(s));
  const totalBytes = entries.reduce((n, e) => n + e.bytes, 0);

  console.log(`${TAG} Drop-Ordner: ${audioFiles.length} Audiodateien geprüft`);
  if (ignored.length) console.log(`${TAG} ignoriert (nicht-Audio): ${ignored.join(', ')}`);
  console.log(`${TAG} gültig: ${entries.length} OGGs, ${(totalBytes / 1024).toFixed(0)} KB gesamt`);
  if (importedKeys.size !== entries.length) {
    warnings.push(`doppelte Schlüssel erkannt (${entries.length - importedKeys.size}) — Dateinamen müssen eindeutig sein.`);
  }

  for (const w of warnings) console.warn(`${TAG} WARN: ${w}`);
  for (const e of errors) console.error(`${TAG} FEHLER: ${e}`);

  console.log(`${TAG} P0-Abdeckung: ${P0_SLOTS.length - missingP0.length}/${P0_SLOTS.length}` +
    (missingP0.length ? ` — offen: ${missingP0.join(', ')}` : ' — vollständig!'));
  console.log(`${TAG} Slot-Abdeckung: ${KNOWN_SLOTS.length - missingAll.length}/${KNOWN_SLOTS.length} (Rest = P1/P2, docs/AUDIO_SAMPLE_CHECKLIST.md §9)`);

  if (errors.length) {
    console.error(`${TAG} ${errors.length} Fehler — nichts geschrieben (drop-Dateien korrigieren, erneut ausführen).`);
    process.exit(1);
  }
  if (entries.length === 0) {
    console.error(`${TAG} keine gültigen Dateien — nichts geschrieben.`);
    process.exit(1);
  }

  if (DRY) {
    console.log(`${TAG} --dry: nichts geschrieben. Würde erzeugen: ${path.relative(ROOT, OUT_FILE)}`);
    return;
  }

  // --- Import: kopieren + Manifest schreiben ---
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  let copied = 0;
  for (const e of entries) {
    fs.copyFileSync(path.join(DROP_DIR, e.file), path.join(AUDIO_DIR, e.file));
    copied += 1;
  }
  fs.writeFileSync(OUT_FILE, buildManifest(entries), 'utf8');

  console.log(`${TAG} ${copied} OGGs nach ${path.relative(ROOT, AUDIO_DIR)}/ kopiert`);
  console.log(`${TAG} Manifest geschrieben: ${path.relative(ROOT, OUT_FILE)}`);
  console.log(`${TAG} NÄCHSTER SCHRITT (Engine-Wiring, an den Coding-Agent):`);
  console.log(`${TAG}   CombatSounds aus '@engine/assets/audio' importieren, preload() am Boot aufrufen,`);
  console.log(`${TAG}   play() an den Stellen nutzen, die heute playFootstep/playEnemySound synthetisch füllen.`);
  console.log(`${TAG}   Akzeptanz: npm run type-check + build:client:prod (prüft, dass die OGGs mitkopiert werden).`);
}

main();
