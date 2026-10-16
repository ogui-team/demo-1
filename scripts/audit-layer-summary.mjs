import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const CLIENT_SRC = path.join(ROOT_DIR, 'client', 'src');

const LAYER_ORDER = {
  '0-foundation': 0,
  '1-kernel': 1,
  '2-systems': 2,
  '3-network': 3,
  '4-runtime': 4,
};

function getLayerOfPath(filePath) {
  const rel = path.relative(CLIENT_SRC, filePath);
  const firstDir = rel.split(path.sep)[0];
  if (firstDir in LAYER_ORDER) return firstDir;
  return null;
}

function getAllFiles(dir, ext = '.ts') {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', 'archive', '__tests__'].includes(entry.name)) continue;
      files.push(...getAllFiles(fullPath, ext));
    } else if (entry.isFile() && fullPath.endsWith(ext) && !fullPath.endsWith('.d.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

const violations = [];
const clientFiles = getAllFiles(CLIENT_SRC);

clientFiles.forEach((filePath) => {
  const currentLayer = getLayerOfPath(filePath);
  if (!currentLayer) return;
  const currentLevel = LAYER_ORDER[currentLayer];
  const content = fs.readFileSync(filePath, 'utf-8');
  content.split('\n').forEach((line, i) => {
    const m = line.match(/import\s+.*?from\s+['"]([^'"]+)['"]/);
    if (!m) return;
    const imp = m[1];
    let targetLayer = null;
    if (imp.startsWith('@engine/')) {
      const parts = imp.replace('@engine/', '').split('/');
      if (parts[0] in LAYER_ORDER) targetLayer = parts[0];
    } else if (imp.startsWith('.')) {
      const absImport = path.resolve(path.dirname(filePath), imp);
      targetLayer = getLayerOfPath(absImport);
    }
    if (targetLayer && currentLevel < LAYER_ORDER[targetLayer]) {
      violations.push({
        file: path.relative(CLIENT_SRC, filePath),
        currentLayer,
        targetLayer,
        imp,
        line: i + 1,
      });
    }
  });
});

const summary = {};
violations.forEach((v) => {
  const key = `${v.currentLayer} -> ${v.targetLayer}`;
  summary[key] = (summary[key] || 0) + 1;
});

console.log('--- SUMMARY OF UPWARD LAYER VIOLATIONS ---');
console.table(summary);

console.log('\n--- DETAILED FILES PER VIOLATION PAIR ---');
const pairFiles = {};
violations.forEach((v) => {
  const key = `${v.currentLayer} -> ${v.targetLayer}`;
  pairFiles[key] = pairFiles[key] || new Set();
  pairFiles[key].add(v.file);
});

Object.entries(pairFiles).forEach(([pair, files]) => {
  console.log(`\n📌 ${pair} (${files.size} files):`);
  Array.from(files).forEach((f) => console.log(`   - ${f}`));
});
