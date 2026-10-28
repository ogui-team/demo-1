#!/usr/bin/env bash
set -euo pipefail
npm install
npm run dev:contracts
echo "Setup complete. Run 'npm run dev' to start."