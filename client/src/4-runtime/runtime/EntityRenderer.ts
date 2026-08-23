export class EntityRenderer {
  constructor(private entityManager: EntityManager) {}

  createDummyPrefabObject(prefabId: string, position: Vector3): Mesh {
    // Create base mesh
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const mesh = new THREE.Mesh(geometry, material);

    // Position and add to scene
    mesh.position.set(position.x, position.y, position.z);
    this.entityManager.addEntity(mesh);

    return mesh;
  }

  applyPrefabComponents(entity: Entity, prefabData: PrefabData) {
    // Add debug logging to verify material application
    console.log(`[EntityRenderer] Applying materials to entity ${entity.id}`);
    if (prefabData.material) {
      console.log(`[EntityRenderer] Material found: ${prefabData.material}`);
      entity.material = prefabData.material;
    } else {
      console.error(`[EntityRenderer] No material in prefab data for entity ${entity.id}`);
    }
    // Add other components...
  }
}