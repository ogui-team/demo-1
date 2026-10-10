export function assertCanaryValid(ptr: number, size: number, buffer: Uint32Array): void {
  const DEBUG_BUILD = true;
  if (DEBUG_BUILD) {
    const head = buffer[(ptr >> 2) - 1];
    const tail = buffer[(ptr + size) >> 2];
    if (head !== 3735928559 || tail !== 3203396061) {
      throw new Error("CRITICAL MEMORY CORRUPTION");
    }
  }
}
