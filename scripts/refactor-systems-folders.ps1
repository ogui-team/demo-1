param([Parameter(Mandatory=$true)][string]$Batch)

$ErrorActionPreference = 'Stop'
$root = 'client/src/2-systems/gameplay/systems'

# full mapping: filename -> target subfolder
$map = @{
  # ai
  'EnemyAI'='ai'; 'EnemyAIExpansion'='ai'; 'AIBehaviorSystem'='ai'; 'PathfindingSystem'='ai';
  # audio
  'AudioEngine'='audio'; 'AudioSystem'='audio'; 'GameAudioManager'='audio';
  # assets
  'AssetLoader'='assets'; 'AssetRegistry'='assets'; 'ResourceManager'='assets'; 'MaterialManager'='assets';
  # combat
  'WeaponSystem'='combat'; 'WeaponContracts'='combat'; 'DamageNumberUISystem'='combat';
  # interaction
  'InteractionManager'='interaction'; 'InteractionRuntime'='interaction'; 'InteractionContracts'='interaction';
  'HighlightSystem'='interaction'; 'RaycastInteraction'='interaction'; 'ProximityInteraction'='interaction';
  'PhysGunSystem'='interaction'; 'PickupSystem'='interaction';
  # inventory
  'InventorySystem'='inventory'; 'InventoryGridManager'='inventory'; 'InventoryDropManager'='inventory';
  'InventoryDropContract'='inventory'; 'ToolbarSystem'='inventory';
  # physics
  'PhysicsSystem'='physics'; 'RapierPhysicsKernel'='physics'; 'SpatialGridSystem'='physics'; 'SpatialPartitionSystem'='physics';
  # rendering
  'PS1ShaderSystem'='rendering'; 'VisualStyle'='rendering'; 'LightingSystem'='rendering';
  'CullingSystem'='rendering'; 'VisibilitySystem'='rendering'; 'VFXMaker'='rendering'; 'VFXSystem'='rendering';
  # spawning
  'SpawnSystem'='spawning'; 'HordeSystem'='spawning'; 'DummyEnemySystem'='spawning';
  'BinaryEntityTemplate'='spawning'; 'PrefabSystem'='spawning'; 'ProceduralLevel'='spawning';
  # world
  'AdaptiveRuntimeLayer'='world'; 'SimulationActivationSystem'='world'; 'RuntimeLifecycle'='world'
}

$batches = @{
  '1' = @('AssetLoader','AssetRegistry','ResourceManager','MaterialManager','AudioEngine','AudioSystem','GameAudioManager','PhysicsSystem','RapierPhysicsKernel','SpatialGridSystem','SpatialPartitionSystem')
  '2' = @('EnemyAI','EnemyAIExpansion','AIBehaviorSystem','PathfindingSystem','SpawnSystem','HordeSystem','DummyEnemySystem','BinaryEntityTemplate','PrefabSystem','ProceduralLevel','AdaptiveRuntimeLayer','SimulationActivationSystem','RuntimeLifecycle')
  '3' = @('InteractionManager','InteractionRuntime','InteractionContracts','HighlightSystem','RaycastInteraction','ProximityInteraction','PhysGunSystem','PickupSystem','InventorySystem','InventoryGridManager','InventoryDropManager','InventoryDropContract','ToolbarSystem','WeaponSystem','WeaponContracts','DamageNumberUISystem')
  '4' = @('PS1ShaderSystem','VisualStyle','LightingSystem','CullingSystem','VisibilitySystem','VFXMaker','VFXSystem')
}

$files = $batches[$Batch]
if (-not $files) { throw "unknown batch $Batch" }

# --- Step 1: ensure dirs + git mv ---
foreach ($f in $files) {
  $sub = $map[$f]
  $dir = Join-Path $root $sub
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $src = Join-Path $root "$f.ts"
  if (Test-Path $src) {
    git mv $src (Join-Path $dir "$f.ts")
    Write-Output "moved $f -> $sub"
  } else {
    Write-Output "SKIP (not found): $src"
  }
}

# --- Step 2: rewrite external path-based imports everywhere ---
$searchDirs = @('client/src', 'test')
foreach ($f in $files) {
  $sub = $map[$f]
  $old = "gameplay/systems/$f"
  $new = "gameplay/systems/$sub/$f"
  foreach ($d in $searchDirs) {
    Get-ChildItem -Path $d -Recurse -Filter *.ts -File | ForEach-Object {
      $c = Get-Content $_.FullName -Raw
      if ($c.Contains($old)) {
        $c = $c.Replace($old, $new)
        Set-Content -Path $_.FullName -Value $c -NoNewline
      }
    }
  }
}
Write-Output "external imports rewritten"

# --- Step 3: fix relative imports INSIDE all moved files (idempotent) ---
$movedSoFar = @()
foreach ($b in $batches.Keys | Sort-Object) { $movedSoFar += $batches[$b] }

foreach ($f in $movedSoFar) {
  $path = Join-Path $root "$($map[$f])/$f.ts"
  if (-not (Test-Path $path)) { continue }
  $c = Get-Content $path -Raw
  $orig = $c

  # './X' or '../X' where X is another mapped system file -> absolute alias path
  foreach ($k in $map.Keys) {
    foreach ($pfx in @('./', '../')) {
      $spec = "$pfx$k'"
      if ($c.Contains($spec)) {
        $alias = '@engine/2-systems/gameplay/systems/' + $map[$k] + '/' + $k + "'"
        $c = $c.Replace($spec, $alias)
      }
      $specD = "$pfx$k" + '"'
      if ($c.Contains($specD)) {
        $aliasD = '@engine/2-systems/gameplay/systems/' + $map[$k] + '/' + $k + '"'
        $c = $c.Replace($specD, $aliasD)
      }
    }
  }
  # './gas/...' and '../components/...' and './components/...'
  $gasAlias = "'@engine/2-systems/gameplay/systems/gas/"
  $compAlias = "'@engine/2-systems/gameplay/systems/components/"
  $d2Alias = "'@engine/2-systems/gameplay/systems/2d/"
  $c = [regex]::Replace($c, "['`"]\./gas/", $gasAlias)
  $c = [regex]::Replace($c, "['`"]\.\./components/", $compAlias)
  $c = [regex]::Replace($c, "['`"]\./components/", $compAlias)
  $c = [regex]::Replace($c, "['`"]\./2d/", $d2Alias)

  if ($c -ne $orig) {
    Set-Content -Path $path -Value $c -NoNewline
    Write-Output "fixed internal imports: $f"
  }
}

# --- Step 4 (batch 4 only): rewrite barrel index.ts ---
if ($Batch -eq '4') {
  $lines = @('// Barrel file for gameplay/systems domain')
  foreach ($k in $map.Keys) {
    $lines += "export * from './$($map[$k])/$k';"
  }
  Set-Content -Path (Join-Path $root 'index.ts') -Value ($lines -join "`n") -NoNewline
  Write-Output 'barrel index.ts rewritten'
}

Write-Output "BATCH $Batch DONE"
