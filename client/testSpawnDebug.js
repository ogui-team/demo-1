"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
var PrefabSystem_1 = require("../runtime/PrefabSystem");
// Test prefab ID (ensure this matches a known prefab)
var testPrefabId = 'enemy_01';
var position = { x: 1, y: 1, z: 1 };
console.log('Testing manual prefab spawn...');
PrefabSystem_1.prefabSystem.spawnPrefab(testPrefabId, position);
console.log('Manual spawn completed.');
