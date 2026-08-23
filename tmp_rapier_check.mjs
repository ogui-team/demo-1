import mod from './node_modules/@dimforge/rapier3d-compat/rapier.mjs';
console.log('before init top has World', typeof mod.World);
console.log('before init default has World', mod.default && typeof mod.default.World);
await mod.init({});
console.log('after init top has World', typeof mod.World);
console.log('after init default has World', mod.default && typeof mod.default.World);
console.log('default keys after init', mod.default ? Object.keys(mod.default).slice(0,20) : []);
try { const w = new mod.World({x:0,y:-9.8,z:0}); console.log('world created', !!w); } catch (e) { console.error('create world failed', e.message); }
