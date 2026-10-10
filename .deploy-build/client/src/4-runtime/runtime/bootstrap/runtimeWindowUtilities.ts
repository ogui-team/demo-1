import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';

export function exposeRuntimeDebugGlobals(): void {
  (window as any).__Engine = Engine;
  (window as any).__runTier0Tests = async function() {
    const { tier0ValidationSuite } = await import('../../testing/Tier0ValidationSuite');
    return tier0ValidationSuite.runAllTests();
  };
}
