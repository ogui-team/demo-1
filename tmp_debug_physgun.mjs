import * as THREE from 'three';

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, 16/9, 0.1, 100);
camera.position.set(0, 0, 0);
camera.lookAt(0, 0, 5);
camera.updateMatrixWorld(true);

const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5));
mesh.position.set(0, 0, 5);
mesh.updateMatrixWorld(true);
mesh.userData.entityId = 'crate';
scene.add(mesh);

const raycaster = new THREE.Raycaster();
const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
raycaster.set(camera.position, forward);
raycaster.far = 34;

console.log('Camera position:', camera.position.toArray());
console.log('Camera quaternion:', camera.quaternion.toArray());
console.log('Forward:', forward.toArray());
console.log('Mesh position:', mesh.position.toArray());

const hits = raycaster.intersectObjects([mesh], true);
console.log('Hits:', hits.length);
hits.forEach(h => console.log('  hit:', h.object.userData.entityId, 'distance:', h.distance));
