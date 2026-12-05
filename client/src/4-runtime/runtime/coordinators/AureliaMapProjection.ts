// Compatibility shim. The implementation moved to
// `packages/shared-contracts/src/world/aurelia-map-projection.ts` so the pure
// projection + terrain bake live in the shared package. Re-exported here so
// existing importers (the map HUDs and the test suite) keep resolving the same
// path.
export * from '@shared/contracts';