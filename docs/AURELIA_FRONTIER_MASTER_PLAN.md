# AURELIA FRONTIER — MASTER PLAN (E0–E25)

> **Status:** E0-Audit abgeschlossen (2026-12-15, Branch `feat/down-revive-spec`, HEAD `1384d310`).
> Dieses Dokument ist die einzige konsolidierte Plan-Datei für den Mega-Sprint
> (E1–E22 + 3-Säulen-Charakter + 16er-Raids + Editor/Diorama + Engine-Cartridge-Trennung + Easter Eggs).
> Ablage in `docs/` gemäß `AGENTS.md` §5 (Root enthält nur `ENGINE_OVERVIEW.md`).
>
> **Arbeitsregel (aus dem Sprint-Prompt, unverändert gültig):** Immer nur **1 Epoche gleichzeitig**.
> Eine Epoche ist erst `[x]`, wenn **alle** Pflicht-Gates Exit `0` liefern, dann atomarer Commit
> `feat(e<N>): …`. Kein Halb-Zeug: Jeder UI-Button hat einen echten Server-Handler oder existiert nicht.

---

## 0. Baseline (verifiziert, nicht geraten)

| Check | Befehl | Ergebnis 2026-12-15 |
|---|---|---|
| Branch/Tree | `git status` | `feat/down-revive-spec`, clean, HEAD `1384d310 feat(client): show the local player their own nametag` |
| Contracts | `npm run dev:contracts` | Exit `0` |
| Typecheck gesamt | `npm run type-check` | Exit `0` (server + client + contracts + test) |
| Architektur | `npm run validate:architecture` | Exit `0` — **1 Doctrine-Warning:** `server/src/match/RaidService.ts:159 [black-hole-classifier-default]` (vor E9/E1 fixieren oder als Altlast führen) |
| Frontier-Server-Tests | `npm run test:frontier-server` | 8 Dateien, **173 Tests bestanden** |
| Release-Scripts | `package.json` (Root) | Nur `smoke:golden-path:59` existiert. **Fehlen:** `sim:economy`, `test:soak`, `audit:assets`, `backup:data`, `bench:server-load`, `bench:engine-sim` (erst in E16/E17/E18/E22/Physik-Phase anlegen) |

**Entscheidender Vorbefund:** Commit `b4bc1521 feat(rp/raid): 3-pillar character, Fantasy-FiveM hub RP,
16-player raids and overworld interest management` hat die beiden Zusatz-Prompts „3-Säulen-Charakter"
und „16-Player Raids & Overworld Scaling" bereits weitgehend gelandet (siehe E20-Belege unten).
**Nicht neu bauen, was da ist.** Die Epochen unten bauen auf dem Ist-Stand auf.

### Pflicht-Gate nach jeder Epoche (E1+)

```bash
npm run dev:contracts
npm run type-check
npm run type-check:test
npm run audit:cycles
npm run validate:architecture
npm run validate:authority
npm run validate:zero-allocation
npm run test:frontier-server
npx vitest run --config test/vitest.config.ts
```

Release-Gate (E10/E13/E22, vollständig):

```bash
npm run dev:contracts && npm run build && npm run build:prod
npm run type-check && npm run type-check:test && npm run audit:cycles
npm run validate:architecture && npm run validate:authority && npm run validate:doctrine
npm run validate:zero-allocation && npm run validate:memory-gate && npm run validate:hardening
npm run scorecard:fps && npm run smoke:golden-path && npm run test:frontier-server
npx vitest run --config test/vitest.config.ts && npx knip --reporter compact
# + ab E16/E17/E18: sim:economy, test:soak, audit:assets, bench:server-load
```

### Harte Gesetze (Kurzform, Details in `AGENTS.md` + `docs/AGENT_DOCTRINE.md`)

1. Layer: `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`; `client/src/assets/` = Layer-null.
   Architektur-Gate erzwingt das; nie Imports aufweiten, um etwas „zum Laufen" zu bringen.
2. `EngineController` = einzige Authority für `appState`/`mode`/`hud`. `AppEventBus` nur Events mit
   echtem Emitter + Consumer + `unsubscribe()`.
3. SSOT: Schemas/Enums/Rezepte/Protokolle/Save-Migrationen → `packages/shared-contracts/src/` → sofort `npm run dev:contracts`.
4. Verboten: `@ts-ignore`, `@ts-expect-error`, `as any`, `--transpile-only`, leere `catch {}`, Tests löschen, neue Root-`.md`.
5. Zero-Alloc in 60-Hz-Loops (kein `new THREE.Vector3`, kein `.map/.filter`, kein DOM-`style.left/top`-Churn);
   jeder neue Mesh/Material/Pool/Plot-Typ muss `.dispose()` können und über `WorldResourceTracker`/`TeardownRegistry` laufen.
6. Persistenz nur mit `schemaVersion` + abwärtskompatibler Normalisierung für Alt-Accounts.
7. Wiederkehrende Bug-Form (§3 AGENTS.md): *Builder war richtig, späterer Pass hat es still rückgängig gemacht.*
   Bei korrekten Daten + falscher Szene **nicht die Daten debuggen — den späteren Pass finden.**
   Helpers: `cross()` mutiert den Receiver; `else` auf `type` ist kein Exhaustive-Check (Black-Hole);
   „konstruiert ≠ verdrahtet ≠ getickt" sind drei getrennte Beweise.

---

## 1. Audit-Legende

- **EXISTS** = echt implementiert und verdrahtet (Beleg `Datei:Zeile`).
- **PARTIAL** = Logik/Contract/UI existiert, aber nicht server-autoritativ, nicht verdrahtet oder leer initialisiert.
- **MISSING** = kein Code unter diesem Namen/Konzept gefunden (Scope: `client/src/**`, `server/src/**`,
  `packages/shared-contracts/src/**`, `test/**`; `.kilo/worktrees/**` ausgeschlossen).

## 2. Epochen-Matrix (Ist-Stand)

| Epoche | Status | Kernaussage |
|---|---|---|
| E1 Launch-Technik | **PARTIAL** | Discord-OAuth existiert (`/auth`, nicht `/api/auth`); DB-Migrationsrunner existiert; Rate-Limiter unverdrahtet; Gamepad fehlt; Mount-Speed wird serverseitig nicht angewandt (Bug-Anker) |
| E2 Tag/Nacht + Wetter | **PARTIAL** | Server-Uhr autoritativ existiert; Wetter = Stub (`clear`); Nacht-Spawn-Regeln, Stadt-Laternen-Schaltung, Fackel-Buff fehlen |
| E3 Berufe + Crafting + AH | **PARTIAL** | Gather-Logik + AH-Listing-Store existieren, aber 0 Nodes geseedet, kein Crafting-Service, kein AH-Kauf/Claim |
| E4 Mounts + Kutsche | **PARTIAL** | 1-Sitzer-Mount + Karawane (ohne Sitze) existieren; 2-Sitzer/Kutschen-Konvoi mit `seatIndex` fehlt |
| E5 Gilden + Plots | **MISSING** (Server) | Nur unverdrahtete Client-Engines (`GuildEngineCore`); kein `GuildService`, keine Plots |
| E6 Unterwelt/Fraktionen | **PARTIAL** | Fraktionsdaten + Wanted/Arrest-Loop existieren; Ruf-Gates, Kanalisation, Kopfgeld-Auszahlung fehlen |
| E7 PvP-Risikozone + Duelle | **MISSING** | Kein Duell-Protokoll, keine Grace-Timer, kein Friendly-Fire-Gate serverseitig |
| E8 Tavernen/Arena/Social | **MISSING** | Kein Würfelspiel, keine Arena-Service, kein Barde |
| E9 Mythic+ + Affixe | **MISSING** | Kein `MythicTier`/`WeeklyAffix` (0 Treffer); Leaderboard + Raid-Boss-Skalierung existieren als Basis |
| E10 GM-Panel | **PARTIAL** | Admin-Token-Gate + AdminPanelUI existieren; Rollen (`admin`/`gm`), Audit-Log, Live-Event-Spawner fehlen |
| E11 Paraglider | **MISSING** | Kein `isGliding`/`GliderConfig` (0 Treffer, alle Scopes) |
| E12 Waffen-Seele | **MISSING** | Kein `WeaponHistory`/`awakenedTier` (0 Treffer) |
| E13 Aurelia Bote + Söldner | **MISSING** | Kein Chronik-Service, kein Mercenary-Escrow |
| E14 Community-Events | **MISSING** | Kein `CommunityEventScript`-DSL/Director/Poll (0 Treffer); `ReturnAnchor` existiert als Basis |
| E15 Feel (Buffer/Camera/Audio/Patchnotes) | **EXISTS/PARTIAL** | Input-Buffer 150 ms + Audio-Ducking + UI-Scale + Context-Lost existieren; Patchnotes-Modal fehlt; Camera-Wall-Slide nur Physik generisch |
| E16 Balance/Ledger/Sim | **PARTIAL** | Commerce-Ledger idempotent vorhanden; kein generisches `txId`-Ledger, kein Hot-Reload, kein `sim:economy` |
| E17 Kill-Switches/Wartung/Soak | **MISSING** | Keine Server-FeatureFlags, kein Drain (Shutdown kommentiert explizit „does not drain"), kein Soak-Test |
| E18 Bug-Report/Webhook/Assets | **MISSING** | Kein Bug-Report-Endpoint, keine Discord-Webhook-Bridge, kein `audit:assets`; F8 öffnet Diagnostik, kein Formular |
| E19 First-60s + CoC | **PARTIAL** | Sunwell-Text + Spawn-Blur existieren als zu fixender Bug (`SpawnFanfare.ts:101`); CoC-Modal, Chat-Filter, Report fehlen |
| E20 Uniques/Sets/NPCs | **MISSING** (Seed) | Item-Katalog existiert, aber keine Kult-Unique-IDs/Sets (`u_*`) — Inhalt siehe Anhang A/B, E20 beginnt mit eigenem Mini-Audit |
| E21 i18n DE/EN + Browser-Hardening | **PARTIAL** | `i18n.ts` existiert (kleiner Key-Slice, DE/EN live); 100 %-Parität über alle Strings fehlt; Context-Lost existiert |
| E22 Public-Hosting/Backup | **PARTIAL** | `/status`+`/metrics` statt `/healthz`/`readyz`; kein `trustProxy`; IP-Limiter unverdrahtet; kein `backup:data` |
| E23 Editor + Diorama (Zusatz) | **PARTIAL** | `EditorDocument`/`SaveLoadManager` existieren; „Load Aurelia Overworld" nur als Mode-Öffnung; Diorama-Topo-Modus fehlt |
| E24 Cartridge-Trennung + Worker (Zusatz) | **MISSING/PARTIAL** | Kein `GameCartridge` (0 Treffer); `TerrainHeightProvider` ist aber bereits generisch/gut injizierbar; `TripleBuffer` nicht im Worker-Pfad; kein `PriorityTickScheduler` |
| E25 Easter Eggs (Zusatz) | **MISSING** | Keines der 10 Eggs gefunden (nur Verdant-Wrack-Prop als Nachbar) |
| Zusatz: 3-Säulen-Charakter | **EXISTS** | `character-identity.ts`, Character-Creation-UI, RP-Nametags/Bubbles/Slash/Campfire/Wanted — s. §3 |
| Zusatz: 16er-Raid + AOI/LOD | **EXISTS** | `raid.ts`, `RaidService`, `SpatialHashGrid`+`AoiBroadcaster`, RaidPanel 4×4, Avatar-LOD — s. §3 |

## 3. Echte Anker-Dateien (korrigierte Pfadkarte)

Der Sprint-Prompt nennt Dateien, die so **nicht** existieren. Real (verifiziert per Glob):

| Prompt-Name | Realer Pfad / Befund |
|---|---|
| `packages/shared-contracts/src/gameplay/character-creation.ts` | **Existiert nicht.** Rasse/Berufung: `gameplay/character-identity.ts:129` (`RaceId`, `RACE_PROFILES:159`), `:235` (`VocationId`). `CharacterProfile` in `gameplay/frontier-archetypes.ts:540` — **Duplikat:** zweite Profil-Wahrheit in `client/src/2-systems/gameplay/systems/frontier/FrontierContracts.ts:1395` (`ICharacterProfile`). SSOT-Konflikt in E1/E20 auflösen, nicht verschärfen. |
| `frontier-mounts.ts`, `aurelia-economy.ts`, `player-trading.ts`, `dungeonRun.ts` | Existieren: `packages/shared-contracts/src/gameplay/` (Mounts `:42`, Economy `:415 AureliaEconomyService`, Trading `:32` atomar `:190-199` server-only verdrahtet, DungeonRun `:11`) |
| `AureliaZoneBounds.ts` / `terrainHeight.ts` | **Existieren nicht.** Real: `world/aurelia-zones.ts`, `world/aurelia-zone-registry.ts`, `spatial/aurelia-terrain.ts` |
| `AureliaFrontierCityBuilder.ts` | **Existiert nicht.** Real: `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts` (+ `.lighting.ts`, `.props.ts`, `.terrain.ts`, `.water.ts`, `.systems.ts`, `.paths.ts`, `.barrier.ts`) |
| `AureliaAtmosphereRenderer.ts` / `WorldAtmosphereController.ts` | **Existieren nicht (Name).** Real: `client/src/4-runtime/runtime/coordinators/AtmosphericSkyRuntime.ts:119`, `DayNightCycle.ts:429`; Server-Uhr: `server/src/gameplay/TimeOfDaySystem.ts:51` (autoritativ, `ENVIRONMENT_SYNC`) |
| `phase4-networking.ts` / `phase5-ui.ts` / `EngineController.ts` | Existieren in `client/src/4-runtime/runtime/bootstrap/` bzw. Runtime-Layer; Netzwerk-Client: `client/src/3-network/network/MultiplayerClient.ts` |
| `time-of-day.ts` (shared) | `world/time-of-day.ts:28` Lighting-Tabelle existiert, ist aber **ungenutzt** (0 Consumer) — E2 muss sie verdrahten oder löschen (Doctrine: Feld, das nichts liest, lügt) |
| Server `auth/`, `ws/`, `hub/`, `dungeon/`, `match/`, `gameplay/`, `persistence/`, `http/` | Real: `auth/` (15 Dateien, u. a. `oauth-routes.ts`, `character-store.ts`, `admin-guard.ts`), `match/` (`RaidService.ts`, `DungeonInstanceService.ts`), `gameplay/` (`TimeOfDaySystem.ts`, `ChatSystem.ts`, `StatusRuntime.ts`, `bankTransfer.ts`), `snapshot/` (`SpatialHashGrid.ts`, `AoiBroadcaster.ts`), `movement/MovementRuntime.ts`, `persistence/CommerceLedgerStore.ts`, `db/SQLiteAccountDatabase.ts`, `http/httpGuards.ts`, `security/ServerRateLimiter.ts`, `core/GameSession.ts` (Zentral-Verdrahtung). `ws/`/`hub/`/`dungeon/` als Ordnernamen so nicht vorhanden — Funktionen liegen in obigen. |
| `TripleBuffer.ts` / `workers/` | `client/src/0-foundation/foundation/TripleBuffer.ts:34` wird im Game-Loop genutzt (`GameLoop.ts:60`); `client/src/workers/SimulationWorker.ts` nutzt rohe `SharedArrayBuffer`, **nicht** TripleBuffer (E24) |
| `i18n.ts` | `client/src/0-foundation/foundation/i18n.ts:135` EN / `:193` DE, Live-Switch `:659` — kleiner Slice (Menü/HUD), E21 erweitert typsicher |
| `SpawnFanfare.ts` | `client/src/4-runtime/ui/SpawnFanfare.ts:101` `'arriving at sunwell meadow'`, Blur `:120-125` — E19-Hauptanker |
| Raid/AOI (fertig) | `packages/shared-contracts/src/gameplay/raid.ts:20` (`MAX_RAID_SIZE=16`), Server `server/src/match/RaidService.ts`, `server/src/snapshot/SpatialHashGrid.ts:100` + `AoiBroadcaster.ts:57`; Client `RaidPanel.ts` (0,1s-Gate), `PlayerModelSystem.ts:1340` LOD-Tiers. `QuantizedPlayerDelta` (`raid.ts:199`) ist definiert aber **ungenutzt** — echte Quantisierung liegt in `BinaryPacketProtocol.ts:45`/`ServerNetcodeRelay.ts:52` (E24/Dedup-Kandidat) |

---

## 4. Epochen im Detail

Jede Epoche: **Ist → Bauen → Anker → Tests**. „Bauen" ist die kondensierte Pflicht aus dem Sprint-Prompt;
bei Widerspruch zwischen Prompt-Dateinamen und Realität gilt die Pfadkarte oben.

### E1 — Launch-Technik-Fundament `[ ]`

**Ist:** Server-Migrationsrunner existiert (`db/SQLiteAccountDatabase.ts:123` v1–6, `persistence/CommerceLedgerStore.ts:187`).
Discord-OAuth existiert, aber Mount `/auth` statt `/api/auth` (`server/src/index.ts:245`, Routen `auth/oauth-routes.ts:358/395/475`).
`ServerRateLimiter.tryConsume:59` ist **toter Code** (0 Caller); verdrahtet sind Fixed-Window-Buckets
(`http/httpGuards.ts:106`, Keys ohne Chat/Trade/AH/Craft/GM). Kein Gamepad (`navigator.getGamepads` 0 Treffer;
nur Typen in `InputMappingCore.ts:17`). `KeybindingStore` existiert (0-foundation). Auto-FPS: adaptiver Loop
existiert (`PS1RenderingPipeline.ts:1517 AdaptiveResolutionController`), persistiert aber nicht als Erststart-Kalibrierung.
**Bug-Anker:** `movement/MovementRuntime.ts:244` wendet nur Multiplikatoren `<1` an → Mount-Speed wird serverseitig ignoriert.

**Bauen:**
- [ ] Erststart-Kalibrierung (erste Sekunden Frame-Pacing → Low/Medium-Preset, persistiert in `GraphicsSettings`)
- [ ] Gamepad-Mapping (Move/Camera/Interact/Attack/Skills 1–4/Mount/Ping) über `KeybindingStore`, `AbortController`-Cleanup
- [ ] Anti-Cheat: Speed-/Teleport-Plausibilität inkl. Mount/Dash/Waystone/`ReturnAnchor` (und später Glide aus E11 als Flag)
- [ ] Token-Bucket-Rate-Limits für Chat, Trade, AH, Crafting, GM verdrahten (Server entscheidet, Client nur Anzeige)
- [ ] Discord-OAuth: Mount-Entscheidung `/api/auth/discord` vs. Bestand `/auth` (Kompatibilität!), Fallback Guest/Password wenn `DISCORD_CLIENT_ID` fehlt
- [ ] Save-`schemaVersion` + Migrationsrunner für Accounts/Inventare/Gilden/AH/Leaderboards vervollständigen (Bestand nutzen, nicht neu erfinden)
- [ ] SSOT-Konflikt `CharacterProfile` (contracts) vs. `ICharacterProfile` (client FrontierContracts) auflösen

**Tests:** Anti-Cheat-Speed-Check (inkl. Mount-Faktor >1), Rate-Limiter-Buckets, Save-Migration Altprofil ohne `raceId`/`vocationId`.
**Commit:** `feat(e1): launch foundation — anti-cheat, rate limits, gamepad, discord mount, save migrations`

### E2 — Tag/Nacht + Wetter mit Konsequenzen `[ ]`

**Ist:** Autoritative Uhr existiert serverweit (`TimeOfDaySystem.ts:51`, Tick/Broadcast `GameSession.ts:3010`).
Shared-Tabelle `time-of-day.ts:28` ungenutzt. Wetter hardcoded `clear` (`GameSession.ts:661`). Stadt-Laternen nur
Emissive-Deko (`AureliaFrontierWorldBuilder.ts:1336`), kein Nacht-Schaltplan/Light-Cap. Fackel-Licht existiert
(`WeaponPresentationSystem.ts:1878`), aber kein Offhand-Socket/Wärme-Buff.
**Bauen:** `WorldTimeOfDay 0..24h` als Shared-SSOT verdrahten (Server sendet, `AtmosphericSkyRuntime`/`DayNightCycle` konsumieren);
Wetter-Zustand server-autoritativ; Laternen nachts ein (Emissive + gepoolter Key-Light-Cap);
Fackel bothand-Lichtradius + Nacht-Wärme-Buff; Nacht (21–05) + Sturm: stärkere Untoten/Geister-Elites + Mondblumen-Spawns.
**Tests:** Tag/Nacht-Übergang, Nacht-Spawn-Regeln (deterministischer Seed), Laternen-Cap-Zähler.
**Commit:** `feat(e2): authoritative day/night and weather with spawn consequences`

### E3 — Berufe, Crafting, Auktionshaus `[ ]`

**Ist:** Reine Gather-Logik (`gathering-skills.ts:90`, inkl. `respawnMs`, kein Herb-Knoten) + Server-Grant
(`GameSession.ts:5377`) — aber `createGatheringState([])` (`GameSession.ts:875`): **0 Nodes, Feature tot.**
Kein Server-Crafting (nur Client-Voxel/Horadric-Duplikate). AH: nur Listing-Store
(`SQLiteAccountDatabase.ts:181`, transaktional `:747`), kein Kauf/Claim; Client-AH-Engine unverdrahtet.
**Bauen:** 3 Quellen gepoolt/instanced mit Server-Cooldown (Angeln AureliaLake `-140,320` + Fluss mit Timing-Prompt,
Bergbau `iron_ridge`, Kräuter `whisper_woods` inkl. Nacht-Pflanzen); `CraftingRecipes` in shared-contracts
(Koch/Alchemist Buff-Food 20 Min + Tränke, Schmied Wetzsteine/Soulstone-Upgrades; Rezepte Anhang B);
`AuctionHouseService`: Listen mit `tomeState`+`weaponAppearance`, atomarer Kauf (Server-Lock gegen Double-Buy),
Offline-Gold-Claim-Box Hub, `schemaVersion`-persistiert.
**Tests:** Doppelkauf-Lock, Offline-Claim, Material-Abzug, Node-Cooldowns, Angel-Timing-Fenster.
**Commit:** `feat(e3): gathering nodes, crafting recipes, atomic auction house`

### E4 — Mounts, 2-Sitzer, Kutschen-Konvoi `[ ]`

**Ist:** 1-Sitzer-Mount fertig (Client `MountSystem.ts` Stamina, Server-Summon `GameSession.ts:4107`,
Gear-Equip prüft Ownership nicht `:4231`). Karawane ohne Sitze server-seitig vorhanden
(`GameSession.ts:5258` Start/Waypoints/Angriff/Loot/Rewards). Kein `seatIndex`/Coach.
**Bauen:** Pfiff/Beschwörungs-Cast (Abbruch bei Schaden), Mount-Speed + Galopp-Ausdauer, Abmount-Sprungangriff;
2-Sitzer + Händlerkutsche (Fahrer + bis 3 Mitfahrer `seatIndex 0..3`, route Aurelia-Haven → Sun Citadel,
Mitkämpfen erlaubt), server-autoritative Banditen-Hinterhalte, Ziel-Reward (Gold+Ruf) für alle Insassen.
**Tests:** Mount-Speed-Freigabe im Anti-Cheat (E1-Anker!), Multi-Seat-Attachment, Konvoi-Abschluss-Belohnung.
**Commit:** `feat(e4): mount feel, two-seat coach and co-op caravan convoys`

### E5 — Gilden, Banner, Plots `[ ]`

**Ist:** Server-seitig **MISSING**. Client-Engines (`1-kernel/guild/GuildEngineCore.ts:160`,
`GuildTradeStallUIBridge.ts`) werden nirgends instanziiert (Doctrine: konstruiert ≠ verdrahtet).
**Bauen:** `GuildService` (Gründen Gold-Kosten, Einladungen, Ränge Leader/Officer/Member, `/guild`-Chat,
Gildenbank-Truhe mit Server-Lock + Audit-Log, Wappen-Farbe auf Umhang/Schild);
Plots am Haven-Rand / Gilden-Halle (Kauf/Miete, Möbel/Trophäen aus 16er-Raids, Lagertruhe,
Voxel-Setzer mit Chunk-`.dispose()` + Persistenz). Voxel-Tool existiert, ist aber `VOXEL_ENABLED=false`
(`AureliaFrontierRuntimeDirector.ts:1955`) — vor Plot-Freischaltung Begründung dort adressieren.
**Tests:** Gildenbank-Atomarität (gleichzeitige Abbuchung), Plot-Ownership/Persistenz nach Relog.
**Commit:** `feat(e5): guilds with bank vault and owned voxel plots`

### E6 — Unterwelt, Fraktionen, Gesetz `[ ]`

**Ist:** Fraktionsdaten (`lore.ts:57 FACTIONS`) + Ruf nur client-seitig; kein Server-Gate.
Wanted/Arrest/Ticket-Loop existiert (`GameSession.ts:1456` Arrest mit Cooldown, `:1483` Buße, Decay `:1793`),
aber **kein Kopfgeld-Payout**, keine Sewer-Area. `WantedState`-Typ (`character-identity.ts:332`) ist ungenutzt
— Live-Logik nutzt flache Felder (`entity.ts:184`): eine Wahrheit behalten.
**Bauen:** 4 Fraktionen mit Rängen Neutral→Vertraut→Verbündet→Legende (server-geprüft);
Kanalisation/Schwarzmarkt unter Haven (versteckter Zugang, Ruf-Gate, Schmuggel-Aufträge);
`wantedLevel` aus Schmuggel/Diebstahl → Büttel sehen Fahndungen (Schwarzes Brett), Festnahme mit
Kopfgeld-Auszahlung, fairem Cooldown + Respawn-Schutz.
**Tests:** Ruf-Freischaltung, Kanalisations-Zutritt (Gate + Gebiet), Wanted→Bounty-Loop, Anti-Grief-Cooldown.
**Commit:** `feat(e6): factions, sewer underworld and wanted/bounty loop`

### E7 — PvP-Risikozone + Duell-Flagge `[ ]`

**Ist:** **MISSING** serverseitig (Client-`PvPZone` in `GameModeOrchestrator.ts:270` unverdrahtet).
**Bauen:** Duelle überall (1v1/2v2, Challenge→Flagge→Verlierer `1 HP`, kein Tod/Itemverlust);
`ashen_crater` + Konvoi-Schlucht als markierte Risikozone (Warn-Banner, 5s Grace, +100 % Loot/Gold/Soulstone,
Angriff auf Nicht-Party/Gilde, Drop nur aus ungesichertem Zone-Gold/Beutel — **nie Gear/Tomes**);
Friendly-Fire-Block außerhalb der Zone (Server-Gate in `combatValidationRuntime.ts` ergänzen).
**Tests:** Duell-1HP-Stopp, Safezone-FF-Block, Grace-Timer, Drop-Beschränkung.
**Commit:** `feat(e7): opt-in duels and ashen-crater pvp risk zone`

### E8 — Tavernen-Minispiele, Arena, Social-RP `[ ]`

**Ist:** **MISSING** (kein Dice/Arena-Service). Sitz-Bänke + NoticeBoard existieren als Nachbarsysteme.
**Bauen:** Tavernen-Würfel „Aurelia Knochen" (≤4 Spieler, server-RNG, Gold-Einsatz, Disconnect-Refund);
Stadt-Arena/Duell-Grube (1v1/2v2, Zuschauerränge, optionale Wette); Barden-Instrumente (Radius-Regen-Buff)
+ stündlicher Angel-Wettbewerb am See-Steg.
**Tests:** Würfel-Pot-Auszahlung (Summe invariant), Arena-Match-Reset, Disconnect-Auflösung.
**Commit:** `feat(e8): tavern dice, city arena and social rp activities`

### E9 — Mythic+ Endlos-Skalierung `[ ]`

**Ist:** `dungeonRun.ts` Basis + Leaderboard (`leaderboardStore.ts:50`) + Raid-Skalierung
(`raid.ts:130` Faktor 6–16). **Kein** Tier/Affix (0 Treffer).
**Bauen:** `MythicTier 1..30` + rotierende `WeeklyAffixes` (`blood_moon`, `volatile_corpses`, `arcane_storm`,
`bolster­ing`) in shared-contracts; deterministische HP/Schaden-Skalierung, Item-Level/Tome-Chance/
`void_prismatic`-Raten nach Tier; beste Stufe pro Spieler/Raid persistiert, saisonale Rangliste.
Vorher E1-Doctrin-Warnung `RaidService.ts:159` (Black-Hole-Classifier) mitfixieren.
**Tests:** Skalierungsformel (Stichprobe Tier 1/15/30), Affix-Rotation (Seed-Woche), Leaderboard-Sortierung.
**Commit:** `feat(e9): mythic tiers 1-30 and rotating weekly affixes`

### E10 — GM/Admin-Panel + Live-Events `[ ]`

**Ist:** Token-Gate ohne Rollen (`auth/admin-guard.ts:14`, explizit „no role system"), keine Audit-Logs.
Client `AdminPanelUI.ts` existiert, Hotkey `Ctrl+Shift+D` (nicht F9 — F9 ist Flythrough, `MainMenu.ts:624`:
Konflikt entscheiden!). Boss-Spawn nur aus Authored-Packs.
**Bauen:** Rollen `admin|gm` 100 % server-validiert + GM-Audit-Log; Ingame-Dashboard (Player-Manager:
Liste/Teleport/Summon/Kick/Temp-Ban/Mute/`wantedLevel`/Gold-Korrektur; Live-Regie: Weltboss vorm Tor,
Untoten-Belagerung, Wetter/Tageszeit, Server-Banner; Monitor: WS-Clients, Event-Loop-Lag, Heap, Dungeons/Raids).
**Tests:** Nicht-GM `403`, Audit-Eintrag pro Aktion, Teleport-Validierung (Bounds).
**Commit:** `feat(e10): role-gated gm panel, live events and server monitor`

### E11 — Paraglider/Windgleiter `[ ]`

**Ist:** **MISSING** vollständig (Client Physik, Remote-Sync, Server-Accept).
**Bauen:** `GliderConfig` + `isGliding`-Flag im Player-Input/Transform-Delta (shared-contracts);
Unlock über Quest/Händler/Crafting (E3), rassespezifische Meshes (Stoff-Schwingen, Automaton-Messingflügel);
Öffnen bei `heightAboveGround >= 2.5 m` + Jump, Sinkrate −2,2…−2,8 m/s, Vorwärts 16–18 m/s, Stamina-Verbrauch,
Auto-Close bei Boden/Wand/Wasser/Angriff; gepooltes Mesh am Rücken-Socket, Remote-Sichtbarkeit im AoI;
E1-Anti-Cheat akzeptiert Glide-Korridor (keine Rubberbands von `iron_ridge`).
**Tests:** Aktivierung ≥2,5 m, Auto-Close Landung/Wasser, Anti-Cheat-Freigabe, Remote-`isGliding`-Sync.
**Commit:** `feat(e11): paraglider glide physics, visuals and anti-cheat corridor`

### E12 — Waffen-Seele / Kill-Chronik `[ ]`

**Ist:** **MISSING**. Nur Per-Spieler-`kills` (`entity.ts:147`), keine Per-Waffe-Historie.
**Bauen:** `WeaponHistory { forgedBy?, originZone?, kills, bossKills, notableKill?, awakenedTier?: 0|1|2 }`
abwärtskompatibel an Waffen-Instanzen + `schemaVersion`-Migration (E1-Runner);
server-autoritative Inkremente im Combat-Handler (`FrontierCombatHandler`/GameSession Kill-Pfad),
Erhalt über Trade (E3/`player-trading`) + AH; Tooltip-Gravur (DE/EN), `awakenedTier`-Emissive über
gecachten Material-Key (0 neue Geometrien/Allocs pro Frame).
**Tests:** Kill-Increment (Mob/Boss), Persistenz über Trade/AH-Listing, Tooltip-Format, Tier-Schwellen 100/500 deterministisch.
**Commit:** `feat(e12): weapon soul kill chronicle with trade-safe history`

### E13 — Aurelia Bote + Söldneraufträge `[ ]`

**Ist:** **MISSING** (Chronik/Escrow 0 Treffer).
**Bauen:** `WorldChronicleService` (persistierter Ring-Buffer max. 50, `schemaVersion`, Auto-Headlines aus
E9-Rekorden, E6-Festnahmen, Weltboss/Konvoi E4, Gilden/Plots E5; Abruf Schwarzes Brett + `/news`);
`MercenaryContractService` (Auftrag am Brett, Gold-Escrow **atomar bei Erstellung abgezogen**, Auszahlung bei
Erfüllung, Refund bei Ablauf/Abbruch, Anti-Double-Claim).
**Tests:** Ring-Limit 50, Escrow Abzug/Erfüllung/Refund-Atomarität, Doppel-Claim blockiert.
**Commit:** `feat(e13): aurelia herald chronicle and escrowed mercenary contracts`

### E14 — Admin Community Tool (Event-DSL) `[ ]`

**Ist:** **MISSING** (DSL/Director/Poll/Scheduler 0 Treffer). `ReturnAnchor` existiert
(`lifeState.ts:58`, Verdrahtung `GameSession.ts:1276`, `index.ts:2225`) als Fundament.
**Sicherheitsgesetz:** Keine `eval`/`new Function`. Nur deklarative `CommunityEventScript`-DSL:
Steps `announce | set_environment | teleport_players | set_world_modifier | spawn_wave (Cap ≤60) |
spawn_boss | wait | wait_cleared | grant_rewards | restore_world`; `CommunityPollState` (2–4 Kandidaten);
`ScheduledCommunityEvent` (Cron/Intervall/Uhrzeit). Scope-Regel: Instanzen (Raid/Dungeon) werden bei
Massen-Teleport geschützt (`scope !== 'opt_in_only'` skippt), Overworld-Spieler erhalten `ReturnAnchor`.
**Server `CommunityEventDirector`:** Validator (Caps, Bounds 10×10 km², keine negativen Timer), persistierte
Custom-Scripts (`schemaVersion`), deterministische State-Machine im Server-Tick, **PANIC RESET**
(Entities löschen, Zeit/Wetter/Modifier zurück, ReturnAnchor-Heimkehr, GM-Audit).
**Client:** Event-Studio-Tab im GM-Panel (Visual Builder + JSON-Editor, Poll/Timer-Planung, PANIC-Button,
Live-Monitor) + Spieler-HUD (Banner, `[J]` Beitreten, Poll-Widget 30 s, `1/2/3`).
**Templates:** 5 Start-Events — vollständige JSON-Vorlagen in Anhang D.
**Tests:** Validator lehnt >Cap/Out-of-Bounds ab, Nicht-Admin `403`, Multi-Step-Restore inkl. PANIC RESET,
Poll 1 Stimme/Account + Auto-Start, Raid-Schutz bei Overworld-Teleport.
**Commit:** `feat(e14): community event dsl, director, studio and live polls`

### E15 — Feel: Input-Buffer, Camera-Slide, Audio-Ducking, Patchnotes `[ ]`

**Ist:** Input-Buffer **EXISTS** (`feel/InputBuffer.ts`, `WeaponSystem.ts:1140` 150 ms/Capacity 2),
Audio-Ducking **EXISTS** (`AudioDucking.ts:92`, `FeelCoordinator.ts:557`), Physics-Wall-Slide existiert
generisch — Camera-Slide fehlt. Patchnotes **MISSING**.
**Bauen:** Buffer-Ablauf verhindern (exakt 150-ms-Fenster im Input-Layer, erster freier Frame feuert);
Camera-Wall-Slide mit **einer** gepoolten Probe, 0 Allocs im Tick (Scratch-Vektoren);
Audio-Ducking an Boss-Hörner/Announcements (−30 % Gain, ~1,5 s) — Bestand prüfen, Lücken schließen statt neu bauen;
`PATCH_NOTES` + `localStorage.lastSeenVersion`-Modal beim Login-Übergang.
**Tests:** Buffer feuert nach Cooldown-Ende / verfällt nach 150 ms, Patchnotes-Versionssprung zeigt/versteckt korrekt.
**Commit:** `feat(e15): input buffering, camera wall-slide, audio ducking, patch notes`

### E16 — Hot-Reload-Balance, txId-Ledger, Economy-Sim `[ ]`

**Ist:** Commerce-Ledger idempotent (`(provider,event_id)`-PK) als Vorlage; kein generisches Ledger,
kein Balance-Hot-Reload, kein `sim-economy.mjs`, keine `sim:economy`-Script.
**Bauen:** `DATA_DIR/balance-overrides.json` schema-validiert (`dropRateScale`, `goldRateScale`, `vendorTaxRate 0.05`,
`ahFeeRate 0.08`, `bossHpScale`, `xpRateScale` — Startwerte Anhang F), Admin-Reload ohne Restart
(ungültig/negativ strikt ablehnen); `TransactionLedger` mit `txId`-Idempotenz für AH/Trade/Gildenbank/Escrow/Vendor
+ `ledger.ndjson` + `goldCreated`/`goldSunk`; `scripts/sim-economy.mjs` (10.000 Kills + 500 Runs, <3 s, echte
Loot-Funktionen, Gold/h + Rarity + Inflationswarnung) + `npm run sim:economy`.
**Tests:** Duplicate-`txId` blockiert, Balance-Schema lehnt Negative ab, Sim läuft im Zeitbudget.
**Commit:** `feat(e16): hot-reload balance, txid ledger and economy simulator`

### E17 — Kill-Switches, Wartungs-Drain, Soak-Test `[ ]`

**Ist:** **MISSING** (keine Server-Flags; Shutdown „does not drain" `index.ts:3254`).
Client-`FeatureManager.ts:137` ist nur lokal — nicht als Server-Wahrheit wiederverwenden.
**Bauen:** `FeatureFlags` in shared-contracts (`auctionHouseEnabled`, `tradingEnabled`, `guildBankEnabled`,
`mercenaryBoardEnabled`, `pvpZoneEnabled`, `communityEventsEnabled`), GM-Toggle → Server blockt mit
`FEATURE_DISABLED`, Sync `FEATURE_FLAGS_SYNC` an Clients (UI sperrt sauber);
`MAINTENANCE_START { minutes }` (Countdown-Banner, keine neuen Dungeon/Raid-Starts, aktive Kämpfe beenden,
`flushAll()` vor Ablauf); `scripts/soak-test.mjs` + `npm run test:soak` (Bots, `SOAK_SECONDS` Default 45 s,
Heap/RSS + Tick-P99-Gate).
**Tests:** Kill-Switch blockt Aktion + Sync, Maintenance sperrt Raid-Starts, Soak-Basislauf grün.
**Commit:** `feat(e17): live kill switches, maintenance drain and soak test`

### E18 — F8-Bug-Report, Discord-Webhook, Asset-Audit `[ ]`

**Ist:** Kein Endpoint/keine Bridge/kein Script. F8 = Diagnostik (`RuntimeOverlayCoordinator.ts:528`).
**Bauen:** Client Error-Ring-Buffer (30 Einträge, 0 Allocs Normalbetrieb) + F8-Formular (1 Satz,
Canvas-Thumbnail JPEG, Pos/Zone, FPS/1 %-Low, Version, Logs) → rate-limited `POST /api/bug-report`;
`server/src/integrations/discordWebhook.ts` (`DISCORD_BUG_WEBHOOK_URL`/`DISCORD_NEWS_WEBHOOK_URL`,
Fallback `DATA_DIR/bug-reports.ndjson`/No-Op — crasht nie lokal/CI); Aurelia-Bote-Highlights → News-Webhook;
`audit:assets` (`.glb`-Texturen >1024 px, Meshopt/KTX2-Decoder-Fallback-Check im Loader).
**Tests:** Report-Rate-Limit, Webhook-Fallback ohne Env, Asset-Audit erkennt Oversize-Fixture.
**Commit:** `feat(e18): f8 bug reports, discord webhook bridge and asset audit`

### E19 — First-60-Seconds: Sunwell-Fix, Flyover, Code of Conduct `[ ]`

**Ist:** Bug existiert wörtlich: `SpawnFanfare.ts:101` `'arriving at sunwell meadow'`,
Blur `backdropFilter blur(14px):120`, Lore-Texte `spawnFanfareLore.ts:27-53` („Sunwell Meadow …"),
`GameLaunchCoordinator.ts:2438` Verdrahtung. Gast-Button existiert (`AuthHudPanel.ts:60`), 1-Klick-Direktstart nicht.
**Bauen:** Alle Spieler-facing „Sunwell"-Platzhalter über `i18n.ts` → **Aurelia Haven**/Zielzone
(nicht blind alle internen Zone-IDs umbenennen — nur Anzeige-Texte; interne IDs brechen Saves!);
Flyover 4–5 s knackig, Blur-Fade ohne Reflow, **jederzeit `Space`/`ESC`/Klick-skipbar**, saubere Übergabe;
1-Klick „Sofort als Gast spielen" (+ optional Discord-Login <5 s);
Code-of-Conduct-Modal `rulesVersion=1` (Pflicht-Checkbox, DE/EN, Texte Anhang E), `acceptedRulesVersion`
server-seitig auf `accountId` (+ `localStorage` für Gäste);
Chat-/Nametag-/Brett-Profit­filter konfigurierbar; Mute (lokal) + Report (rate-limited → `reports.ndjson` + E18-Webhook).
**Tests:** `rulesVersion`-Persistenz, Filter greift, Report-Limit, Flyover-Skip räumt Listener/Blur auf.
**Commit:** `feat(e19): first-60-seconds flyover fix, guest entry and code of conduct`

### E20 — Content: 20 Uniques, Sets, NPC-Persönlichkeit, Dungeon-Gimmicks `[ ]`

**Ist:** Item-Katalog/Appearance-System existiert (u. a. `weaponAppearance`, Finish-Tiers), aber keine
Kult-Unique-IDs. Beginnt mit Mini-Inventar gegen `item-catalog.ts`, dann Seed aus Anhang A 1:1 typisiert mappen.
**Bauen:** 20 benannte Chase-Uniques (DE/EN-Name+Lore, `weaponAppearance`/`skinSeed`, echte Build-Effekte)
+ 4 Sets (2/4 Teile); Quellen: Open-World-Bosse, `windmill_crypt`, `temple_catacombs`, `ruin_vault`, 16er-Raid, Mythic+.
Kern-NPCs mit DE/EN-Kurz-Dialogen + Landmark-Lore-Tafeln (Anhang C); 2–3 Dungeon-Gimmicks
(Hebel-Tore, Deckungssäulen, Elementar-Fässer); Tomes/Keystones Anhang B bei Buildcraft mitziehen.
**Tests:** Unique-Loot-Roll-Verteilung, Effect-Trigger (Stichproben), ID/Set-Konsistenz (keine Duplikate, alle Quellen auflösbar).
**Commit:** `feat(e20): 20 cult uniques, icon sets, npc personality and dungeon gimmicks`

### E21 — DE/EN-Vollparität + Browser-Hardening `[ ]`

**Ist:** `i18n.ts` Slice existiert (DE/EN/AR, Live-Switch). `webglcontextlost` existiert (`Renderer.ts:182`).
Audio-Autoplay-Guard: prüfen. UI-Scale existiert (`OGUITheme.ts:239`).
**Bauen:** Alle harten UI-/Menü-/Quest-/CoC-/Unique-/RP-Strings in typisierte `de`/`en`-Dictionaries
(TS erzwingt 100 %-Key-Parität), Live-Switch DE|EN ohne Reload; `webglcontextlost/restored`-Reconnect-Banner
statt Weißbild; AudioContext erst nach erstem User-Klick (Safari/Chrome); UI-Scale 85–125 % + High-Contrast
für Telegraphs/Loot-Beams.
**Tests:** Typecheck beweist Parität (kein Test nötig — Compiler), Language-Switch ohne Reload, Context-Lost-Banner.
**Commit:** `feat(e21): full de/en parity and cross-browser hardening`

### E22 — Public-Hosting-Schutz + Backups + Launch-Gate `[ ]`

**Ist:** Keine `/healthz`/`readyz`-Routen (nur `/status:2951`, `/metrics:3020`), kein `trustProxy`,
IP-Limiter unverdrahtet (`ServerRateLimiter.ts:149`).
**Bauen:** `trustProxy` (Caddy/Cloudflare), WS-Connections/IP-Cap verdrahten, HTTP/WS-Payload-Caps;
`/healthz` (Liveness) + `/readyz` (Readiness inkl. Persistence-Check);
Impressum/Datenschutz/Rules-Link im Login/Footer (konfigurierbar);
`scripts/backup-data.mjs` + `npm run backup:data` (atomar, Rotation 14, Restore-Test in Vitest);
finales Launch-Gate (oben) + `smoke:golden-path` + `knip`.
**Tests:** Health/Ready gegen Test-DB, Backup→Restore Roundtrip, Payload-Cap lehnt Oversize ab.
**Commit:** `feat(e22): public hosting hardening, backups and launch readiness`

### E23 — Zusatz: Editor „Load Aurelia Overworld" + Diorama-Topo `[ ]`

**Ist:** `EditorDocument.ts:42` + `SaveLoadManager.ts:97` existieren; Aurelia-Öffnung nur als
Mode-Start (`MainMenu.ts:681 openAureliaFrontierInEditor`). Kein Diorama-Modus.
**Bauen:** Button „Aurelia Overworld laden" (Terrain/Wasser/CityBuilder/Packs/Zonen-Bounds in den Editor
hydratieren), Änderungen als Overlay/Patch-Layer im `EditorDocument`, Export als validiertes
`FrontierPack`/`AureliaTopoExport`; Fly-Edit↔Diorama-Toggle (isometrische Kamera, Fog-Override, Terrain-Fokus
auf Pivot, Kamera-Restore); Overlay-Toggles (10-m-Höhenlinien, Steigungs-Heatmap 0–28°/28–45°/>45°),
gepoolte Planungs-Overlays (Zonen-Ringe, 150-m-Camp-Wake, Beacons, Splines) alle `.dispose()`bar;
Doppelklick/`P` setzt Play-Spawn aufs Terrain. Editor↔Play-Isolation strikt (S3-T3: 0 Leak-Meshes/Listener).
**Tests:** Load→Move→Editor→Play→Editor Snapshot-Isolation, Dispose-Zähler, Export-Validierung gegen Contracts.
**Commit:** `feat(e23): editor aurelia overworld load and diorama topo mode`

### E24 — Zusatz: Engine-Core ↔ Game-Cartridge + Worker/Turbo `[ ]`

**Ist:** Gute Basis: `TerrainHeightProvider.ts:16` ist bereits generisch injizierbar (kein Leak im Core —
Aurelia-Provider wird im Runtime-Layer injiziert). Kein `GameCartridge`-Interface, kein
`PriorityTickScheduler`, Worker ohne TripleBuffer, `QuantizedPlayerDelta` ungenutzt (Dedup nötig).
Domain-Leakage-Ratchet steht bei 1163 Tokens/125 Dateien (Decke = Ist!) — Cartridge-Trennung senkt die Ratchet,
sonst blockt das Gate jeden Fortschritt.
**Bauen:** `GameCartridgeDefinition { id, world, gameplay, runtimeHooks }` (shared-contracts oder Foundation);
Aurelia-Annahmen aus Hosts (`EngineController`/Bootstrap/Server-`index.ts` schlank <300–400 LOC) in
`AureliaGameCartridge` auslagern; Architektur-Regel: kein `aurelia*`-Import aus `0-foundation`/`1-kernel`;
Terrain-Chunk-Worker (`client/src/workers/`, `tsconfig.worker.json` in Root-Typecheck, `type-check:worker` ins Gate),
Geometrie als `Transferable Float32Array/Uint16Array`, Sim-Sync über TripleBuffer mit
`crossOriginIsolated`-Fallback (COOP/COEP in Vite+Server, OAuth per Redirect statt Popup);
SoA-`TypedArray`-Hotpaths (SmiNumbers-konform), `PriorityTickScheduler` (Near 60 Hz / Mid 15 Hz / Far 2 Hz),
SpatialGrid-Buckets, Dynamic-Shadow-Anchor ~65 m, Instanced/BatchedMesh, Shader-Warmup vor `WORLD_READY`;
`EventBus` vs. `AppEventBus` je Event eine Wahrheit, Subscriptions in `TeardownRegistry`;
`CorridorOrchestrator`-Aurelia-Annahmen auslagern; `bench:engine-sim` (1000 Ticks × 200 Entities <2 ms/Tick, headless Node).
**Tests:** Cartridge-Hot-Swap Aurelia↔BlankTestWorld (DisposeAll: 0 Listener/RAF/Geometries/ Texturen), Sim-Benchmark.
**Commit:** `feat(e24): game cartridge separation, worker terrain and priority tick scheduler`

### E25 — Zusatz: 10 World-Easter-Eggs `[ ]`

**Ist:** **MISSING** (alle 10). Texte über `i18n.ts` DE/EN, Props gepoolt + `WorldResourceTracker`-dispose,
Einmal-Belohnungen server-autoritativ 1× pro `accountId` (`EASTER_EGG_DISCOVERED`-Toast), 0 Per-Frame-Alloc.
Egg-Liste: (1) Sunwell-Grabstein hinterm Hub-Gebüsch, (2) 50-m-Dreieck-Denkmal `iron_ridge`,
(3) versunkenes Bier-Boot `-140,320,-4.2 m` (50 g + „Tiefsee-Zecher", `undead`-Vorteil),
(4) „Karl" Berg-Golem an Gleiter-Rampe (3 Sprüche), (5) Tor-Blitzer bei Schnell-Durchfahrt/-flug
(Sonderzeile `constable`), (6) Mitternachts-Penner-Treffen 00:00–00:20 (`beggar` + `/beg` → 30-Min-Buff „König der Gosse"),
(7) Wirt-Öldialog für `automaton`, (8) Trainingspuppen-Spruch nach 100 Session-Treffern,
(9) tanzender Skelett-Barde Fluss-Nische (`/cheer` → 10-Min „Gute Laune" +5 % Tempo),
(10) Ende-der-Welt-Schild `r≈4.850 m` + Einmal-Truhe 35 g.
**Tests:** Einmal-Claim (2. Klick = 0/ abgelehnt), Buff-Cooldowns, Nacht-Fenster-Gate.
**Commit:** `feat(e25): ten world easter eggs with one-time account rewards`

---

## Anhang A — 20 Kult-Uniques + 4 Sets (Seed für E20)

Quelle: Sprint-Content-Pack. Mapping strikt auf echte `ItemCatalog`-/`weaponAppearance`-Typen; IDs nicht umbenennen.

| ID | Slot | Effekt (Build-verändernd) | Quelle |
|---|---|---|---|
| `u_rusty_crown_sword` Schwert der Rostigen Krone | mainhand/etched | Jeder 4. Treffer: Sundered −30 % Def, 5 s (Team) | windmill_crypt |
| `u_constable_baton` Gesetzestreue | mainhand/st. | 2× Threat, +1 s Stun vs. Wanted, Block-Schockwelle | constable_vendor/boss |
| `u_ashen_ember_staff` Glutkern-Stab | mainhand/gilded | Feuer +25 % Mana, +2 Splitter-Projektile | ashen_crater |
| `u_starsteel_scimitar` Sternenstahl-Krummsäbel | mainhand/void_prismatic | Dash lädt Krit + Kettenblitz | world_boss_lake |
| `u_clockwork_overheater` Uhrwerk-Überhitzer | mainhand/etched | Tempo-Stacks bis +45 %, 10 Stacks = Dampf-Nova | sun_citadel_raid |
| `u_gravedigger_spade` Schaufel des Totengräbers | mainhand/st. | Jeder 3. Kill: Schatten-Nova, Undead heilt 5 % | whisper_woods_night |
| `u_whispering_bough` Flüsternder Ast | mainhand/etched (Bogen) | Pfeile ricochettieren 1×, piercen chilled | whisper_woods |
| `u_beggar_skewer` Bettler-Spieß „Stück Brot" | mainhand/st. | <50 Gold: +65 % Crit, +20 % Tempo (ab 1000 g weg) | underworld_sewer |
| `u_windmill_bulwark` | offhand/etched | Block → Frost-Nova | windmill_crypt |
| `u_nightwatch_lantern` | offhand/gilded | Nacht: 2× Licht, +25 % Energy, markiert Schatten-Mobs | constable/night |
| `u_swamp_skull_chalice` | offhand/void_prismatic | Heilung kostet 8 % HP statt Mana, +40 % Heil | temple_catacombs |
| `u_dented_tin_plate` | offhand/st. | 15 % on-hit-taken: Heil-Münzen für Verbündete | beggar/hub_crate |
| `u_first_pilgrim_hood` | head/gilded | `/pray`-Segen 2× Dauer + AoE-Heal 15 m | temple_catacombs |
| `u_iron_ridge_greathelm` | head/etched | Kein Knockback; 2 s still = +35 % Rüstung | iron_ridge |
| `u_vagabond_mist_coat` | chest/etched | Dismount/Gleiter-Ende: 3 s +40 % Tempo, 1. Schlag Crit | convoy_event |
| `u_void_archivist_robe` | chest/void_prismatic | Alle-equipped Tomes +2 Ränge über Cap | sun_citadel_raid |
| `u_steamfeather_harness` | chest/gilded | Kletter/Gleit-Stamina halbiert, Sprung +20 % | iron_ridge |
| `u_courier_boots` | boots/st. | +15 % auf Straßen; Konvoi +25 % Ausweichen | convoy_event |
| `u_carouser_belt` | belt/st. | Tränke instant, 30 % Heilung an Nah-Party | tavern/ruins |
| `u_bloodpact_signet` | ring1/void_prismatic | 30 % Vitality-HP → Strength/Energy umwandeln | mythic_plus/raid |

**Sets (2/4):** Aurelia-Stadtwache (Tank: +Threat/Block; Battle-Cry 20 % zäher 3 s) ·
Lumpen des Straßenkönigs (Ausweichen; `/beg`-Tag = 30-Min Glücks-Buff +15 % Rarity) ·
Reliquien des Sonnen-Pilgers (Heilung/Regen; Revive 2× schnell mit 80 % HP) ·
Uhrwerk-Sturm (Blitz +15 %; jeder 5. Treffer Chain-Lightning ≤4 Ziele).
Jedes Unique: DE/EN-Name + Lore-Flavor (Texte im Content-Pack, unverändert übernehmen), dedizierter `skinSeed`.

## Anhang B — 8 Tomes (Keystones) + Crafting (E3)

Tomes (Attribut-Achse `strength/dexterity/vitality/energy`):
`fireball` (R3 Dreifach-Salve/Verbrannte Erde; R5 Pyro-Pakt/Sonnenlanze),
`frost_nova` (Eis-Rüstung/Kälte-Sog; Ketten-Splitter/Ewiger Frost),
`arcane_blink` (Doppel-Schritt/Zeit-Echo; Spiegelbild/Blitz-Entladung),
`heavy_cleave` (Rüstungsbrecher/Tiefer Schnitt; Henker-Pakt/Erdbeben-Welle),
`shield_bash` (Eiserner Fokus/Dornen-Wucht; Bollwerk-Segen/Donnerschlag),
`battle_cry` (Blutrausch/Herausforderung; Unaufhaltsam/Sammelruf),
`healing_melody` (Klang-Totem/Schutz-Harmonie; Auferstehungs-Hymne/Resonanz-Welle),
`shadow_totem` (Arkanes Geschütz/Blutsauger-Band; Zwillings-Pakt/Fluch der Gier).
Volltexte der Rank-3/5-Beschreibungen stehen im Content-Pack (Runde 3A) — in E20/E3 client+server identisch
aus shared-contracts lesen (ein Mapping, ein Owner — AGENTS.md §3 „Zwei Builder einer Mappung").

Crafting-Seed (E3): Robuster Heiltrank (2 Sonnenwurz + Silberbarsch), Arkantrank (2 Mondblume),
Bodos Raid-Eintopf (Goldkarpfen + 2 Sonnenwurz → +15 % Max-HP/+10 % Ausdauer, 20 Min),
Nachtjäger-Elixier (Verfluchter Aal + Mondblume → +10 % Crit/Nachtsicht), Sternenstahl-Wetzstein
(2 Eisenerz + Sternenstahl-Splitter → +12 % Waffenschaden), Prismatic-Politur (3 Splitter + 50 g).

## Anhang C — Welt-Bibel (Kern für E20/E25)

Zonen: `haven_hub` (Bodo Wirt, Hauptmann Eisen-Rolf, Ratten-Kalle → Kanalisation E6),
`AureliaLake` (Weltboss Moosrücken; Wrack-Truhe −4,2 m), `whisper_woods` (Nachtfang-Alpha 21–05),
`sunken_ruins`, `iron_ridge` (+130 m Gleiter-Startrampe), `sun_citadel` (+78 m Raid-Portal),
`ashen_crater` (+55 m Ringwall, PvP E7, Boss Aschenherz).
Dungeons: `windmill_crypt` (Brems-Hebel, Mehlfässer, Boss Gevatter Mahlstein vs. Säulen),
`temple_catacombs` (Gezeiten-Gang, Platten-Tor, Vespera-Klone mit goldener Laterne),
`ruin_vault` (Flieh-Goblin 20 s, Runen-Altar-Risiko, Zerbrochener Wächter + Deckungsfelsen-Meta).
Raids: #1 „Brennende Sonnen-Zitadelle" (Malakor Tank-Swap → Solara 3×3er-Soak + Thermal-Schock → Aurelios 3 Phasen)
und #2 „Kern des Aschenkraters" (Glutschlund-Ausbruch → Ignis/Ferro 2-Tank-Split mit 15-s-Wiederbelebung → Aschenherz Temperatur/Geysire).
Mechanik-Fundament (Soak/Personal Loot/Skalierung) existiert bereits (RaidService) — E20/E9/Inhalte darauf aufsetzen.

## Anhang D — 5 Community-Event-Templates (Seed für E14)

```json
[
  {"id":"evt_bloodmoon_siege","name":"Blutmond-Belagerung vor Aurelia Haven","scope":"overworld","maxDurationSeconds":600,
   "steps":[{"type":"announce","title":"DER BLUTMOND STEIGT AUF!","subtitle":"Alle Helden vors Stadttor!","bannerStyle":"danger"},
     {"type":"set_environment","timeOfDayHours":23.5,"weather":"storm","fogPreset":"bloodmoon","durationSeconds":480},
     {"type":"wait","seconds":15},
     {"type":"spawn_wave","enemyArchetype":"undead_skirmisher","count":20,"centerPos":[0,0,145],"radiusM":28,"hpScale":1.3,"label":"Blutmond-Vorhut"},
     {"type":"wait_cleared","timeoutSeconds":180},
     {"type":"spawn_boss","bossArchetype":"golem_boss","name":"Kriegsfürst des Blutmondes","pos":[0,0,165],"hpScale":3.5,"guaranteedLootTier":"unique"},
     {"type":"wait_cleared","timeoutSeconds":240},
     {"type":"grant_rewards","gold":350,"itemPoolId":"bloodmoon_cache","title":"Blutmond-Verteidiger","postToChronicle":true},
     {"type":"restore_world","returnTeleportedPlayers":false}]},
  {"id":"evt_glider_olympia","name":"Gleiter-Olympia vom Iron Ridge","scope":"opt_in_only","maxDurationSeconds":300,
   "steps":[{"type":"announce","title":"GLEITER-OLYMPIA!","subtitle":"[J] beitreten – Abflug in 20s!","bannerStyle":"gold"},
     {"type":"teleport_players","targetPos":[-1450,128,1200],"spreadRadiusM":12,"mode":"opt_in_portal","saveReturnAnchor":true},
     {"type":"set_world_modifier","infiniteStamina":true,"durationSeconds":240},
     {"type":"announce","title":"AUF DIE PLÄTZE... FLIEGT!","subtitle":"Segelt zum Aurelia-See-Steg!","bannerStyle":"info"},
     {"type":"wait","seconds":180},{"type":"grant_rewards","gold":250,"postToChronicle":true},
     {"type":"restore_world","returnTeleportedPlayers":true}]},
  {"id":"evt_lake_goblin_rush","name":"Schatzgoblin-Sturm am Spiegel-See","scope":"overworld","maxDurationSeconds":240,
   "steps":[{"type":"announce","title":"GOLDRAUSCH AM AURELIA-SEE!","subtitle":"18 Schatzgoblins! 2x Loot!","bannerStyle":"gold"},
     {"type":"set_world_modifier","lootMultiplier":2.0,"durationSeconds":210},
     {"type":"spawn_wave","enemyArchetype":"treasure_goblin","count":18,"centerPos":[-140,0,220],"radiusM":65,"hpScale":1.0,"label":"Fliehender Schatzgoblin"},
     {"type":"wait","seconds":190},{"type":"restore_world","returnTeleportedPlayers":false}]},
  {"id":"evt_moon_arena_chaos","name":"Low-Gravity Chaos-Arena","scope":"opt_in_only","maxDurationSeconds":360,
   "steps":[{"type":"announce","title":"CHAOS-ARENA OFFEN!","subtitle":"[J] für Mond-Gravitation im Aschekrater!","bannerStyle":"purple"},
     {"type":"teleport_players","targetPos":[0,10,-2200],"spreadRadiusM":25,"mode":"opt_in_portal","saveReturnAnchor":true},
     {"type":"set_world_modifier","gravityScale":0.45,"xpMultiplier":2.0,"pvpEnabled":true,"durationSeconds":300},
     {"type":"wait","seconds":300},{"type":"grant_rewards","gold":300,"postToChronicle":true},
     {"type":"restore_world","returnTeleportedPlayers":true}]},
  {"id":"evt_tavern_festival","name":"Abendliches Tavernen-Festival","scope":"overworld","maxDurationSeconds":600,
   "steps":[{"type":"announce","title":"TAVERNEN-FESTIVAL IN AURELIA HAVEN!","subtitle":"Doppeltes XP & Abendstimmung!","bannerStyle":"gold"},
     {"type":"set_environment","timeOfDayHours":19.5,"weather":"clear","durationSeconds":600},
     {"type":"set_world_modifier","xpMultiplier":2.0,"lootMultiplier":1.25,"durationSeconds":600},
     {"type":"wait","seconds":600},{"type":"restore_world","returnTeleportedPlayers":false}]}
]
```

## Anhang E — Code of Conduct (Seed für E19, DE/EN via i18n)

DE: 1) Respekt im RP & OOC — Beleidigungen/Hassrede/Belästigung = Bann ohne Vorwarnung.
2) RP ≠ Realität (Büttel verhaftet, Penner schnorrt — nicht persönlich nehmen).
3) Fair Play — keine Cheats/Dupe-Exploits; Bugs über `F8` (Finder-Ehre statt Bann).
4) Kein Spam/Werbung/Fremdlinks. 5) Hab Spaß & hilf Neuen (Revive, Weg erklären).
EN: Respect First · IC ≠ OOC ({arrest/hustle/ambush stays in-game}) · Fair Play (report via `F8`) ·
No Spam/Scam Links · Revive & Thrive. Checkbox Pflicht, `rulesVersion=1`.

## Anhang F — Balance-Startwerte (Seed für E16) + Deploy/Playtest (E22)

```json
{"schemaVersion":1,
 "combatTargets":{"normalMobTtkSeconds":5,"eliteMobTtkSeconds":18,"dungeonBossTtkSeconds":75,"raid16BossTtkSeconds":300},
 "multipliers":{"dropRateScale":1.0,"goldRateScale":1.0,"xpRateScale":1.0,"bossHpScale":1.0,"vendorTaxRate":0.05,"ahFeeRate":0.08},
 "dropWeights":{"common":0.58,"magic":0.27,"rare":0.11,"set":0.03,"unique":0.01},
 "economySinksPerHour":{"respecCostGold":150,"guildCreateGold":1000,"plotRentWeeklyGold":500,"rerollAffixBaseGold":120}}
```

Deploy (1 Server, kein K8s): Hetzner CX22/32 Ubuntu 24.04, Caddyfile
`aureliafrontier.de { encode zstd gzip; reverse_proxy 127.0.0.1:3000 }` (HTTPS+WS automatisch),
`.env` (`NODE_ENV=production`, `PORT=3000`, `DATA_DIR=/var/lib/aurelia-frontier/data`, `SESSION_SECRET` 64-Z.,
`DISCORD_*`, `DISCORD_BUG/NEWS_WEBHOOK_URL`, `TRUST_PROXY=true` — nie in Git), Cron `0 4 * * * npm run backup:data` (E22).
Playtest-Freitag (60 Min, 4–8 Spieler): 0–10 Onboarding (CoC+Charakter, kein „local freeplayer"),
10–25 See/Schwimmen/Klettern/Gleiter, 25–45 Koop-Dungeon (`windmill_crypt`, ReturnAnchor-Check),
45–55 Hub-RP (Puppen/Würfeln/AH/Büttel-Penner), 55–60 GM-Finale `evt_bloodmoon_siege` (E14).
Landing-Meta: `<title>`/Description/`og:*`/`twitter:card` aus Content-Pack §4 in `client/index.html` (E19/E22).

---

## 5. Ausführungsreihenfolge & Fallen

1. **E1 zuerst** (Fundament, Anti-Cheat-Bug `MovementRuntime.ts:244`, toter Rate-Limiter, Profil-SSOT).
   Jede spätere Epoche, die „server-validiert" sagt, steht sonst auf Sand.
2. Dann E2 → E3 → E4 strikt (Environment → Ökonomie → Bewegung). E5/E6 brauchen E3 (Bank/Escrow-Muster),
   E7/E8 sind eigenständig klein, E9 braucht Raid-Basis (da), E10 vor E14 (Rollen/Audit),
   E11 braucht E1-Anti-Cheat-Korridor, E12 braucht E3-Trade/AH-Erhalt, E13 braucht E9/E6/E4/E5-Meilensteine,
   E16-Ledger erst, wenn E3/E5/E13 Transfers existieren (sonst Ledger ins Leere bauen — Doctrine-Falle),
   E17-Flags erst, wenn schaltbare Features da sind. E23 (Editor) nach E2, E24 (Cartridge) **nach** Launch-Gate E22
   (invasiver Umbau, Ratchet beachten), E25 jederzeit klein nach E19 (i18n).
3. **Doctrine-Fallen pro Epoche mitdenken:** konstruiert≠verdrahtet≠getickt (E3 Nodes!, E5 Engines!),
   Flag gehört jedem Leser (E1/E17), `else`-Black-Hole (E9-Warnung!), zwei Owner einer Mappung (E20-Tomes),
   gespeichert-aber-nie-gelesen (E2 `time-of-day`, E1 Prosperity-/Limiter-Code), Tick≠Render (E8/E14 Scheduler),
   50/50-Decke der Leakage-Ratchet (E24).
4. Jede Epoche endet mit: Tests grün + Evidence im Commit-Text (Befehl + Ergebnis), kein „vermutlich fertig".

**Nächster Schritt:** E1-Umsetzung (siehe §4 E1) — Start erst auf explizites „Go"/„AUTO-RUN"
gemäß Sprint-Protokoll. E0 selbst ändert keinen Code (nur dieses Dokument).
