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
let totalReplacements = 0;

sysFiles.forEach((file) => {
  let content = fs.readFileSync(file, 'utf-8');
  let original = content;

  // 2D imports
  content = content.replace(/(['"])(?:\.\.\/)+4-runtime\/ui\/2d\/TwoDTypes\1/g, "'@engine/2-systems/render/2d/TwoDTypes'");
  content = content.replace(/(['"])(?:\.\.\/)+4-runtime\/ui\/2d\/SpriteBatch2D\1/g, "'@engine/2-systems/render/2d/SpriteBatch2D'");
  content = content.replace(/['"]@engine\/4-runtime\/ui\/2d\/TwoDTypes['"]/g, "'@engine/2-systems/render/2d/TwoDTypes'");
  content = content.replace(/['"]@engine\/4-runtime\/ui\/2d\/SpriteBatch2D['"]/g, "'@engine/2-systems/render/2d/SpriteBatch2D'");

  // UI Theme / Texture / Atlas imports
  content = content.replace(/(['"])(?:\.\.\/)+4-runtime\/ui\/OGUITheme\1/g, "'@engine/2-systems/render/ui/OGUITheme'");
  content = content.replace(/(['"])(?:\.\.\/)+4-runtime\/ui\/GeneratedItemTextures\1/g, "'@engine/2-systems/render/ui/GeneratedItemTextures'");
  content = content.replace(/(['"])(?:\.\.\/)+4-runtime\/ui\/ItemIconAtlas\1/g, "'@engine/2-systems/render/ui/ItemIconAtlas'");

  // Round Manager
  content = content.replace(/(['"])(?:\.\.\/)+4-runtime\/gameplay\/modes\/DriftBombRoundManager\1/g, "'@engine/2-systems/gameplay/modes/DriftBombRoundManager'");

  if (content !== original) {
    fs.writeFileSync(file, content, 'utf-8');
    totalReplacements++;
    console.log(`Updated imports in: ${path.relative(CLIENT_SRC, file)}`);
  }
});

console.log(`\nDone updating ${totalReplacements} files.`);
