import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { Entity } from '@engine/1-kernel/core/Entity';
import { initScene, snapshotSceneRoot } from '@engine/2-systems/render/Scene';
import { snapshotAuthoredSceneRoot } from '@engine/4-runtime/runtime/snapshotAuthoredSceneRoot';

// Exercise the actual scene implementation delegated to by snapshotEngineSceneRoot,
// not a recursively-filtering mock that would conceal its top-level-only contract.
describe('snapshotAuthoredSceneRoot', () => {
  let scene: THREE.Scene;
  let owners: Map<string, Entity>;

  function owner(id: string, type: string, components: Record<string, Record<string, unknown>> = {}): Entity {
    const entity = new Entity(id, type);
    for (const [name, data] of Object.entries(components)) entity.addComponent({ name, data });
    owners.set(id, entity);
    return entity;
  }

  function rendererObject(id: string, type: string): THREE.Group {
    const root = new THREE.Group();
    root.name = `entity_${id}`;
    root.userData = { entityId: id, entityType: type };
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    mesh.name = `${id}-geometry`;
    mesh.userData = { ...root.userData };
    root.add(mesh);
    return root;
  }

  const capture = () => snapshotAuthoredSceneRoot(snapshotSceneRoot, (id) => owners.get(id));

  beforeEach(() => {
    scene = initScene();
    owners = new Map();
  });

  it('documents that the engine predicate does not inspect nested children', () => {
    const container = new THREE.Group();
    const marker = rendererObject('legacy', 'EditorPlayerMarker');
    container.add(marker);
    scene.add(container);
    const predicate = vi.fn((object: THREE.Object3D) => object !== marker);
    const raw = snapshotSceneRoot(predicate)!;
    expect(predicate).toHaveBeenCalledTimes(1);
    expect(predicate).toHaveBeenCalledWith(container);
    expect(raw.getObjectByName(marker.name)).toBeDefined();
    expect(capture()!.getObjectByName(marker.name)).toBeUndefined();
    expect(marker.parent).toBe(container);
  });

  it('preserves authored spawn points, multipart geometry and player-like names', () => {
    const definitions = [
      owner('spawn', 'PlayerSpawnPoint', { prefab: { id: 'player_spawn_point', tags: ['player'], metadata: { gameplay: { markerType: 'player_spawn' } } } }),
      owner('prefab-spawn', 'Prefab_PlayerSpawnPoint'),
      owner('world-player-statue', 'WorldGeometry'),
      owner('runtime-world', 'WorldGeometry', { prefab: { tags: ['runtime'] } }),
    ];
    const container = new THREE.Group();
    container.name = 'authored-world';
    for (const entity of definitions) container.add(rendererObject(entity.id, entity.type));
    const authoredNames = ['player_spawn_point', 'localplayer-statue', 'EditorPlayerMarkerDecoration', 'entity_localplayer-unknown', 'PlayerAvatar'];
    for (const name of authoredNames) {
      const geometry = new THREE.Group();
      geometry.name = name;
      container.add(geometry);
    }
    // A network ID alone does not establish PlayerModelSystem ownership.
    container.userData.playerId = 'authored-reference';
    scene.add(container);
    const snapshot = capture()!;
    for (const entity of definitions) {
      const copy = snapshot.getObjectByName(`entity_${entity.id}`)!;
      expect(copy.children).toHaveLength(1);
      expect(copy.children[0].userData.entityId).toBe(entity.id);
    }
    for (const name of authoredNames) expect(snapshot.getObjectByName(name)).toBeDefined();
    expect(snapshot.children[0]).not.toBe(container);
    expect(container.children).toHaveLength(definitions.length + authoredNames.length);
  });

  it.each(['LocalPlayer', 'RemotePlayer', 'Player', 'EditorPlayerMarker'])('excludes live %s roots at any depth', (type) => {
    owner('pawn', type);
    const pawn = rendererObject('pawn', 'Capsule'); // Live owner, not stale visual type.
    const nested = new THREE.Group();
    nested.name = 'authored-container';
    nested.add(pawn);
    scene.add(rendererObject('pawn', 'Capsule'), nested);
    const snapshot = capture()!;
    expect(snapshot.children).toHaveLength(1);
    expect(snapshot.getObjectByName('authored-container')!.children).toHaveLength(0);
    expect(snapshot.getObjectByName('entity_pawn')).toBeUndefined();
    expect(pawn.parent).toBe(nested);
  });

  it.each(['localPlayer', 'remotePlayer', 'dodPlayerAvatar', 'editorPlayerMarker'])('excludes live %s component owners even with authored-looking types', (component) => {
    owner('tagged', 'PlayerSpawnPoint', { [component]: {}, editorPlacement: { serialize: true } });
    scene.add(rendererObject('tagged', 'PlayerSpawnPoint'));
    expect(capture()!.children).toHaveLength(0);
  });

  it('uses combined runtime/player prefab tags and the renderer root ID fallback', () => {
    owner('opaque-id', 'Capsule', { prefab: { tags: ['RUNTIME', 'Player', 42] } });
    const pawn = new THREE.Group();
    pawn.name = 'entity_opaque-id';
    scene.add(pawn);
    expect(capture()!.children).toHaveLength(0);
  });

  it('prefers a live authored owner over stale visual types and legacy names', () => {
    owner('spawn', 'PlayerSpawnPoint');
    const spawn = rendererObject('spawn', 'LocalPlayer');
    spawn.name = 'EditorPlayerMarker';
    scene.add(spawn);
    expect(capture()!.getObjectByName('EditorPlayerMarker')!.children).toHaveLength(1);
  });

  it('removes identifiable orphan renderer roots and the exact legacy marker name', () => {
    for (const type of ['LocalPlayer', 'RemotePlayer', 'Player', 'EditorPlayerMarker']) {
      scene.add(rendererObject(`orphan-${type}`, type));
    }
    const marker = new THREE.Group();
    marker.name = 'EditorPlayerMarker';
    scene.add(marker);
    const spawn = rendererObject('orphan-spawn', 'PlayerSpawnPoint');
    scene.add(spawn);
    const snapshot = capture()!;
    expect(snapshot.children.map((child) => child.name)).toEqual([spawn.name]);
    expect(scene.children).toHaveLength(6);
  });

  it.each(['isPlayerModel', 'isLocalPlayerAvatar'])('removes orphan PlayerModelSystem %s groups with network IDs', (flag) => {
    const container = new THREE.Group();
    const avatar = new THREE.Group();
    avatar.userData = { playerId: 'network-id-not-ecs-id', [flag]: true };
    avatar.add(new THREE.Mesh());
    container.add(avatar);
    scene.add(container);
    expect(capture()!.children[0].children).toHaveLength(0);
    expect(avatar.parent).toBe(container);
    expect(avatar.children).toHaveLength(1);
  });

  it('keeps geometry siblings, transforms and shared resources intact when pruning consecutive nested transients', () => {
    const container = new THREE.Group();
    container.position.set(1, 2, 3);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    mesh.name = 'player-statue';
    const disposeGeometry = vi.spyOn(mesh.geometry, 'dispose');
    const disposeMaterial = vi.spyOn(mesh.material, 'dispose');
    container.add(rendererObject('a', 'EditorPlayerMarker'), rendererObject('b', 'LocalPlayer'), mesh);
    scene.add(container);
    const snapshot = capture()!;
    const copy = snapshot.children[0];
    expect(copy.position.toArray()).toEqual([1, 2, 3]);
    expect(copy.children.map((child) => child.name)).toEqual(['player-statue']);
    expect(copy.children[0].parent).toBe(copy);
    // Geometry is CLONED per snapshot (E5 follow-up): disposing the copy's
    // geometry can no longer deallocate the live mesh's. Same vertex data,
    // different object — identity was the old sharing contract.
    const copyGeometry = (copy.children[0] as THREE.Mesh).geometry;
    expect(copyGeometry).not.toBe(mesh.geometry);
    expect(copyGeometry.attributes.position.array).toEqual(mesh.geometry.attributes.position.array);
    expect(container.children).toHaveLength(3);
    expect(mesh.parent).toBe(container);
    expect(disposeGeometry).not.toHaveBeenCalled();
    expect(disposeMaterial).not.toHaveBeenCalled();
  });

  it('retains top-level overlay exclusions and prunes explicitly marked nested overlays', () => {
    for (const name of ['gizmo-axis', 'selection-outline']) {
      const overlay = new THREE.Group();
      overlay.name = name;
      scene.add(overlay);
    }
    const container = new THREE.Group();
    for (const flag of ['isGizmo', 'isSelectionOutline', 'editorTransient']) {
      const overlay = new THREE.Group();
      overlay.userData[flag] = true;
      container.add(overlay);
    }
    scene.add(container);
    expect(capture()!.children).toHaveLength(1);
    expect(capture()!.children[0].children).toHaveLength(0);
    expect(container.children).toHaveLength(3);
  });

  it('preserves the engine clone culling reset and supports an unavailable scene', () => {
    const geometry = new THREE.Group();
    geometry.userData.cullingRegistrationId = 'old-registration';
    geometry.visible = false;
    scene.add(geometry);
    const snapshot = capture()!;
    expect(snapshot.children[0].visible).toBe(true);
    expect(snapshot.children[0].userData.cullingRegistrationId).toBeUndefined();
    expect(geometry.visible).toBe(false);
    expect(geometry.userData.cullingRegistrationId).toBe('old-registration');
    expect(snapshotAuthoredSceneRoot(() => null, () => undefined)).toBeNull();
  });
});
