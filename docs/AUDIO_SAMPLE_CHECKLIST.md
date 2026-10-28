# Audio Sample Checklist — was du aus deiner Sammlung suchen musst

**Stand:** 2026-10-28 · **Ziel:** ~100 WAV-Dateien aus einer +15000-Sample-Bibliothek
heraussuchen, in FL Studio normalisieren, als OGG in die Engine legen.

Dieses Dokument ist die Antwort auf *"was wird benötigt, um rudimentär alles
abzudecken"*. Jede Zeile nennt:

- den **Schlüssel**, unter dem die Engine den Sound abruft (Dateiname = Schlüssel),
- was er **ersetzt** (der prozedurale Slot, der heute synthetisch klingt),
- **Suchbegriffe** für deine Bibliothek (English + Deutsch, weil Samples oft
  englische Namen tragen),
- **Dauer/Charakter**, damit du beim Suchen gleich das Richtige greifst,
- **Priorität** — P0 = ohne den Gamefeel kaputt, P1 = rudimentär spielbar,
  P2 = poliert.

---

## 0. Das Prinzip in einem Satz

Die Engine hat **beide** Pfade fertig: Samples (`AudioEngine.preload` +
`playAt`) und prozedural (`playTone`, `GameAudioManager`). Was du unten siehst,
sind die Stellen, an denen heute **synthetisch** erzeugt wird und ein Sample
das gleichermaßen *besser und billiger* macht. Die prozedurale Erzeugung bleibt
als **Fallback** stehen: fehlt ein Sample, läuft das Spiel trotzdem (genau wie
`GameAudioManager.playSyntheticTrigger` heute schon für UI-Töne tut).

`pitchJitter` (deterministisch, ±6.4 %) liegt **auf jedem** Sample. Also brauchst
du weniger Varianten als du denkst: **2–3 Stück pro Schlüssel reichen**, das
Ohr hört 6.

---

## 1. FOOTSTEP (Kategorie `footstep`, Budget 10)

Ersetzt: `GameAudioManager.playFootstep` — heute ein 80–120-Hz-Ton mit Hüllkurve.
Das ist der mit-abstand häufigste Sound im Spiel; hier am meisten Variante pro
Byte gewinnen.

| Schlüssel | Ersetzt | Suchbegriffe | Dauer | Prio |
|---|---|---|---|---|
| `step_grass_a` / `_b` | ton auf Wiese | grass, step, walk, Gras, Schritt, Schritte | 150–300 ms | **P0** |
| `step_stone_a` / `_b` | ton auf Stein | stone, concrete, rock, step, Stein, Schritt | 150–300 ms | **P0** |
| `step_wood_a` / `_b` | ton auf Holz | wood, plank, floor, creak, Holz, Dielen | 150–300 ms | P1 |
| `step_water_a` / `_b` | ton in Wasser | water, splash, wade, shallow, Wasser, plätschern | 200–400 ms | P1 |
| `step_dirt_a` / `_b` | ton auf Erde | dirt, gravel, sand, step, Erde, Kies | 150–300 ms | P1 |
| `step_metal_a` / `_b` | ton auf Metall | metal, grate, grating, Metall, Gitterrost | 150–300 ms | P2 |
| `jump_land` | Landeton | land, landing, thud, Landen, Aufprall | 200–400 ms | P1 |
| `jump_effort` (optional) | — | grunt, jump, effort, Stöhnen, Sprung | 300–500 ms | P2 |

**Such-Strategie:** Nimm ein Sampleset, das *einen* Fußtritt in 4 Varianten hat,
statt 4 Sets mit je einem. Konsistenz > Vielfalt bei Footsteps.

---

## 2. WEAPON & COMBAT (Kategorie `weapon`, Budget 12, Priority 70)

Ersetzt: `playSyntheticTrigger`-Artige Impact-Töne und die generischen
`AudioEngine`-Calls. **Das ist dein Schwert-und-Blitz-Fundus — P0 überall.**

| Schlüssel | Was es ist | Suchbegriffe | Dauer | Prio |
|---|---|---|---|---|
| `sword_swing_a` / `_b` | Schwung durch die Luft (whoosh) | sword, swing, slash, whoosh, air, Schwert, Schwung, Hieb | 300–600 ms | **P0** |
| `sword_hit_flesh_a` / `_b` | Treffer auf Gegner | sword, hit, flesh, impact, gore, Schwert, Treffer | 200–400 ms | **P0** |
| `sword_hit_metal_a` / `_b` | Treffer auf Schild/Rüstung | clang, metal, parry, block, blocken, Metall, Schild | 300–600 ms | **P0** |
| `sword_draw` | Ziehen aus der Scheide | draw, unsheathe, schneiden, ziehen, blade | 400–800 ms | P1 |
| `arrow_release` | Bogen loslassen | bow, release, arrow, shot, Pfeil, Bogen, Abschuss | 150–300 ms | **P0** |
| `arrow_impact` | Pfeil im Ziel | arrow, hit, thwack, stick, Pfeil, Treffer | 200–400 ms | P1 |
| `bow_draw` | Bogen spannen | bow, draw, creak, spannen, Sehne | 400–800 ms | P1 |
| `lightning_cast_a` / `_b` | Blitz-Zauber | lightning, thunder, zap, electric, Blitz, Donner, Elektro | 600–1500 ms | **P0** |
| `lightning_impact` | Blitz-Aufschlag | lightning, impact, crackle, Einschlag | 400–800 ms | P1 |
| `staff_cast` | Stab-Zauber | staff, magic, cast, whoosh, Zauber, Magie | 400–800 ms | P1 |
| `magic_charge` | Aufladung | charge, gather, magic, aura, Aufladen | 600–1200 ms | P1 |
| `explosion_a` / `_b` | Explosion | explosion, blast, boom, detonation, Explosion, Knall | 800–2000 ms | **P0** |
| `knife_slash` | Messer/Dolch | knife, slash, dagger, quick, Messer, Dolch | 200–400 ms | P1 |
| `reload_step` | Magazinwechsel (Einzelteil) | reload, mag, click, magazine, Nachladen | 150–300 ms | P1 |
| `gun_cock` | Verschluss | cock, slide, bolt, hammer, Schlagbolzen | 150–300 ms | P1 |
| `dry_fire` | Klick ohne Munition | dry, click, empty, verschoßen | 80–150 ms | P1 |
| `hit_flesh_generic` | generischer Treffer | punch, hit, body, flesh, Schlag, Treffer | 150–300 ms | P1 |
| `critical_hit` | Kritischer Treffer | critical, crit, heavy, sharp, Kritisch, schwer | 300–600 ms | P2 |
| `block_perfect` | Perfekter Block | parry, perfect, ring, block, Parade | 300–500 ms | P2 |

**Die goldene Regel für Combat:** Swing (whoosh) und Impact (hit) sind **zwei
verschiedene Sounds**. Wer nur `sword_hit` hat, klingt nach Stock — der Schwung
vor dem Treffer ist der halbe Gamefeel. Deshalb `sword_swing` P0, obwohl es
"nur Luft" ist.

---

## 3. ENEMY (Kategorie `enemy`, Budget 14, Priority 50)

Ersetzt: `GameAudioManager.playEnemySound` — heute ein Sinus mit
`growl/attack/death`-Parametern und einem `character`-Offset (Frequenz je
Charakter). Der prozedurale Pfad bleibt als Fallback für neue Gegnertypen ohne
Sample.

| Schlüssel | Was es ist | Suchbegriffe | Dauer | Prio |
|---|---|---|---|---|
| `enemy_growl_a` / `_b` | generisches Knurren | growl, monster, snarl, beast, Knurren, Monster | 600–1500 ms | **P0** |
| `enemy_attack` | Angriffsschrei | roar, attack, screech, shriek, Brüllen, Angriff | 500–1200 ms | **P0** |
| `enemy_death_a` / `_b` | Sterben | death, dying, collapse, deathrattle, Sterben, Tod | 800–2000 ms | **P0** |
| `enemy_hurt` | Treffer erhalten | hurt, pain, grunt, yelp, Schmerz, Verletzung | 300–600 ms | P1 |
| `undead_groan` | Untoter | zombie, groan, undead, undead, Untoter, Ächzen | 700–1500 ms | P1 |
| `insect_chitter` | Insekt/Gewimmel | chitter, insect, click, skitter, Insekt, Zirpen | 400–800 ms | P2 |
| `boss_roar` | Boss-Erscheinen | boss, roar, massive, huge, Boss, Brüllen | 1000–2500 ms | P1 |
| `spider_screech` | Spinne/Spuk | spider, screech, skitter, Spinne, Kreischen | 400–800 ms | P2 |

**Tipp:** `playEnemySound` bekommt heute `character` als Frequenz-Offset — du
kannst also mit **einem** Sample + `pitchJitter` mehrere Gegner abdecken, und
nimmst nur für die zwei, drei Hauptgegner eigene Sounds.

---

## 4. UI (Kategorie `ui`, Budget 6, Priority 80)

Ersetzt: `playSyntheticTrigger` — heute exakt **zwei** Töne (880/1320 Hz Sinus
bzw. Triangle). Hier ersetzt du bewusst *nicht alles*, weil die Synthese für
UI-Blips schnell und konsistent ist. Nimm Samples nur für die **Momente mit
Gewicht**.

| Schlüssel | Was es ist | Suchbegriffe | Dauer | Prio |
|---|---|---|---|---|
| `ui_confirm` | Bestätigung | confirm, blip, positive, tick, Bestätigung, Ping | 80–200 ms | P1 |
| `ui_cancel` | Abbrechen | cancel, negative, blip, down, Abbrechen | 80–200 ms | P1 |
| `ui_error` | Fehler/blockiert | error, denied, buzz, wrong, Fehler, Verbot | 150–400 ms | P1 |
| `ui_pickup` | Item aufnehmen | pickup, collect, coin, grab, Aufnehmen, Münze | 200–500 ms | **P0** |
| `ui_equip` | Waffe anlegen | equip, draw, cock, Anlegen, Ausrüsten | 200–400 ms | P1 |
| `ui_levelup` | Levelaufstieg | levelup, fanfare, achievement, upgrade, Aufstieg, Fanfare | 800–2000 ms | P1 |
| `ui_quest_complete` | Quest fertig | quest, complete, success, jingle, Quest, Erfolg | 800–2000 ms | P2 |
| `ui_menu_move` | Menü-Navigation | hover, menu, tick, select, Menü, Auswahl | 60–150 ms | P2 |
| `ui_damage_taken` | Spieler wird getroffen (screen) | impact, hit, pain, player, Treffer, Schmerz | 300–600 ms | **P0** |
| `ui_low_health` | Warnung Health | alarm, heartbeat, low, warning, Alarm, Herz | 600–1200 ms | P2 |

---

## 5. AMBIENT (Kategorie `ambient`, Budget 6, Priority 20)

Ambient-Loops sind die **größten Dateien pro Wirkung** — hier lohnt sich
lange Dauer und aggressives OGG-Quality, weil Loops ohnehin leise sind.

| Schlüssel | Was es ist | Suchbegriffe | Dauer | Prio |
|---|---|---|---|---|
| `amb_wind_loop` | Wind (Loop) | wind, loop, ambience, outdoors, Wind, ambiente | 4–8 s | P1 |
| `amb_forest_loop` | Wald (Loop) | forest, birds, jungle, nature, Wald, Dschungel | 4–8 s | P1 |
| `amb_cave_loop` | Höhle (Loop) | cave, drip, cavern, echo, Höhle, Tropfen | 4–8 s | P1 |
| `amb_temple_loop` | Tempel (Loop) | temple, ruins, hall, reverb, Tempel, Ruinen | 4–8 s | P2 |
| `amb_fire_loop` | Feuer (Loop) | fire, campfire, crackle, flame, Feuer, Feuerstelle | 3–6 s | P1 |
| `amb_rain_loop` | Regen (Loop) | rain, drizzle, wet, Regen | 4–8 s | P2 |

**WICHTIG:** Ambient-Loops brauchen saubere **Loop-Punkte** (kein Click am
Übergang). FL Studio: Loop-Region setzen, beim Export "Loop points" beachten.
Der Engine-Convolver rechnet pro Kategorie Reverb **oben drauf** — also wieder
**trocken** exportieren.

---

## 6. Was du NICHT suchen musst (bleibt prozedural)

| Bereich | Bleibt synthetisch | Grund |
|---|---|---|
| **Music/Beats** | `engine-beats.ts`, `aurelia-beats.ts`, `ChiptuneSequencer` | Läuft bereits als Sequencer über 19 eigene WAVs — ist Musik-**Mechanism**, kein fehlender Content |
| **UI-Blips** (`ui_confirm`/`ui_cancel` bei Standard-Interaktion) | `playToneAt` 880/1320 Hz | Synthese ist hier schneller und konsistenter als Samples; zwei Töne, null Bytes |
| **Pitch/Variation** | `pitchJitter` (deterministisch) | Ersetzt Round-Robin-Dateien — du brauchst 2–3 statt 6 Varianten |
| **Reverb/Echo** | `AudioEngine`-Convolver pro Kategorie | Deshalb: alle Samples **trocken** exportieren |
| **Footstep-Neutralfall** | `playFootstep`-Synthese bleibt stehen | Fallback, wenn ein Material kein Sample hat |

---

## 7. FL-Studio-Export-Einstellungen (das Rezept)

**Für ALLE Sounds:**

1. **Peak-Normalize auf −3 dBFS** (nicht 0 — die Engine-Category-Gains brauchen
   Headroom).
2. **Attack:** 3–5 ms Luft lassen, aber **keine stumme Lead-in** (sonst
   verzögert sich der Treffer).
3. **Trocken exportieren** — kein Reverb, kein Delay. `AudioEngine` hat einen
   Convolver pro Kategorie; doppeltes Reverb = Matsch.
4. **Mono** für alles, was über `playAt`/`PannerNode` läuft (das ist fast alles).
   Stereo nur für Music- und Ambient-Loops.
5. **44,1 kHz**, 16 bit. (22 kHz wäre halbe Größe, aber Schwert-Transients und
   Blitz wollen die oberen 10 kHz.)
6. **OGG Vorbis, Quality 5** (Loops und Ambient: Q4 reicht).
   FL Studio: *File → Export → Ogg Vorbis*. Für Batch: der ffmpeg-Einzeiler
   unten.

**Dauer-Limits:** One-Shots max. 2 s (eher 0,3–0,8 s), Loops 3–8 s.

---

## 8. Dateinamen-Konvention (wichtig für den Converter)

**Dateiname = Engine-Schlüssel**, ohne Leerzeichen, klein, `snake_case`:

```
audio-drop/
  sword_swing_a.ogg
  sword_swing_b.ogg
  lightning_cast_a.ogg
  step_grass_a.ogg
  amb_wind_loop.ogg
```

- Mehrere **Varianten** = `_a`, `_b`, `_c` an dieselbe Basis — der Converter
  fasst sie zu einem Schlüssel mit Variationsliste zusammen.
- **Endung `.ogg`** (WAVs im Drop-Ordner werden vom Converter mit warnendem
  Hinweis gemeldet, nicht still konvertiert — du willst die FL-Export-Kontrolle).
- Der Ordner liegt **im Projekt** als `client/src/assets/audio-drop/` (git-ignoriert
  oder mit rein, wie du willst); der Converter schreibt nach
  `client/src/assets/audio/` und generiert das Manifest.

---

## 9. Prioritäten-Kurzfassung (wenn du nur 30 Minuten hast)

Die **16 P0-Sounds**, die den Gamefeel sofort tragen:

```
step_grass_a/_b          sword_swing_a/_b        sword_hit_flesh_a/_b
arrow_release            lightning_cast_a/_b     explosion_a/_b
enemy_growl_a/_b         enemy_attack            enemy_death_a/_b
ui_pickup                ui_damage_taken
```

Danach P1 (macht aus "spielbar" "rund"), dann P2 (Politur).

---

## 10. Vom Ordner in die Engine

```
npm run audio:import     # scripts/convert-combat-audio.mjs
```

liest `client/src/assets/audio-drop/`, prüft Benennung/Dauer, und erzeugt:

1. `client/src/assets/audio/combat-sounds.ts` — exakt im Format von
   `engine-beats.ts` (`SOUND_KEYS` + `PRELOAD_MANIFEST`),
2. eine **Report-Zeile pro Sound** inklusive fehlender/ungültiger Dateien,
3. optional das Copy-Manifest für die OGGs.

Danach:

```ts
const combat = new CombatSounds(audioEngine);  // nach dem Muster von EngineBeats
await combat.preload();
audio.playAt('sword_swing_a', pos, { category: 'weapon', volume: 0.9 });
```

Die prozeduralen Fallbacks in `GameAudioManager` bleiben unberührt — ein
fehlender Sound hält niemals das Spiel auf.

---

## 11. Handoff-WO für den Coding-Agenten (paste-ready)

Voraussetzung: **`npm run audio:import` lief echte OGGs** — der Report druckt
die importierten Schlüssel. Gewiret wird nur, was der Report listet (das
`CombatSoundKey`-Union ist exakt die importierte Menge).

````
WO-AUDIO-1 — wire imported combat samples into the synthetic slots

Target:   Where the engine synthesizes sound today (GameAudioManager), TRY the
          imported sample first and keep the synthetic path as fallback — a
          missing sample must never mean silence. Samples are additive.

Prerequisite: `npm run audio:import` has run with real OGGs; wire ONLY keys
          the converter report lists (empty manifest = this WO is a no-op by
          design: fallbacks keep the game audible).

In-Scope Whitelist:
  - client/src/2-systems/gameplay/systems/audio/GameAudioManager.ts
    · playFootstep(position, entityId) — try imported step_* sample first
      (optional new `surface?: string` param, default = the imported generic
      set; no call-site change required), on null / no imported keys keep the
      existing playToneAt branch as-is.
    · playEnemySound('growl' | 'attack' | 'death', ...) — map to
      enemy_growl / enemy_attack / enemy_death (use CombatSounds.playVariant
      so _a/_b variants rotate deterministically), fallback synthetic.
    · ONE CombatSounds instance + preload() in the init path where the manager
      already owns this.audioEngine; void-preload with a warn on rejection,
      mirroring registerTrack/registerTrigger (their `void
      this.audioEngine.preload(...)` at L239/L258).
  - test/client/audio/CombatSampleFallback.test.ts (NEW)
  NOTHING else: no AudioEngine edits, no VOICE_POLICY / voice-budget changes,
  no webpack edits (.ogg allow-list already in), no beat-manifest changes,
  NO deletion or weakening of the synthetic branches.

Traps & Guardrails:
  - THE FALLBACK IS THE FEATURE. This WO makes samples additive; a slot whose
    sample is absent keeps synthesizing. Silence for an unimported key = the
    black-hole shape in reverse = regression. Unknown input stays observable.
  - Determinism (AGENTS.md §5): footsteps keep the deterministic jitter
    contract — sample playback passes the same playbackSalt/entityId hashing
    the engine already uses (see AudioEngine.playFootstep's docblock: an
    Engine.random version once made replays unbisectable). No Math.random().
  - playFootstep has NO surface knowledge today — do NOT build a surface
    classifier or raycast. Optional param + default set only.
  - The tree carries other agents' in-flight work: re-read a shared file
    before editing, stage only your own files, do not commit.

Deterministic Acceptance Test:
  - npx vitest run --config test/vitest.config.ts test/client/audio/CombatSampleFallback.test.ts
      1. sample available => sample API called with the imported key, synth NOT
         called;
      2. engine returns null (missing file) OR manifest empty => synthetic
         playToneAt called (mutation: remove the fallback branch => this case
         fails);
      3. preload invoked exactly once on init (mutation: drop the call => fails).
  - npm run type-check: no NEW errors. Known unrelated error:
    IStatePersistenceService (removed from shared-contracts sdk/services.ts by
    another wave while RuntimeMixerPlugin.ts imports it) — name it in the
    report, do not fix it.
  - Manual evidence via npm run dev:client: "[combat-audio] loaded N keys" log,
    footsteps audible as samples.
````
