import mod from './node_modules/@dimforge/rapier3d-compat/rapier.mjs';
console.log('before init');
await mod.init();
console.log('after init top has World', typeof mod.World);
try { const w = new mod.World({x:0,y:-9.8,z:0}); console.log('world created', !!w); } catch (e) { console.error('create world failed', e.message); }
