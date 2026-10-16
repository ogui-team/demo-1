import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FOUNDATION_MOVED_DIR = path.resolve(__dirname, '../client/src/4-runtime/runtime/foundation');

function getAllFiles(dir, ext = '.ts') {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...getAllFiles(fullPath, ext));
    } else if (entry.isFile() && fullPath.endsWith(ext) && !fullPath.endsWith('.d.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

const files = getAllFiles(FOUNDATION_MOVED_DIR);

files.forEach((file) => {
  let content = fs.readFileSync(file, 'utf-8');
  let original = content;

  // Convert old 0-foundation relative imports
  content = content.replace(/(['"])(?:\.\.\/)+4-runtime\//g, "'@engine/4-runtime/");
  content = content.replace(/(['"])(?:\.\.\/)+2-systems\//g, "'@engine/2-systems/");
  content = content.replace(/(['"])(?:\.\.\/)+1-kernel\//g, "'@engine/1-kernel/");
  content = content.replace(/(['"])(?:\.\.\/)+0-foundation\//g, "'@engine/0-foundation/");
  content = content.replace(/(['"])(?:\.\.\/)+3-network\//g, "'@engine/3-network/");

  if (content !== original) {
    fs.writeFileSync(file, content, 'utf-8');
    console.log(`Fixed relative imports in: ${path.basename(file)}`);
  }
});
