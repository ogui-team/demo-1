import * as THREE from 'three';

/**
 * Scene module
 * Handles scene initialization and management
 */

let scene: THREE.Scene | null = null;

export function initScene(): THREE.Scene {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x909090);
  return scene;
}

export function getScene(): THREE.Scene | null {
  return scene;
}

function cloneSceneObject(object: THREE.Object3D): THREE.Object3D {
  const clone = object.clone(true);
  clone.traverse((child) => {
    // Clone materials so they are NOT shared by reference with the live scene.
    // Without this, play-time material mutations (hit flash, damage, painted
    // textures) leak into the snapshot and survive into the restored editor
    // world, resetting authored textures/materials after every play session.
    if (child instanceof THREE.Mesh) {
      // Geometry too (E5 follow-up): `Object3D.clone(true)` shares
      // BufferGeometry, so disposing a play world's meshes deallocated the
      // geometry the editor buffer still referenced (the missing-ground
      // bug WorldBuildService worked around). A cloned geometry owns its
      // attribute arrays; disposing it cannot touch the snapshot's.
      // InstancedMesh geometry is the shared unit primitive (tiny), and
      // SkinnedMesh geometry clones cleanly. Sprites are NOT Meshes and
      // keep three's module-shared quad — never clone/dispose that.
      if (child.geometry) {
        child.geometry = child.geometry.clone();
      }
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      const clonedMaterials = materials.map((m) => (m ? m.clone() : m));
      if (Array.isArray(child.material)) {
        (child.material as THREE.Material[]) = clonedMaterials;
      } else {
        child.material = clonedMaterials[0];
      }
    }
    // Custom culling registrations point at the original objects, not clones.
    // Never persist a frame's visibility result into the next play/editor world.
    if (typeof child.userData.cullingRegistrationId === 'string') {
      delete child.userData.cullingRegistrationId;
      // Restore from the HIDE FLAGS, not to unconditionally visible: a mesh the
      // editor hid (`editorHidden`) or the world force-hid must survive the
      // snapshot/clone round trip. The frame's culling verdict is what must not
      // persist — and `forceHidden !== true && editorHidden !== true` is that
      // verdict's input, not its output.
      child.visible = child.userData.forceHidden !== true
        && child.userData.editorHidden !== true;
      child.frustumCulled = true;
    }
  });
  return clone;
}

export function snapshotSceneRoot(filter?: (object: THREE.Object3D) => boolean): THREE.Group | null {
  if (!scene) return null;

  const root = new THREE.Group();
  root.name = scene.name || 'engine-scene-root';

  for (const child of scene.children) {
    if (filter && !filter(child)) {
      continue;
    }
    root.add(cloneSceneObject(child));
  }

  return root;
}

export function replaceSceneRoot(root: THREE.Object3D): void {
  if (!scene) return;
  while (scene.children.length > 0) {
    scene.remove(scene.children[0]);
  }
  for (const child of [...root.children]) {
    scene.add(cloneSceneObject(child));
  }
}

export function addToScene(object: THREE.Object3D): void {
  if (!scene) return;
  scene.add(object);
}

export function removeFromScene(object: THREE.Object3D): void {
  if (!scene) return;
  scene.remove(object);
}

export function clearScene(): void {
  if (!scene) return;
  while (scene.children.length > 0) {
    scene.remove(scene.children[0]);
  }
}
