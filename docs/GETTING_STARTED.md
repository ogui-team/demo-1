# Getting Started

## Prerequisites

- Node.js 20.x
- npm (workspaces enabled)

## First-time setup

Windows (PowerShell):

```powershell
.\scripts\setup.ps1
```

macOS/Linux (bash):

```bash
./scripts/setup.sh
```

## Running

```bash
npm run dev          # contracts + server + client
npm run dev:client   # contracts + client only
npm run dev:both     # server + client (no contract rebuild)
```

## Validation

```bash
npm run type-check
npm run validate:architecture
npm run validate:authority
```

## Tests

```bash
npx vitest run --config test/vitest.config.ts
```
