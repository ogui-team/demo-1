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

const clientFiles = getAllFiles(CLIENT_SRC);
let count = 0;

clientFiles.forEach((file) => {
  let content = fs.readFileSync(file, 'utf-8');
  let original = content;

  content = content.replace(/(['"])(?:\.\.\/)+0-foundation\/foundation\/state\/hydrateStateManager\1/g, "'@engine/4-runtime/runtime/foundation/state/hydrateStateManager'");
  content = content.replace(/['"]@engine\/0-foundation\/foundation\/state\/hydrateStateManager['"]/g, "'@engine/4-runtime/runtime/foundation/state/hydrateStateManager'");

  content = content.replace(/(['"])(?:\.\.\/)+0-foundation\/foundation\/PlayController\1/g, "'@engine/4-runtime/runtime/foundation/PlayController'");
  content = content.replace(/['"]@engine\/0-foundation\/foundation\/PlayController['"]/g, "'@engine/4-runtime/runtime/foundation/PlayController'");

  if (content !== original) {
    fs.writeFileSync(file, content, 'utf-8');
    count++;
    console.log(`Fixed: ${path.relative(CLIENT_SRC, file)}`);
  }
});

console.log(`Updated ${count} files.`);
