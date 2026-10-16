$errs = $null
$tokens = $null
$p = (Resolve-Path 'scripts\refactor-systems-folders.ps1').Path
$null = [System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$tokens, [ref]$errs)
foreach ($e in $errs) {
  Write-Host ("Line " + $e.Extent.StartLineNumber + ": " + $e.Message)
}
if (-not $errs) { Write-Host 'NO PARSE ERRORS' }
