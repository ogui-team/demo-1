import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_SRC = path.resolve(__dirname, '../client/src');

const targetFiles = [
  '2-systems/gameplay/game/GameLaunchCoordinator.ts',
  '2-systems/gameplay/game/ScriptedLevelSystem.ts',
  '2-systems/gameplay/game/ViewModelSystem.ts',
  '2-systems/gameplay/game/WorldObjectAuthorityService.ts',
  '2-systems/gameplay/GameEngine.ts',
  '2-systems/gameplay/modes/DriftBombMode.ts',
  '2-systems/gameplay/systems/gas/AbilitySystem.ts',
  '2-systems/gameplay/systems/inventory/InventorySystem.ts',
  '2-systems/gameplay/systems/spawning/DummyEnemySystem.ts',
  '2-systems/gameplay/systems/spawning/HordeSystem.ts',
  '2-systems/gameplay/systems/world/RuntimeLifecycle.ts',
  '2-systems/render/EntityRenderer.ts',
];

targetFiles.forEach((relPath) => {
  const fullPath = path.join(CLIENT_SRC, relPath);
  if (!fs.existsSync(fullPath)) return;
  let content = fs.readFileSync(fullPath, 'utf-8');

  content = content.replace(/import \* as Engine from ['"]@engine\/4-runtime\/runtime\/foundation\/Engine['"];?/g, 'type Engine = any;');
  content = content.replace(/import { StateManager } from ['"]@engine\/4-runtime\/runtime\/foundation\/state\/StateManager['"];?/g, 'type StateManager = any;');

  fs.writeFileSync(fullPath, content, 'utf-8');
  console.log(`Cleaned Engine import in: ${relPath}`);
});
