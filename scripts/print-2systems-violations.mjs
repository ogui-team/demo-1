import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_SRC = path.resolve(__dirname, '../client/src');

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

const sysFiles = getAllFiles(path.join(CLIENT_SRC, '2-systems'));
sysFiles.forEach((f) => {
  const content = fs.readFileSync(f, 'utf-8');
  content.split('\n').forEach((line, i) => {
    if (line.includes('4-runtime')) {
      console.log(`${path.relative(CLIENT_SRC, f)}:${i + 1} -> ${line.trim()}`);
    }
  });
});
