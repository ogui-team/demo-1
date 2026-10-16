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

  // EntityRenderer
  content = content.replace(/(['"])(?:\.\.\/)+1-kernel\/core\/EntityRenderer\1/g, "'@engine/2-systems/render/EntityRenderer'");
  content = content.replace(/['"]@engine\/1-kernel\/core\/EntityRenderer['"]/g, "'@engine/2-systems/render/EntityRenderer'");

  // OGUITheme
  content = content.replace(/['"]\.\.\/\.\.\/ui\/OGUITheme['"]/g, "'@engine/2-systems/render/ui/OGUITheme'");
  content = content.replace(/['"]\.\.\/ui\/OGUITheme['"]/g, "'@engine/2-systems/render/ui/OGUITheme'");

  if (content !== original) {
    fs.writeFileSync(file, content, 'utf-8');
    updatedCount++;
    console.log(`Updated: ${path.relative(CLIENT_SRC, file)}`);
  }
});

console.log(`Updated ${updatedCount} files.`);
