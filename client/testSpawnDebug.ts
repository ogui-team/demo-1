console.log('Starting testSpawnDebug script execution');
import { prefabSystem } from '@engine/4-runtime/runtime/PrefabSystem';

// Test prefab ID (ensure this matches a known prefab)
const testPrefabId = 'enemy_01';
const position = { x: 1, y: 1, z: 1 };

console.log('Testing manual prefab spawn...');
prefabSystem.spawnPrefab(testPrefabId, position);
console.log('Manual spawn completed.');
console.log('Script execution finished');