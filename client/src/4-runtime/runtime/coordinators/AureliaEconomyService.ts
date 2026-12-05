// Compatibility shim. The implementation moved to
// `packages/shared-contracts/src/gameplay/aurelia-economy.ts` so the pure
// vendor/skill/gold economy lives in the shared package. Re-exported here so
// existing importers (the runtime director, the vendor HUD and the test suite)
// keep resolving the same path.
export * from '@shared/contracts';