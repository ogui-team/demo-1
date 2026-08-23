console.log('Starting manual prefab spawn test...');
import { prefabSystem } from '../runtime/PrefabSystem';

// Test prefab ID (ensure this matches a known prefab)
const testPrefabId = 'enemy_01';
const position = { x: 1, y: 1, z: 1 };

console.log('Testing manual prefab spawn...');
prefabSystem.spawnPrefab(testPrefabId, position);
console.log('Manual spawn completed.');
console.log('Manual spawn test finished.');