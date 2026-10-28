# First-time setup (Windows PowerShell)
$ErrorActionPreference = "Stop"
npm install
npm run dev:contracts
Write-Host "Setup complete. Run 'npm run dev' to start."