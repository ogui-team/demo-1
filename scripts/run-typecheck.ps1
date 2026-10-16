Set-Location C:\Projekte\demo\client
$out = & npx tsc --noEmit -p tsconfig.json 2>&1
$code = $LASTEXITCODE
Set-Location C:\Projekte\demo
$out | Out-File -FilePath tmp-tsc-sprint1.txt -Encoding utf8
Write-Host ("TSC_EXIT=" + $code)
Write-Host ("ERROR_LINES=" + ($out | Measure-Object -Line).Lines)
