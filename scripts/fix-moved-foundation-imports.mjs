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
let updatedCount = 0;

clientFiles.forEach((file) => {
  let content = fs.readFileSync(file, 'utf-8');
  let original = content;

  // Engine imports
  content = content.replace(/['"]@engine\/0-foundation\/foundation\/Engine['"]/g, "'@engine/4-runtime/runtime/foundation/Engine'");
  content = content.replace(/(['"])(?:\.\.\/)+0-foundation\/foundation\/Engine\1/g, "'@engine/4-runtime/runtime/foundation/Engine'");
  content = content.replace(/(['"])(?:\.\.\/)+foundation\/Engine\1/g, "'@engine/4-runtime/runtime/foundation/Engine'");

  // StateManager imports
  content = content.replace(/['"]@engine\/0-foundation\/foundation\/state\/StateManager['"]/g, "'@engine/4-runtime/runtime/foundation/state/StateManager'");
  content = content.replace(/(['"])(?:\.\.\/)+0-foundation\/foundation\/state\/StateManager\1/g, "'@engine/4-runtime/runtime/foundation/state/StateManager'");
  content = content.replace(/(['"])(?:\.\.\/)+state\/StateManager\1/g, "'@engine/4-runtime/runtime/foundation/state/StateManager'");

  // PlayController imports
  content = content.replace(/['"]@engine\/0-foundation\/foundation\/PlayController['"]/g, "'@engine/4-runtime/runtime/foundation/PlayController'");
  content = content.replace(/(['"])(?:\.\.\/)+0-foundation\/foundation\/PlayController\1/g, "'@engine/4-runtime/runtime/foundation/PlayController'");

  // OGUITheme imports
  content = content.replace(/['"]\.\/OGUITheme['"]/g, "'@engine/2-systems/render/ui/OGUITheme'");
  content = content.replace(/['"]\.\.\/ui\/OGUITheme['"]/g, "'@engine/2-systems/render/ui/OGUITheme'");
  content = content.replace(/(['"])(?:\.\.\/)+4-runtime\/ui\/OGUITheme\1/g, "'@engine/2-systems/render/ui/OGUITheme'");

  if (content !== original) {
    fs.writeFileSync(file, content, 'utf-8');
    updatedCount++;
    console.log(`Updated imports in: ${path.relative(CLIENT_SRC, file)}`);
  }
});

console.log(`\nUpdated ${updatedCount} files.`);
