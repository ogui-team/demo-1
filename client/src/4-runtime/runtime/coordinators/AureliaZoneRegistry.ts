// Compatibility shim. The implementation moved to
// `packages/shared-contracts/src/world/aurelia-zone-registry.ts` so the pure
// zone rules live in the shared package. Re-exported here so existing importers
// (the runtime director and the test suite) keep resolving the same path.
export * from '@shared/contracts';