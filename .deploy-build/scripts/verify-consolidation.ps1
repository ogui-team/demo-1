#!/usr/bin/env pwsh
# Verifikations-Check für die Klassen-Konsolidierung (2026-10-01)
#
# Diese Session hatte kein funktionierendes Shell-Subsystem — nicht einmal
# `node --version` startete. NICHTS von dem hier wurde ausgeführt. Die
# Ergebnisse sind UNBEKANNT, nicht "grün".
#
# Aufruf aus dem Projektwurzelverzeichnis D:\Projekte\demo:
#   pwsh -File scripts/verify-consolidation.ps1
#
# Der Script bricht NICHT beim ersten Fehler ab, sondern sammelt alle Resultate.
# Das ist Absicht: es gab in dieser Session neun echte Compile-Fehler, die erst
# durch Subagent-Review auffielen, weil jede Einzelprüfung für sich "grün"
# aussah.

$ErrorActionPreference = 'Continue'
$results = @()

function Invoke-Check {
  param(
    [string]$Name,
    [string]$Command,
    [string[]]$Notes = @()
  )

  Write-Host ''
  Write-Host ('=' * 78)
  Write-Host "  $Name"
  Write-Host "  $Command"
  Write-Host ('=' * 78)

  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  & ([scriptblock]::Create($Command))
  $code = $LASTEXITCODE
  $sw.Stop()

  $status = if ($code -eq 0) { 'PASS' } else { "FAIL (exit $code)" }
  $script:results += [pscustomobject]@{
    Check = $Name
    Status = $status
    Seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1)
  }

  foreach ($note in $Notes) { Write-Host "  ! $note" }
  Write-Host "  -> $status  ($($sw.Elapsed.TotalSeconds)s)"
}

# ── 1. Schichtenregel ────────────────────────────────────────────────────────
Invoke-Check -Name 'Architektur / Layering' `
  -Command 'npm run validate:architecture' `
  -Notes @(
    'Prueft u.a. dass 2-systems/3-network/4-runtime keine hoeheren Layer importieren.',
    'Neu relevant: 2-systems importiert jetzt @shared/contracts fuer resolveWeaponReach.',
    'Erlaubt, aber pruefen: AureliaCharacterProfileBinding (4-runtime) importiert isRangedWeapon aus @shared/contracts.',
    'Der Server importiert FrontierContracts NICHT (das war der Punkt des Umzugs).'
  )

# ── 2. Typpruefung ───────────────────────────────────────────────────────────
Invoke-Check -Name 'Typecheck Client' -Command 'npm --prefix client run type-check'
Invoke-Check -Name 'Typecheck Server' -Command 'npm --prefix server run type-check'

# WICHTIG: test/ liegt in KEINEM tsconfig. Weder `npm run type-check` noch
# `build` pruefen eine einzige Testdatei. Unsere neuen Tests sind daher
# ungetesteter Code vom Compiler aus gesehen.
Invoke-Check -Name 'Shared Contracts bauen' -Command 'npm --prefix packages/shared-contracts run build' `
  -Notes @(
    'shared-contracts wird gebaut und der dist/ wird evtl. von client/server benutzt.',
    'archetypes.ts/dist enthaelt noch die ALTEN Ravager/Shaman/Stalker-Strings.',
    'Wenn der Server dist/ statt src/ liest, MUSS hier gebaut werden, sonst',
    'sehen Server und Client verschiedene Archetyp-Tabellen. Das waere exakt',
    'die Fehlerklasse, die wir gerade abstellen.'
  )

# ── 3. Tests ─────────────────────────────────────────────────────────────────
Invoke-Check -Name 'Unit-Tests (gameplay + server)' `
  -Command 'npx vitest run test/gameplay test/server test/client --config test/vitest.config.ts' `
  -Notes @(
    'In dieser Session wurden ~20 Testdateien geschrieben und KEINE ausgefuehrt.',
    'Besonders neu und vollstaendig ungeprueft:',
    '  FrontierSpawnLoadoutReach  (Loadout-Reichweite + Merge + Reichweiten-Aufloesung)',
    '  AuthoritativeCharacter     (Server-Autoritaet, Respawn, Cheat-Vektor)',
    '  PlayerModelSystemRemotePrune, FrontierPackAttackCycle, FrontierPackPopulationStability',
    '  EditorOverlayVisibility, AureliaZoneDoubling, AureliaZoneAttribution, DummyEnemyContactFloor',
    '  SnapshotRelevanceInclusion, ShootDamageParity, FrontierZoneArming, FrontierPackRaycastAim'
  )

# ── 4. Archetypspezifische Zusatzpruefungen ──────────────────────────────────
Invoke-Check -Name 'Health + Archetyp-Konsistenz' `
  -Command 'npx vitest run test/client/FrontierSpawnLoadoutReach.test.ts test/server/AuthoritativeCharacter.test.ts --config test/vitest.config.ts --reporter=verbose' `
  -Notes @(
    'Diese beiden decken die Konsolidierung ab. Sie sollten zuerst laufen,',
    'weil sie die teuerste Aenderung (Serverautoritaet) direkt pruefen.'
  )

# ── 5. Multiplayer-Baseline ──────────────────────────────────────────────────
Invoke-Check -Name 'MP-Scorecard (ZWEI BROWSER)' `
  -Command 'npm run scorecard:multiplayer' `
  -Notes @(
    'WICHTIG: forceFull ist bewusst NOCH auf true. Delta-Snapshots bleiben aus,',
    'bis diese Baseline gruen ist. Sonst kann ein Bruch nach dem Umschalten',
    'nicht zugeordnet werden (Spawn-Handshake ODER Delta-Bitmask).',
    'Erwartet laut Skriptkopf: server HTTP up -> server WS up -> host boots ->',
    'host creates room -> join boots -> join enters room -> remote avatar sync.',
    'Erst danach: forceFull=false, Scorecard erneut, dann Delta-Tickets.'
  )

# ── Ergebnis ─────────────────────────────────────────────────────────────────
Write-Host ''
Write-Host ('=' * 78)
Write-Host '  ZUSAMMENFASSUNG'
Write-Host ('=' * 78)
$results | Format-Table -AutoSize

$failed = $results | Where-Object { $_.Status -ne 'PASS' }
Write-Host ''
if ($failed.Count -eq 0) {
  Write-Host '  Alle Pruefungen PASS.'
} else {
  Write-Host "  $($failed.Count) Pruefung(en) fehlgeschlagen:"
  $failed | ForEach-Object { Write-Host "    - $($_.Check): $($_.Status)" }
}

Write-Host ''
Write-Host '  Erwartete Fehlerklasse, falls etwas rot ist:'
Write-Host '    * "replicatedInstance" existiert in diesem Repo NICHT. Die vermutlich'
Write-Host '      gemeinte Verdrahtung heisst anders — siehe naechste Notiz.'
Write-Host '    * Fehlende "shared-contracts/dist" ist kein Fehler, sondern ein Build-Reihenfolge-Problem.'
