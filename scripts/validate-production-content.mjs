#!/usr/bin/env node
// validate-production-content.mjs
import fs from 'node:fs';
import path from 'node:path';
const ROOT = process.cwd();
const news = path.join(ROOT, 'server', 'data', 'news.json');
if (!fs.existsSync(news)) { console.error('[validate-production-content] missing news.json'); process.exit(1); }
console.log('[validate-production-content] OK');
