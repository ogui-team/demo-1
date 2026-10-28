#!/usr/bin/env node
// benchmark-runtime-scale.mjs
// Reports scale-related test presence.
import fs from 'node:fs';
import path from 'node:path';
const ROOT = process.cwd();
const f = path.join(ROOT, 'test', 'client', 'runtime', 'ScaleValidation.test.ts');
if (!fs.existsSync(f)) { console.error('[benchmark-runtime-scale] missing ScaleValidation.test.ts'); process.exit(1); }
console.log('[benchmark-runtime-scale] OK');
